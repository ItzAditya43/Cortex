// Desktop notifications, for when the VS Code window is not the one in front.
// VS Code's own toasts are only visible inside its window.

'use strict';

const { execFile } = require('child_process');

function notify(title, body) {
  const done = () => {}; // no notifier installed is fine; the panel's badge still shows
  if (process.platform === 'linux') execFile('notify-send', ['-a', title, title, body], done);
  else if (process.platform === 'darwin') {
    // the text is passed as arguments, never spliced into the script
    execFile('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, body], done);
  }
}

module.exports = { notify };
