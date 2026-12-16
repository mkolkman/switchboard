const test = require('node:test');
const assert = require('node:assert/strict');
const { upNextQueue, upNextAfter, snoozeEnd, parkedToRelease, parkedLabel } = require('../public/up-next-model');

const base = (extra = {}) => ({
  known: new Set(['a', 'b', 'c', 'd']),
  attention: new Set(),
  unread: new Set(),
  parked: new Set(),
  current: null,
  waitingSince: (id) => ({ a: 10, b: 20, c: 30, d: 5 })[id],
  ...extra,
});

test('the stack holds the sessions that ask for you, longest waiting first', () => {
  assert.deepEqual(upNextQueue(base({ attention: new Set(['c', 'a', 'b']) })), ['a', 'b', 'c']);
});

test('unread sessions join only with the filter on, after the asked ones', () => {
  const state = base({ attention: new Set(['c']), unread: new Set(['d', 'a']) });
  assert.deepEqual(upNextQueue(state), ['c']);
  assert.deepEqual(upNextQueue({ ...state, includeUnread: true }), ['c', 'd', 'a']);
});

test('the session that is up stays on top, also once it no longer needs you', () => {
  const state = base({ attention: new Set(['a', 'b']), current: 'c' });
  assert.deepEqual(upNextQueue(state), ['c', 'a', 'b']);
  assert.deepEqual(upNextQueue({ ...state, current: 'b' }), ['b', 'a']);
});

test('parked and unknown sessions are never in the stack, not even as the current one', () => {
  const state = base({ attention: new Set(['a', 'b', 'gone']), parked: new Set(['b']), current: 'b' });
  assert.deepEqual(upNextQueue(state), ['a']);
});

test('moving on takes the first session that is not the current one', () => {
  assert.equal(upNextAfter(['c', 'a', 'b'], 'c'), 'a');
  assert.equal(upNextAfter(['c'], 'c'), null);
  assert.equal(upNextAfter([], null), null);
});

test('snoozes end in an hour, three hours, or tomorrow at nine; none means until unparked', () => {
  const now = new Date(2026, 11, 16, 15, 30).getTime();
  assert.equal(snoozeEnd('hour', now), now + 3600000);
  assert.equal(snoozeEnd('three-hours', now), now + 10800000);
  assert.equal(snoozeEnd('tomorrow', now), new Date(2026, 11, 17, 9, 0).getTime());
  assert.equal(snoozeEnd('forever', now), null);
});

test('parked sessions come back when their snooze ends, and go when their session is gone', () => {
  const parked = new Map([['a', 100], ['b', null], ['c', 900], ['x', null]]);
  const out = parkedToRelease(parked, new Set(['a', 'b', 'c']), 500);
  assert.deepEqual(out, { back: ['a'], gone: ['x'] });
});

test('a snooze reads as a time', () => {
  const now = new Date(2026, 11, 16, 15, 30).getTime();
  assert.equal(parkedLabel(null, now), 'until you unpark it');
  assert.equal(parkedLabel(new Date(2026, 11, 16, 16, 30).getTime(), now), 'until 16:30');
  assert.match(parkedLabel(new Date(2026, 11, 17, 9, 0).getTime(), now), /09:00$/);
});
