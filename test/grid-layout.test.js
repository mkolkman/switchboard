const test = require('node:test');
const assert = require('node:assert/strict');
const { bucketGridSessions, gridGroupSize, GRID_MIN_CARD_WIDTH, GRID_MIN_CARD_HEIGHT } = require('../public/grid-layout');

const groupOfLetter = id => ({ key: id[0], label: id[0].toUpperCase() });

test('groups keep the order their first session appears in', () => {
  const groups = bucketGridSessions(['b1', 'a1', 'b2', 'c1'], groupOfLetter);
  assert.deepEqual(groups.map(g => [g.key, g.ids]), [['b', ['b1', 'b2']], ['a', ['a1']], ['c', ['c1']]]);
});

test('a fixed order puts groups in that order, unknown ones last', () => {
  const groups = bucketGridSessions(['x1', 'b1', 'a1'], groupOfLetter, ['a', 'b']);
  assert.deepEqual(groups.map(g => g.key), ['a', 'b', 'x']);
});

test('one session fills the whole area', () => {
  for (const layout of ['auto', 'columns', 'rows']) {
    assert.deepEqual(gridGroupSize({ count: 1, width: 1600, height: 900, layout }), { cols: 1, cardWidth: null, cardHeight: 900 });
  }
});

test('two sessions split the area side by side or stacked', () => {
  assert.deepEqual(gridGroupSize({ count: 2, width: 1600, height: 900, layout: 'columns', gap: 10 }), { cols: 2, cardWidth: null, cardHeight: 900 });
  assert.deepEqual(gridGroupSize({ count: 2, width: 1600, height: 900, layout: 'rows', gap: 10 }), { cols: 1, cardWidth: null, cardHeight: 445 });
});

test('the automatic grid adds columns while cards stay wide enough', () => {
  assert.equal(gridGroupSize({ count: 4, width: 1200, height: 900, layout: 'auto' }).cols, 2);
  assert.equal(gridGroupSize({ count: 4, width: 500, height: 900, layout: 'auto' }).cols, 1);
  assert.equal(gridGroupSize({ count: 2, width: 3000, height: 900, layout: 'auto' }).cols, 2);
});

test('cards never get smaller than the minimum, the grid scrolls instead', () => {
  const side = gridGroupSize({ count: 6, width: 1200, height: 900, layout: 'columns' });
  assert.equal(side.cardWidth, GRID_MIN_CARD_WIDTH);
  const stacked = gridGroupSize({ count: 6, width: 1200, height: 900, layout: 'rows' });
  assert.equal(stacked.cardHeight, GRID_MIN_CARD_HEIGHT);
});
