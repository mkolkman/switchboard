const test = require('node:test');
const assert = require('node:assert/strict');
const { kbdLabel, kbdTitle, kbdHtml } = require('../public/kbd-hints');

test('combos read as macOS writes them: ⌃⌥⇧⌘ order, glyphs for named keys', () => {
  assert.equal(kbdLabel('mod+shift+k'), '⇧⌘K');
  assert.equal(kbdLabel('shift+mod+enter'), '⇧⌘↵');
  assert.equal(kbdLabel('cmd+alt+ctrl+left'), '⌃⌥⌘←');
  assert.equal(kbdLabel('j'), 'J');
  assert.equal(kbdLabel('esc'), '⎋');
  assert.equal(kbdLabel('[ / ]'), '[ / ]');
  assert.equal(kbdLabel('?'), '?');
});

test('a tooltip ends in its shortcut, and a badge escapes its text', () => {
  assert.equal(kbdTitle('Next file', 'j'), 'Next file  J');
  assert.equal(kbdTitle('No key', null), 'No key');
  assert.equal(kbdHtml('<'), '<kbd class="kbd">&lt;</kbd>');
});
