const test = require('node:test');
const assert = require('node:assert/strict');
const { createEndHold, END_HOLD_MS } = require('../public/session-end');

/** A clock to step by hand. */
function clock() {
  let now = 0; let n = 0; const jobs = new Map();
  return {
    setTimer: (fn, ms) => { jobs.set(++n, { fn, at: now + ms }); return n; },
    clearTimer: (id) => jobs.delete(id),
    tick(ms) { now += ms; for (const [id, j] of [...jobs]) if (j.at <= now) { jobs.delete(id); j.fn(); } },
  };
}

test('the wait is 8 seconds', () => assert.equal(END_HOLD_MS, 8000));

test('a session ends once the wait runs out', () => {
  const c = clock(); const done = []; const log = [];
  const hold = createEndHold({ ...c, finish: (id) => done.push(id), onChange: (id, what) => log.push(`${id}:${what}`) });
  assert.equal(hold.begin('a'), true);
  assert.equal(hold.pending('a'), true);
  c.tick(7999);
  assert.deepEqual(done, []);
  c.tick(1);
  assert.deepEqual(done, ['a']);
  assert.equal(hold.pending('a'), false);
  assert.deepEqual(log, ['a:begin', 'a:done']);
});

test('Undo inside the wait cancels it, and nothing ends', () => {
  const c = clock(); const done = []; const log = [];
  const hold = createEndHold({ ...c, finish: (id) => done.push(id), onChange: (id, what) => log.push(`${id}:${what}`) });
  hold.begin('a');
  c.tick(5000);
  assert.equal(hold.undo('a'), true);
  c.tick(10000);
  assert.deepEqual(done, []);
  assert.deepEqual(log, ['a:begin', 'a:undo']);
  assert.equal(hold.undo('a'), false, 'nothing left to undo');
});

test('ending the same session twice waits once, and sessions wait apart', () => {
  const c = clock(); const done = [];
  const hold = createEndHold({ ...c, finish: (id) => done.push(id) });
  assert.equal(hold.begin('a'), true);
  assert.equal(hold.begin('a'), false);
  c.tick(3000);
  hold.begin('b');
  assert.deepEqual([...hold.ids()].sort(), ['a', 'b']);
  c.tick(5000);
  assert.deepEqual(done, ['a']);
  c.tick(3000);
  assert.deepEqual(done, ['a', 'b']);
});
