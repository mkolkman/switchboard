const test = require('node:test');
const assert = require('node:assert/strict');
const { PromptNudge, promptProbe, plainText } = require('../prompt-nudge');

test('the probe is the start of the first line, whitespace squashed', () => {
  assert.equal(promptProbe('\n  Write the reply to   Support Desk ticket #1658 (https://x)\nmore'), 'Write the reply to Support Des');
  assert.equal(promptProbe(''), '');
});

test('escape codes are left out of what the screen reads', () => {
  assert.equal(plainText('\x1b[2K\x1b[1;32m> Write\x1b[0m the\x1b]0;✳ Claude\x07 reply').replace(/\s+/g, ' ').trim(), '> Write the reply');
});

test('Enter is pressed when the prompt sits typed in and nothing was sent', () => {
  const n = new PromptNudge('Write the reply to Support Desk ticket #1658');
  assert.equal(n.shouldPress({ submitted: false, busy: false }), false); // not on screen yet
  n.feed('\x1b[1m> \x1b[0mWrite the reply to Sup');
  n.feed('port Desk ');
  n.feed('ticket #1658');
  assert.equal(n.shouldPress({ submitted: false, busy: true }), false); // working: it was sent
  assert.equal(n.shouldPress({ submitted: false, busy: false }), true);
  assert.equal(n.shouldPress({ submitted: false, busy: false }), true);
  assert.equal(n.shouldPress({ submitted: false, busy: false }), false); // twice at most
});

test('once the transcript exists it never presses', () => {
  const n = new PromptNudge('Hello there');
  n.feed('Hello there');
  assert.equal(n.shouldPress({ submitted: true, busy: false }), false);
  assert.equal(n.shouldPress({ submitted: false, busy: false }), false);
  assert.equal(new PromptNudge('').shouldPress({ submitted: false, busy: false }), false);
});
