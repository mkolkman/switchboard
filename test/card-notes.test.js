const test = require('node:test');
const assert = require('node:assert');
const { cardNotes, cardNotesCount } = require('../public/card-notes');

const open = (extra) => ({ state: 'OPEN', ...extra });

test('a PR the merge queue failed is not merging', () => {
  const n = cardNotes({ prs: [{ label: '#12', pr: open({ queueFailed: true }) }] });
  assert.deepStrictEqual(n.map(x => x.kind), ['not-merging']);
  assert.match(n[0].text, /#12 is not merging/);
});

test('conflicts and behind-base are told apart, and a queue failure is said once', () => {
  assert.match(cardNotes({ prs: [{ label: '#1', pr: open({ mergeable: 'CONFLICTING' }) }] })[0].text, /conflicts/);
  assert.strictEqual(cardNotes({ prs: [{ label: '#1', pr: open({ mergeState: 'BEHIND' }) }] })[0].kind, 'behind-base');
  assert.strictEqual(cardNotes({ prs: [{ label: '#1', pr: open({ queueFailed: true, mergeable: 'CONFLICTING' }) }] }).length, 1);
});

test('merged, closed and unknown PRs say nothing', () => {
  const prs = [{ label: '#1', pr: { state: 'MERGED', queueFailed: true } }, { label: '#2', pr: { state: 'CLOSED', mergeable: 'CONFLICTING' } }, { label: '#3', pr: null }];
  assert.deepStrictEqual(cardNotes({ prs }), []);
});

test('a worktree behind its upstream, with the commit count', () => {
  assert.match(cardNotes({ worktree: { behind: 1 } })[0].text, /1 commit behind/);
  assert.match(cardNotes({ worktree: { behind: 3 } })[0].text, /3 commits behind/);
  assert.deepStrictEqual(cardNotes({ worktree: { behind: 0 } }), []);
  assert.deepStrictEqual(cardNotes({ worktree: { behind: null } }), []);
});

test('an ended session without a transcript is not resumable; a running or written one is', () => {
  assert.strictEqual(cardNotes({ session: { running: false, messageCount: 0 } })[0].kind, 'not-resumable');
  assert.deepStrictEqual(cardNotes({ session: { running: true, messageCount: 0 } }), []);
  assert.deepStrictEqual(cardNotes({ session: { running: false, messageCount: 5 } }), []);
});

test('the folded count', () => {
  assert.strictEqual(cardNotesCount([]), '');
  assert.strictEqual(cardNotesCount([{}]), '1 note');
  assert.strictEqual(cardNotesCount([{}, {}]), '2 notes');
});
