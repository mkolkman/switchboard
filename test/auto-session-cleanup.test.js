const test = require('node:test');
const assert = require('node:assert/strict');

const { readyToEnd } = require('../public/auto-session-cleanup');

test('a session that asked to end stops once its turn is over', () => {
  assert.equal(readyToEnd({ requested: true, busy: false, archived: 0 }), true);
  assert.equal(readyToEnd({ requested: true, busy: true, archived: 0 }), false, 'still writing its report');
  assert.equal(readyToEnd({ requested: false, busy: false, archived: 0 }), false);
  assert.equal(readyToEnd({ requested: true, busy: false, archived: 1 }), false);
});
