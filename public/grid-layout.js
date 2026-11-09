// --- Session grid: grouping and sizing ---
// Pure helpers behind the session grid's "Group by" and layout choices: which
// groups the open sessions fall into, and how many columns and how tall the
// cards of a group are so they fill the screen.
// Loaded in the renderer as globals and required by the tests.

const GRID_GROUP_MODES = [
  { id: 'none', label: 'None' },
  { id: 'folder', label: 'Folder' },
  { id: 'repo', label: 'Repository' },
  { id: 'customer', label: 'Customer' },
  { id: 'status', label: 'Status' },
];
const DEFAULT_GRID_GROUP_MODE = 'folder';

const GRID_LAYOUTS = [
  { id: 'auto', label: 'Grid', title: 'As many columns as fit' },
  { id: 'columns', label: 'Side by side', title: 'All sessions next to each other' },
  { id: 'rows', label: 'Stacked', title: 'All sessions above each other' },
];
const DEFAULT_GRID_LAYOUT = 'auto';

// Below these a card is too small to work in; past them the grid scrolls.
const GRID_MIN_CARD_WIDTH = 420;
const GRID_MIN_CARD_HEIGHT = 300;
// In the automatic grid a column is only added when each card keeps this width.
const GRID_AUTO_COLUMN_WIDTH = 560;

function isGridGroupMode(id) {
  return GRID_GROUP_MODES.some(m => m.id === id);
}

function isGridLayout(id) {
  return GRID_LAYOUTS.some(l => l.id === id);
}

/**
 * Sessions in groups, in the order given. `groupOf(id)` returns { key, label }.
 * Groups come in the order their first session appears, unless `fixedOrder`
 * (a list of keys) says otherwise; keys not in it go last.
 */
function bucketGridSessions(ids, groupOf, fixedOrder) {
  const groups = new Map();
  for (const id of ids) {
    const { key, label } = groupOf(id);
    if (!groups.has(key)) groups.set(key, { key, label, ids: [] });
    groups.get(key).ids.push(id);
  }
  const list = [...groups.values()];
  if (!fixedOrder) return list;
  const rank = new Map(fixedOrder.map((k, i) => [k, i]));
  const at = g => (rank.has(g.key) ? rank.get(g.key) : fixedOrder.length);
  return list.map((g, i) => ({ g, i })).sort((a, b) => at(a.g) - at(b.g) || a.i - b.i).map(x => x.g);
}

/**
 * How one group's cards are laid out in a `width` by `height` area (the
 * visible part of the grid, less the group's heading).
 * Returns { cols, cardWidth, cardHeight }: cardWidth is null when the columns
 * share the width, or a pixel width when side by side cards overflow it.
 * The cards fill the area, but never get smaller than the minimum size.
 */
function gridGroupSize({ count, width, height, layout, gap = 14 }) {
  const n = Math.max(1, count);
  let cols;
  if (layout === 'columns') cols = n;
  else if (layout === 'rows') cols = 1;
  else cols = Math.max(1, Math.min(n, Math.floor((width + gap) / (GRID_AUTO_COLUMN_WIDTH + gap))));
  const rows = Math.ceil(n / cols);
  const shared = (width - gap * (cols - 1)) / cols;
  const cardWidth = shared < GRID_MIN_CARD_WIDTH && cols > 1 ? GRID_MIN_CARD_WIDTH : null;
  const cardHeight = Math.max(GRID_MIN_CARD_HEIGHT, Math.floor((height - gap * (rows - 1)) / rows));
  return { cols, cardWidth, cardHeight };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GRID_GROUP_MODES, DEFAULT_GRID_GROUP_MODE, GRID_LAYOUTS, DEFAULT_GRID_LAYOUT,
    GRID_MIN_CARD_WIDTH, GRID_MIN_CARD_HEIGHT, GRID_AUTO_COLUMN_WIDTH,
    isGridGroupMode, isGridLayout, bucketGridSessions, gridGroupSize,
  };
}
