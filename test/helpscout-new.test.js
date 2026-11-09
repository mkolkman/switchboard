const test = require('node:test');
const assert = require('node:assert/strict');

const { helpscoutSeenKey, helpscoutIsNew, helpscoutNewSummary, helpscoutNewText, helpscoutSeenAfterLoad } = require('../public/helpscout-new');

const conv = (id, extra = {}) => ({ id, group: 'unassigned', status: 'active', waitingSince: '2026-11-09T08:00:00Z', threads: 1, ...extra });

test('a waiting conversation, unassigned or yours, is new until opened', () => {
  const c = conv(1);
  assert.equal(helpscoutIsNew(c, {}), true);
  assert.equal(helpscoutIsNew(c, { 1: helpscoutSeenKey(c) }), false);
  assert.equal(helpscoutIsNew(conv(2, { group: 'mine' }), {}), true);
});

test('others are never new: assigned to someone else, pending, closed, or nobody waiting', () => {
  assert.equal(helpscoutIsNew(conv(1, { group: 'assigned' }), {}), false);
  assert.equal(helpscoutIsNew(conv(1, { status: 'pending' }), {}), false);
  assert.equal(helpscoutIsNew(conv(1, { group: 'closed', status: 'closed' }), {}), false);
  assert.equal(helpscoutIsNew(conv(1, { waitingSince: null }), {}), false);
});

test('a new customer message or an assignment to you makes a seen conversation new again', () => {
  const seen = { 1: helpscoutSeenKey(conv(1)) };
  assert.equal(helpscoutIsNew(conv(1, { threads: 2 }), seen), true);
  assert.equal(helpscoutIsNew(conv(1, { group: 'mine' }), seen), true);
});

test('the summary counts per group and the text says what is new', () => {
  const summary = helpscoutNewSummary([conv(1), conv(2), conv(3, { group: 'mine' }), conv(4, { group: 'assigned' })], { 2: helpscoutSeenKey(conv(2)) });
  assert.equal(summary.unassigned, 1);
  assert.equal(summary.mine, 1);
  assert.deepEqual([...summary.ids], [1, 3]);
  assert.equal(helpscoutNewText(summary), '1 new unassigned, 1 new for you');
  assert.equal(helpscoutNewText({ unassigned: 0, mine: 2 }), '2 new for you');
  assert.equal(helpscoutNewText({ unassigned: 0, mine: 0 }), '');
});

test('the first load ever counts everything as seen; later loads keep what is still there', () => {
  const first = helpscoutSeenAfterLoad([conv(1), conv(2)], null);
  assert.deepEqual(first, { 1: 'unassigned:1', 2: 'unassigned:1' });
  const later = helpscoutSeenAfterLoad([conv(2), conv(3)], first);
  assert.deepEqual(later, { 2: 'unassigned:1' }, '1 left the inbox, 3 is new and not seen');
});
