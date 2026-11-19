// GitHub stacks (gh stack): a chain of PRs, each built on the one below it.
// github-tracker.js shapeStack gives a PR's stack with its entries from the
// bottom (position 1, nearest the base branch) up. These helpers sort a list
// into stacks and say where a PR stands in its own; the drawing is in
// github-view.js and project-github-view.js.

/** "owner/repo#stack2482": one key per stack, also across lists. */
function githubStackKey(stack) {
  return `${stack.repo}#stack${stack.number}`;
}

/**
 * A list's rows with the PRs of one stack drawn together: the block sits
 * where its first member was (the lists are newest first) and holds its
 * members top first, as `gh stack view` prints them. A stack with only one
 * PR in the list stays a plain row.
 * Returns [{ item } | { stack, items }].
 */
function githubStackGroups(items) {
  const members = new Map();
  for (const item of items) {
    if (!item.stack) continue;
    const key = githubStackKey(item.stack);
    if (!members.has(key)) members.set(key, []);
    members.get(key).push(item);
  }
  const position = (item) => item.stack.entries.find(e => e.number === item.number)?.position || 0;
  const placed = new Set();
  const rows = [];
  for (const item of items) {
    const key = item.stack ? githubStackKey(item.stack) : null;
    const group = key ? members.get(key) : null;
    if (!group || group.length < 2) { rows.push({ item }); continue; }
    if (placed.has(key)) continue;
    placed.add(key);
    rows.push({ stack: item.stack, items: [...group].sort((a, b) => position(b) - position(a)) });
  }
  return rows;
}

/** A PR's entry in its stack and the entries right below and above it; null when it is not in it. */
function githubStackPlace(stack, number) {
  const at = stack?.entries?.findIndex(e => e.number === number) ?? -1;
  if (at < 0) return null;
  return { entry: stack.entries[at], below: stack.entries[at - 1] || null, above: stack.entries[at + 1] || null };
}

/** How far a stack is: merged, open and closed counts, and the open PR that lands first. */
function githubStackProgress(stack) {
  const entries = stack?.entries || [];
  return {
    total: stack?.size || entries.length,
    merged: entries.filter(e => e.state === 'MERGED').length,
    open: entries.filter(e => e.state === 'OPEN').length,
    closed: entries.filter(e => e.state === 'CLOSED').length,
    next: entries.find(e => e.state === 'OPEN') || null,
  };
}

/** The state an entry is drawn in: merged, closed, draft or open. */
function githubStackEntryState(entry) {
  return entry.state === 'MERGED' ? 'merged' : entry.state === 'CLOSED' ? 'closed' : entry.isDraft ? 'draft' : 'open';
}

/**
 * A list's rows with the PRs of one plan together, like githubStackGroups:
 * the block sits where its first PR was and keeps their order. `planOf(item)`
 * gives { key, title, … } or null. A plan with one PR in the list stays a row;
 * `size(item)` says how many PRs an item is (a stack is several).
 * Returns [{ item } | { plan, items }].
 */
function githubPlanGroups(items, planOf, size = () => 1) {
  const plans = items.map(planOf);
  const members = new Map();
  items.forEach((item, i) => {
    const key = plans[i]?.key?.toLowerCase();
    if (!key) return;
    if (!members.has(key)) members.set(key, []);
    members.get(key).push(item);
  });
  const placed = new Set();
  const rows = [];
  items.forEach((item, i) => {
    const key = plans[i]?.key?.toLowerCase();
    const group = key ? members.get(key) : null;
    if (!group || group.reduce((n, g) => n + size(g), 0) < 2) { rows.push({ item }); return; }
    if (placed.has(key)) return;
    placed.add(key);
    rows.push({ plan: plans[i], items: group });
  });
  return rows;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { githubStackKey, githubStackGroups, githubStackPlace, githubStackProgress, githubStackEntryState, githubPlanGroups };
}
