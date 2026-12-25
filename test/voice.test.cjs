'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Voice, EndOfSpeech, levelOf, wavHeader, speakable, speechChunks, vocabulary, RATE } = require('../src/voice.cjs');

const tone = (secs, amp) => {
  const b = Buffer.alloc(Math.floor(secs * RATE) * 2);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * amp * 32767), i * 2);
  return b;
};

// A recorder that plays a fixed clip in real-time-ish blocks, and a stand-in
// for the Python worker that reports what it was given.
const temps = [];
test.after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function fakeVoice(clip, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-voice-test-'));
  temps.push(home);
  process.env.CORTEX_VOICE_HOME = home;
  fs.mkdirSync(path.join(home, 'venv', 'bin'), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'venv', 'bin', 'python'),
    `#!${process.execPath}
const fs=require('fs');require('readline').createInterface({input:process.stdin}).on('line',l=>{const r=JSON.parse(l);fs.appendFileSync(${JSON.stringify(path.join(home, 'log'))},l+'\\n');
let o={ok:true};if(r.op==='transcribe')o.text='heard '+(fs.statSync(r.path).size-44)+' bytes';if(r.op==='speak')fs.writeFileSync(r.out,r.text);console.log(JSON.stringify({...o,id:r.id}))});`
  );
  fs.chmodSync(path.join(home, 'venv', 'bin', 'python'), 0o755);
  const pcm = path.join(home, 'clip.raw');
  fs.writeFileSync(pcm, clip);
  const v = new Voice({
    settings: () => ({ model: 'base.en' }),
    recorder: { cmd: process.execPath, args: ['-e', `const b=require('fs').readFileSync(${JSON.stringify(pcm)});let i=0;const t=setInterval(()=>{process.stdout.write(b.subarray(i,i+3200));i+=3200;if(i>=b.length)i=b.length-3200},8);process.on('SIGINT',()=>process.exit())`] },
    ...extra,
  });
  return { v, home, log: () => fs.readFileSync(path.join(home, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

test('speech ends after a pause, not on background noise or silence', () => {
  const vad = new EndOfSpeech({ silenceMs: 1000 });
  for (let i = 0; i < 100; i++) assert.strictEqual(vad.push(0.22, 100), false, 'steady room noise is not speech');
  assert.strictEqual(vad.heardSpeech, false);
  for (let i = 0; i < 5; i++) vad.push(0.7, 100);
  for (let i = 0; i < 9; i++) assert.strictEqual(vad.push(0.2, 100), false, 'a breath does not end it');
  assert.strictEqual(vad.push(0.2, 100), true);
});

test('levels run from silence to loud', () => {
  assert.strictEqual(levelOf(Buffer.alloc(320)), 0);
  assert.ok(levelOf(tone(0.1, 0.5)) > 0.8);
  assert.strictEqual(wavHeader(100).length, 44);
});

test('hands-free listening stops by itself and leaves no recording behind', async () => {
  const { v, log } = fakeVoice(Buffer.concat([tone(0.3, 0), tone(0.8, 0.4), tone(0.5, 0)]));
  try {
    const text = await v.listen({ autoStop: true, prompt: 'fetchUser' });
    assert.match(text, /^heard \d+ bytes$/);
    const req = log().find((r) => r.op === 'transcribe');
    assert.strictEqual(req.prompt, 'fetchUser');
    assert.strictEqual(fs.existsSync(req.path), false, 'the audio file is deleted once written down');
  } finally {
    v.dispose();
  }
});

test('dictation runs until stopped; cancel discards without transcribing', async () => {
  const { v, log } = fakeVoice(tone(1, 0.4));
  try {
    const first = v.listen();
    setTimeout(() => v.stop(), 250);
    assert.match(await first, /^heard/);
    const second = v.listen();
    setTimeout(() => v.cancel(), 150);
    assert.strictEqual(await second, '');
    assert.strictEqual(log().filter((r) => r.op === 'transcribe').length, 1);
  } finally {
    v.dispose();
  }
});

test('a recorder that fails says why', async () => {
  const { v } = fakeVoice(tone(0.1, 0));
  v.opts.recorder = { cmd: process.execPath, args: ['-e', 'console.error("no such device");process.exit(1)'] };
  await assert.rejects(v.listen(), /Could not record: no such device/);
  v.dispose();
});

test('replies are read in pieces, in order, and can be interrupted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-say-'));
  temps.push(dir);
  const said = path.join(dir, 'said');
  const player = /** @returns {[string, string[]]} */ (f) => [process.execPath, ['-e', `const fs=require('fs');fs.appendFileSync(${JSON.stringify(said)},fs.readFileSync(process.argv[1],'utf8')+'|');setTimeout(()=>{},60)`, f]];
  const { v } = fakeVoice(tone(0.1, 0), { player });
  const s = 'This sentence is long enough that it will not share a chunk with the next one at all, which is the point of it being here right now. ';
  try {
    await v.speak(s + s + 'Done.');
    assert.strictEqual(fs.readFileSync(said, 'utf8').split('|').filter(Boolean).length, 2);
    const p = v.speak(s.repeat(6));
    setTimeout(() => v.stopSpeaking(), 200);
    const t = Date.now();
    await p;
    assert.ok(Date.now() - t < 2500);
  } finally {
    v.dispose();
  }
});

test('answers are spoken as prose: no code, tables, links or paths', () => {
  const t = speakable('## Fixed\n\n`multiply` in `src/lib/math.js:6` was **adding**.\n\n```js\nreturn a * b;\n```\n\n- Tests pass\n\n| a | b |\n|---|---|\n\nSee [docs](https://x.y).');
  assert.strictEqual(t, 'Fixed. multiply in math.js was adding. Tests pass. See docs.');
  assert.match(speakable('A sentence here. '.repeat(100)), /The rest is on screen\.$/);
  assert.deepStrictEqual(speechChunks('One. Two. Three.'), ['One. Two. Three.']);
});

test('names from the open file guide recognition', () => {
  assert.strictEqual(vocabulary('const fetchUser = 1; fetchUser(); let max_steps; class HttpClient {} the and', ['app.js']), 'fetchUser, max_steps, HttpClient, app.js');
});
