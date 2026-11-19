// A first prompt that stays in the input box. Switchboard starts Claude with
// its first message as an argument (harnesses/claude.js), and Claude normally
// sends it at once; now and then it only types it in, and the session waits
// until someone presses Enter. While no transcript exists yet (Claude writes
// it on the first message) and the session is not working, the prompt seen on
// screen means it was typed but not sent: main presses Enter for it, twice at
// most.

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
const KEEP = 40000; // the last characters of output kept to look for the prompt
const CHECK_AFTER_MS = [6000, 12000, 20000, 30000, 45000];
const MAX_PRESSES = 2;

const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();

/** What a stretch of terminal output reads as, without its escape codes. */
function plainText(data) {
  return String(data || '').replace(ANSI, ' ');
}

/** The start of the prompt to look for on screen: its first line, up to 30 characters. */
function promptProbe(prompt) {
  const first = String(prompt || '').split('\n').map(squash).find(Boolean) || '';
  return first.slice(0, 30);
}

class PromptNudge {
  constructor(prompt) {
    this.probe = promptProbe(prompt);
    this.seen = '';
    this.presses = 0;
    this.done = !this.probe;
  }

  feed(data) {
    if (this.done) return;
    this.seen = (this.seen + plainText(data)).replace(/\s+/g, ' ').slice(-KEEP);
  }

  /** Whether to press Enter now. Once it was sent (or could not be), it never asks again. */
  shouldPress({ submitted, busy }) {
    if (this.done) return false;
    if (submitted || this.presses >= MAX_PRESSES) { this.done = true; return false; }
    if (busy || !this.seen.includes(this.probe)) return false;
    this.presses++;
    return true;
  }
}

module.exports = { PromptNudge, promptProbe, plainText, CHECK_AFTER_MS };
