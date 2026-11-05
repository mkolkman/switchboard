const test = require('node:test');
const assert = require('node:assert/strict');

const {
  OTHER_CUSTOMER, sessionStatus, parseCustomerMapping, formatCustomerMapping, customerFor,
  folderBaseName, sortGroupsByActivity, isGroupMode, sessionTabSummary, sessionTabSummaryText,
} = require('../public/session-groups');

const NOW = Date.parse('2026-10-12T12:00:00.000Z');
const DAY = 86400000;

test('sessionStatus: needs you (asked or unread), then working', () => {
  const base = { nowMs: NOW, modifiedMs: NOW, maxAgeDays: 3 };
  assert.equal(sessionStatus({ ...base, attention: true, unread: true, running: true, busy: true }), 'attention');
  assert.equal(sessionStatus({ ...base, attention: true }), 'attention');
  assert.equal(sessionStatus({ ...base, unread: true, running: true, busy: true }), 'working');
  assert.equal(sessionStatus({ ...base, running: true, busy: true }), 'working');
  assert.equal(sessionStatus({ ...base, unread: true, running: true }), 'attention', 'a finished turn asking a question in text needs you');
  assert.equal(sessionStatus({ ...base, unread: true }), 'attention');
  assert.equal(sessionStatus({ ...base, running: true }), 'idle');
  assert.equal(sessionStatus({ ...base, busy: true }), 'recent', 'busy without a process is leftover state');
});

test('sessionStatus splits stopped sessions on the max age', () => {
  const base = { nowMs: NOW, maxAgeDays: 3 };
  assert.equal(sessionStatus({ ...base, modifiedMs: NOW - 2 * DAY }), 'recent');
  assert.equal(sessionStatus({ ...base, modifiedMs: NOW - 4 * DAY }), 'stale');
  assert.equal(sessionStatus({ ...base, modifiedMs: NaN }), 'stale', 'no timestamp counts as old');
});

test('parseCustomerMapping reads one customer per line', () => {
  const customers = parseCustomerMapping(`
    # comment
    CityRow: CityRow-*, crgo-*
    NOHRD: NOHRD-*,WATERROWER-*

    RP3
    cityrow: CityRow
  `);
  assert.deepEqual(customers, [
    { name: 'CityRow', patterns: ['CityRow-*', 'crgo-*', 'CityRow'] },
    { name: 'NOHRD', patterns: ['NOHRD-*', 'WATERROWER-*'] },
    { name: 'RP3', patterns: ['RP3'] },
  ]);
});

test('formatCustomerMapping round-trips through parseCustomerMapping', () => {
  const customers = [{ name: 'NOHRD', patterns: ['NOHRD-*', 'WATERROWER-*'] }];
  assert.deepEqual(parseCustomerMapping(formatCustomerMapping(customers)), customers);
});

test('customerFor matches repo or folder names, first customer wins', () => {
  const customers = parseCustomerMapping('NOHRD: NOHRD-*, WATERROWER-*\nMoveLab: MoveLab-*, *-SDK\nAll: *');
  assert.equal(customerFor(['WATERROWER-NOHRD-Connect'], customers), 'NOHRD');
  assert.equal(customerFor(['nohrd-account'], customers), 'NOHRD', 'case-insensitive');
  assert.equal(customerFor([null, 'Connections-SDK'], customers), 'MoveLab', 'falls back to the folder name');
  assert.equal(customerFor(['anything'], customers), 'All');
  assert.equal(customerFor(['anything'], parseCustomerMapping('X: x.y')), OTHER_CUSTOMER, 'dots are literal');
  assert.equal(customerFor(['RP3-App'], []), OTHER_CUSTOMER);
});

test('folderBaseName takes the last path segment', () => {
  assert.equal(folderBaseName('/Users/me/Sources/CityRow-App'), 'CityRow-App');
  assert.equal(folderBaseName('/Users/me/Sources/CityRow-App/'), 'CityRow-App');
  assert.equal(folderBaseName('C:\\src\\RP3-App'), 'RP3-App');
});

test('sortGroupsByActivity puts the latest activity first and empty groups last by name', () => {
  const sorted = sortGroupsByActivity([
    { label: 'B', lastActivity: 0 },
    { label: 'Old', lastActivity: 10 },
    { label: 'A', lastActivity: 0 },
    { label: 'New', lastActivity: 20 },
  ]);
  assert.deepEqual(sorted.map(g => g.label), ['New', 'Old', 'A', 'B']);
});

test('isGroupMode accepts only the known modes', () => {
  assert.equal(isGroupMode('customer'), true);
  assert.equal(isGroupMode('bogus'), false);
});

test('sessionTabSummary counts running, working and waiting sessions', () => {
  const summary = sessionTabSummary({
    running: ['a', 'b', 'c', 'a'],
    busy: new Map([['a', true], ['b', true], ['c', false], ['gone', true]]),
    // b waits for you: input, not working. old is no longer known.
    attention: new Set(['b', 'old']),
    known: new Map([['a', {}], ['b', {}], ['c', {}]]),
  });
  assert.deepEqual(summary, { active: 3, working: 1, input: 1 });
});

test('sessionTabSummary counts unread sessions as needing you, unless busy again', () => {
  const summary = sessionTabSummary({
    running: ['a', 'b'],
    busy: new Map([['a', true]]),
    attention: new Set(['c']),
    // a started a new turn; b and the stopped d finished one you did not read; c is counted once.
    unread: new Set(['a', 'b', 'c', 'd', 'gone']),
    known: new Set(['a', 'b', 'c', 'd']),
  });
  assert.deepEqual(summary, { active: 2, working: 1, input: 3 });
});

test('sessionTabSummaryText spells the counts out', () => {
  assert.equal(sessionTabSummaryText({ active: 3, working: 1, input: 1 }), '3 active, 1 working, 1 needs you');
  assert.equal(sessionTabSummaryText({ active: 2, working: 0, input: 0 }), '2 active, 0 working');
  assert.equal(sessionTabSummaryText({ active: 0, working: 0, input: 2 }), '2 need you');
  assert.equal(sessionTabSummaryText({ active: 0, working: 0, input: 0 }), 'No active sessions');
});
