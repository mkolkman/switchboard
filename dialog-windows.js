/**
 * dialog-windows.js: where the dialogs a session brings up are on screen,
 * from the window list (CGWindowListCopyWindowInfo through osascript). Only
 * owner, layer and bounds are read, never titles or pixels, which needs no
 * Screen Recording permission.
 *
 * - macOS privacy dialogs: any window of UserNotificationCenter.
 * - 1Password's approval (op, or its SSH agent): a floating window of
 *   1Password, or one no bigger than a dialog; its main window may be open
 *   too and is far bigger (1226x800).
 */

const { execFile } = require('child_process');

const DIALOG_MAX = 700; // a 1Password window this small or smaller is a dialog, not its main window

// argv: wait in ms, then the owners. Prints the dialogs as JSON once their
// bounds hold still (three reads 60 ms apart) or the time is up: a macOS
// dialog grows in as it opens (14x14 to 260x250 in about 0.4 s, overshooting
// on the way). With "all" first, prints every window of the owners at once.
const SCRIPT = `
ObjC.import('CoreGraphics');
function windows(owners) {
  const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID));
  const out = [];
  for (let i = 0; i < list.count; i++) {
    const w = list.objectAtIndex(i);
    const owner = w.objectForKey('kCGWindowOwnerName').js;
    if (!owners.some(o => owner === o || owner.startsWith(o + ' '))) continue;
    const b = w.objectForKey('kCGWindowBounds');
    out.push({ owner, layer: w.objectForKey('kCGWindowLayer').js, x: b.objectForKey('X').js, y: b.objectForKey('Y').js, width: b.objectForKey('Width').js, height: b.objectForKey('Height').js });
  }
  return out;
}
function dialogs(owners) {
  return windows(owners).filter(w => w.width > 40 && w.height > 40
    && (w.owner === 'UserNotificationCenter' || w.layer > 0 || (w.width <= ${DIALOG_MAX} && w.height <= ${DIALOG_MAX})));
}
function run(argv) {
  if (argv[0] === 'all') return JSON.stringify(windows(argv.slice(1)));
  const end = Date.now() + Number(argv[0]);
  const owners = argv.slice(1);
  let last = '';
  let same = 0;
  for (;;) {
    const found = dialogs(owners);
    const now = JSON.stringify(found);
    same = found.length && now === last ? same + 1 : 0;
    last = now;
    if (same >= 3 || Date.now() > end) return now;
    delay(0.06);
  }
}`;

function osascript(args, timeout) {
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, ...args], { timeout }, (err, stdout) => {
      if (err) return resolve([]);
      try { resolve(JSON.parse(String(stdout).trim() || '[]')); } catch { resolve([]); }
    });
  });
}

/**
 * The dialog of the first owner that has one, once it holds still, or null
 * when none shows within waitMs (0: look once).
 */
async function findDialog(owners, waitMs = 3000) {
  const found = await osascript([String(waitMs), ...owners], waitMs + 3000);
  for (const owner of owners) {
    const w = found.find(d => d.owner === owner || d.owner.startsWith(owner + ' '));
    if (w) return w;
  }
  return null;
}

/** Every on-screen window of these owners: what the log records when a dialog was expected. */
function listWindows(owners) {
  return osascript(['all', ...owners], 3000);
}

module.exports = { findDialog, listWindows, DIALOG_MAX };
