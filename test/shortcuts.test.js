const test = require('node:test');
const assert = require('node:assert/strict');

const { goToMatches, SHORTCUTS } = require('../public/shortcuts');

const items = [
  { kind: 'Session', title: 'Fix login bug', sub: 'nohrd-account', when: 1 },
  { kind: 'PR', title: 'Login: retry token refresh', sub: 'MLC', number: 2201, when: 3 },
  { kind: 'Ticket', title: 'Cannot log in', sub: 'Jan', number: 1654, when: 2 },
];

test('a number finds that PR or ticket first', () => {
  assert.equal(goToMatches(items, '#1654')[0].kind, 'Ticket');
  assert.equal(goToMatches(items, '2201')[0].kind, 'PR');
});

test('words must all appear, in title or subtitle', () => {
  assert.deepEqual(goToMatches(items, 'login').map(i => i.kind), ['PR', 'Session']);
  assert.deepEqual(goToMatches(items, 'login mlc').map(i => i.kind), ['PR']);
  assert.equal(goToMatches(items, 'nothing like it').length, 0);
});

test('an empty query lists everything; every shortcut has a description', () => {
  assert.equal(goToMatches(items, '').length, 3);
  for (const g of SHORTCUTS) for (const [combo, what] of g.items) assert.ok(combo && what);
});
