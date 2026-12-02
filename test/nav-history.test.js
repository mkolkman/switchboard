const test = require('node:test');
const assert = require('node:assert/strict');
const { NavHistory } = require('../public/nav-history');

const place = (key) => ({ key });

test('back and forward walk the places in order', () => {
  const h = new NavHistory();
  h.visit(place('session|a'));
  h.visit(place('github|pr1'));
  h.visit(place('github|pr2'));
  assert.equal(h.step(-1).key, 'github|pr1');
  assert.equal(h.step(-1).key, 'session|a');
  assert.equal(h.step(-1), null);
  assert.equal(h.step(1).key, 'github|pr1');
});

test('the same place twice in a row is kept once', () => {
  const h = new NavHistory();
  assert.equal(h.visit(place('a')), true);
  assert.equal(h.visit(place('a')), false);
  assert.equal(h.places.length, 1);
});

test('a new place after going back drops the forward ones', () => {
  const h = new NavHistory();
  ['a', 'b', 'c'].forEach(k => h.visit(place(k)));
  h.step(-1);
  h.visit(place('d'));
  assert.deepEqual(h.places.map(p => p.key), ['a', 'b', 'd']);
  assert.equal(h.step(1), null);
});

test('a place that is gone is skipped', () => {
  const h = new NavHistory();
  h.visit({ key: 'a' });
  h.visit({ key: 'gone', gone: true });
  h.visit({ key: 'c' });
  assert.equal(h.step(-1, p => !p.gone).key, 'a');
});

test('the history keeps the last places only', () => {
  const h = new NavHistory(3);
  ['a', 'b', 'c', 'd'].forEach(k => h.visit(place(k)));
  assert.deepEqual(h.places.map(p => p.key), ['b', 'c', 'd']);
  assert.equal(h.current.key, 'd');
});

test('a bare tab gives way to the place picked in it', () => {
  const h = new NavHistory();
  h.visit({ key: 'session|a', tab: 'sessions' });
  h.visit({ key: 'tab|github', tab: 'github', passing: true });
  h.visit({ key: 'github|pr1', tab: 'github' });
  assert.deepEqual(h.places.map(p => p.key), ['session|a', 'github|pr1']);
});

test('landing elsewhere than the step\'s place keeps the ones ahead', () => {
  const h = new NavHistory();
  ['a', 'b', 'c'].forEach(k => h.visit(place(k)));
  h.step(-1);
  h.settle(place('b2'));
  assert.deepEqual(h.places.map(p => p.key), ['a', 'b2', 'c']);
  assert.equal(h.step(1).key, 'c');
});
