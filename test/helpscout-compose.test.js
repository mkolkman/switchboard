const test = require('node:test');
const assert = require('node:assert/strict');
const { helpscoutAddressList, helpscoutLastAddressToken, helpscoutReplaceLastAddress, helpscoutWaitedFor, helpscoutOldestWaiting } = require('../public/helpscout-compose');

test('a To line is split on commas and semicolons, blanks left out', () => {
  assert.deepEqual(helpscoutAddressList(' a@x.co, b@y.co;; c@z.co ,'), ['a@x.co', 'b@y.co', 'c@z.co']);
  assert.deepEqual(helpscoutAddressList(''), []);
});

test('a picked suggestion replaces only the address being typed', () => {
  assert.equal(helpscoutLastAddressToken('a@x.co, jan'), 'jan');
  assert.equal(helpscoutReplaceLastAddress('a@x.co, jan', 'jan@nohrd.com'), 'a@x.co, jan@nohrd.com, ');
  assert.equal(helpscoutReplaceLastAddress('jan', 'jan@nohrd.com'), 'jan@nohrd.com, ');
});

test('waiting times read as Support Desk words them', () => {
  const now = Date.parse('2026-11-19T12:00:00Z');
  assert.equal(helpscoutWaitedFor('2026-11-17T09:00:00Z', now), '2 days');
  assert.equal(helpscoutWaitedFor('2026-11-19T11:00:00Z', now), '1 hour');
  assert.equal(helpscoutWaitedFor('2026-11-19T11:40:00Z', now), '20 minutes');
});

test('the oldest wait counts only tickets that wait for us', () => {
  const oldest = helpscoutOldestWaiting([
    { status: 'pending', updatedAt: '2026-11-01T00:00:00Z' },
    { status: 'active', updatedAt: '2026-11-18T00:00:00Z' },
    { status: 'active', waitingSince: '2026-11-10T00:00:00Z', updatedAt: '2026-11-19T00:00:00Z' },
  ]);
  assert.equal(oldest, '2026-11-10T00:00:00Z');
  assert.equal(helpscoutOldestWaiting([{ status: 'closed', updatedAt: 'x' }]), null);
});
