// --- Sidebar grouping ---
// Pure helpers behind the Sessions tab's "Group by" choice: which group a
// session lands in for each mode, and how the customer mapping is written.
// Loaded in the renderer as globals and required by the tests.

const SIDEBAR_GROUP_MODES = [
  { id: 'folder', label: 'Folder' },
  { id: 'repo', label: 'Repository' },
  { id: 'customer', label: 'Customer' },
  { id: 'status', label: 'Status' },
];
const DEFAULT_GROUP_MODE = 'folder';
const OTHER_CUSTOMER = 'Other';

// Shown in this order, which is also the order they need you in. Needs you
// holds what asked for you (orange) and what finished a turn you have not read
// (blue), such as a turn ending with a question in plain text. A session that
// asked for you beats one that is busy, which beats one you have not read.
const STATUS_GROUPS = [
  { id: 'attention', label: 'Needs you', description: 'Asked for your permission or an answer (orange), or finished a turn you have not read (blue)' },
  { id: 'working', label: 'Working', description: 'Busy with a turn' },
  { id: 'idle', label: 'Idle', description: 'Running, waiting for your next prompt' },
  { id: 'recent', label: 'Recent', description: 'Not running, active within the session max age' },
  { id: 'stale', label: 'Stale', description: 'Not running, older than the session max age' },
];

function isGroupMode(id) {
  return SIDEBAR_GROUP_MODES.some(m => m.id === id);
}

/** Which status group a session is in. Signals are booleans; times are ms. */
function sessionStatus({ attention, unread, busy, running, modifiedMs, nowMs, maxAgeDays }) {
  if (attention) return 'attention';
  if (running && busy) return 'working';
  if (unread) return 'attention';
  if (running) return 'idle';
  const age = nowMs - (Number.isFinite(modifiedMs) ? modifiedMs : 0);
  return age > maxAgeDays * 86400000 ? 'stale' : 'recent';
}

/**
 * What the Sessions tab shows: how many sessions run (active), how many of
 * those are busy with a turn (working), and how many need you (input): asked
 * for you, or finished a turn you have not read, as the Needs you group
 * (sessionStatus). Asking beats working, working beats unread. `known` limits
 * input to sessions that still exist: the saved notices can hold ids of
 * sessions that are gone.
 */
function sessionTabSummary({ running, busy, attention, unread = new Set(), known }) {
  const live = [...new Set(running)];
  const liveSet = new Set(live);
  const isBusy = id => liveSet.has(id) && busy.get(id) === true;
  const asked = new Set([...attention].filter(id => !known || known.has(id)));
  const finished = [...unread].filter(id => (!known || known.has(id)) && !asked.has(id) && !isBusy(id));
  return {
    active: live.length,
    working: live.filter(id => isBusy(id) && !asked.has(id)).length,
    input: asked.size + finished.length,
  };
}

/** "3 active, 1 working, 1 waiting for you", or "No active sessions". */
function sessionTabSummaryText({ active, working, input }) {
  const parts = [];
  if (active) parts.push(`${active} active`, `${working} working`);
  if (input) parts.push(`${input} need${input === 1 ? 's' : ''} you`);
  return parts.length ? parts.join(', ') : 'No active sessions';
}

// `*` is any run of characters, `?` one; everything else is literal.
function globToRegExp(pattern) {
  const escaped = String(pattern).trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp('^' + escaped + '$', 'i');
}

/**
 * The customer mapping as written in Settings, one customer per line:
 * "CityRow: CityRow-*, crgo-*". Blank lines and lines starting with # are
 * skipped; a line without a colon names a customer matched by its own name.
 */
function parseCustomerMapping(text) {
  const customers = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    const name = (colon === -1 ? line : line.slice(0, colon)).trim();
    if (!name) continue;
    const patterns = colon === -1
      ? [name]
      : line.slice(colon + 1).split(',').map(p => p.trim()).filter(Boolean);
    const existing = customers.find(c => c.name.toLowerCase() === name.toLowerCase());
    if (existing) existing.patterns.push(...patterns);
    else customers.push({ name, patterns });
  }
  return customers;
}

function formatCustomerMapping(customers) {
  return (customers || []).map(c => `${c.name}: ${c.patterns.join(', ')}`).join('\n');
}

/**
 * The first customer with a pattern matching any of `names` (the repo name,
 * then the folder name), or OTHER_CUSTOMER. Customers are tried in the order
 * they are written, so a more specific line can go first.
 */
function customerFor(names, customers) {
  const candidates = (names || []).filter(Boolean);
  for (const customer of customers || []) {
    for (const pattern of customer.patterns) {
      const re = globToRegExp(pattern);
      if (candidates.some(n => re.test(n))) return customer.name;
    }
  }
  return OTHER_CUSTOMER;
}

/** Last path segment, ignoring a trailing slash or backslash. */
function folderBaseName(projectPath) {
  const parts = String(projectPath || '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || String(projectPath || '');
}

/**
 * Groups ordered by their latest activity, newest first. A group without
 * sessions has activity 0 and sinks, in name order among its peers.
 */
function sortGroupsByActivity(groups) {
  return [...groups].sort((a, b) => {
    if (b.lastActivity !== a.lastActivity) return b.lastActivity - a.lastActivity;
    return String(a.label).localeCompare(String(b.label));
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SIDEBAR_GROUP_MODES, DEFAULT_GROUP_MODE, OTHER_CUSTOMER, STATUS_GROUPS,
    isGroupMode, sessionStatus, globToRegExp, parseCustomerMapping, formatCustomerMapping,
    customerFor, folderBaseName, sortGroupsByActivity, sessionTabSummary, sessionTabSummaryText,
  };
}
