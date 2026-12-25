"""Speech for Cortex: transcription (faster-whisper) and spoken replies (piper).

Runs as one long-lived process so the models load once. Reads one JSON
request per line on stdin and writes one JSON reply per line on stdout.
Everything happens on this machine; the network is only used the first time,
to download a model that is not here yet.

  {"id": 1, "op": "load", "model": "small.en"}
  {"id": 2, "op": "transcribe", "path": "/tmp/x.wav", "model": "small.en", "language": ""}
  {"id": 3, "op": "speak", "text": "Done.", "out": "/tmp/y.wav", "voice": "en_US-lessac-medium", "dir": "..."}
"""
import json
import os
import sys
import warnings
import wave

warnings.filterwarnings("ignore")
# Replies go to the real stdout; anything a library prints goes to stderr, so
# a stray progress bar can never corrupt the protocol.
REPLY = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
os.dup2(2, 1)

whisper_models = {}
piper_voices = {}


def whisper(name):
    if name not in whisper_models:
        from faster_whisper import WhisperModel

        threads = max(1, min(6, (os.cpu_count() or 4) // 2))
        # On the CPU on purpose: the GPU, if there is one, is holding the chat
        # model, and evicting that costs far more than this saves.
        opts = dict(device="cpu", compute_type="int8", cpu_threads=threads)
        try:
            model = WhisperModel(name, local_files_only=True, **opts)
        except Exception:
            model = WhisperModel(name, **opts)
        whisper_models.clear()  # one at a time: they are large
        whisper_models[name] = model
    return whisper_models[name]


def samples(path):
    """16 kHz mono 16-bit WAV, which is what the recorder writes. Read here
    rather than by the library, whose decoder breaks on some PyAV versions."""
    import numpy as np

    with wave.open(path, "rb") as f:
        if (f.getframerate(), f.getnchannels(), f.getsampwidth()) != (16000, 1, 2):
            raise ValueError("expected 16 kHz mono 16-bit audio")
        return np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0


def transcribe(req):
    model = whisper(req["model"])
    # Whisper invents text for silence; the voice-activity filter drops
    # non-speech first, so an accidental tap gives nothing instead of "Thank you."
    segments, _info = model.transcribe(
        samples(req["path"]),
        language=req.get("language") or None,
        beam_size=1,
        vad_filter=True,
        condition_on_previous_text=False,
        initial_prompt=req.get("prompt") or None,
    )
    return {"text": " ".join(s.text.strip() for s in segments).strip()}


def speak(req):
    name, folder = req["voice"], req["dir"]
    if name not in piper_voices:
        from pathlib import Path

        from piper import PiperVoice

        path = os.path.join(folder, name + ".onnx")
        if not (os.path.exists(path) and os.path.exists(path + ".json")):
            from piper.download_voices import download_voice

            os.makedirs(folder, exist_ok=True)
            download_voice(name, Path(folder))
        piper_voices[name] = PiperVoice.load(path)
    with wave.open(req["out"], "wb") as out:
        piper_voices[name].synthesize_wav(req["text"], out)
    return {"path": req["out"]}


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = {}
    try:
        req = json.loads(line)
        op = req.get("op")
        if op == "load":
            whisper(req["model"])
            res = {}
        elif op == "transcribe":
            res = transcribe(req)
        elif op == "speak":
            res = speak(req)
        else:
            raise ValueError("unknown op %r" % op)
        res["ok"] = True
    except Exception as err:  # reported to the caller, never fatal
        res = {"ok": False, "error": "%s: %s" % (type(err).__name__, err)}
    res["id"] = req.get("id")
    REPLY.write(json.dumps(res) + "\n")
    REPLY.flush()
