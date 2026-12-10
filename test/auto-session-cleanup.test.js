const test = require('node:test');
const assert = require('node:assert/strict');

const { autoSessionDone, AUTO_DONE_AFTER_MS } = require('../public/auto-session-cleanup');

const base = {
  session: { sessionId: 's', autoStart: 'Auto-fix', archived: 0 },
  busy: false, needsYou: false, adopted: false,
  idleSince: 0, now: AUTO_DONE_AFTER_MS,
};

test('an automatic session idle long enough is done', () => {
  assert.equal(autoSessionDone(base), true);
  assert.equal(autoSessionDone({ ...base, session: { sessionId: 's', scheduleId: 'x' } }), true);
});

test('not done while it works, needs you, is yours, or was idle only briefly', () => {
  assert.equal(autoSessionDone({ ...base, now: AUTO_DONE_AFTER_MS - 1 }), false);
  assert.equal(autoSessionDone({ ...base, busy: true }), false);
  assert.equal(autoSessionDone({ ...base, needsYou: true }), false);
  assert.equal(autoSessionDone({ ...base, adopted: true }), false);
  assert.equal(autoSessionDone({ ...base, session: { sessionId: 's' } }), false, 'a session you started');
  assert.equal(autoSessionDone({ ...base, session: { ...base.session, archived: 1 } }), false);
});
