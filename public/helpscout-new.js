// --- Help Scout: which conversations are new to you ---
// Pure helpers behind the Help Scout tab's markers. A conversation is new when
// it is open, unassigned or assigned to you, the customer is waiting on it,
// and it changed since you last opened it: a thread was added (the customer
// wrote again) or it moved group (it was assigned to you). What you have seen
// is kept per conversation as the key it had then.
// Loaded in the renderer as globals and required by the tests.

const HELPSCOUT_NEW_GROUPS = ['unassigned', 'mine'];

/** What a conversation looked like when seen: its group and thread count. */
function helpscoutSeenKey(conv) {
  return `${conv.group}:${conv.threads || 0}`;
}

/** Whether this conversation should be marked new, given what was seen. */
function helpscoutIsNew(conv, seen) {
  if (!HELPSCOUT_NEW_GROUPS.includes(conv.group) || conv.status !== 'active' || !conv.waitingSince) return false;
  return seen[conv.id] !== helpscoutSeenKey(conv);
}

/** The new ones, counted per group: { unassigned, mine, ids: Set }. */
function helpscoutNewSummary(conversations, seen) {
  const ids = new Set();
  const out = { unassigned: 0, mine: 0, ids };
  for (const c of conversations || []) {
    if (!helpscoutIsNew(c, seen)) continue;
    ids.add(c.id);
    out[c.group]++;
  }
  return out;
}

/** "2 new unassigned, 1 new for you", or '' when there is nothing new. */
function helpscoutNewText({ unassigned, mine }) {
  return [unassigned && `${unassigned} new unassigned`, mine && `${mine} new for you`].filter(Boolean).join(', ');
}

/**
 * The seen map after a load: every conversation that is in the inbox keeps its
 * entry, the rest are dropped. With no map yet (the first load ever), all of
 * them count as seen, so the markers start with what arrives from now on.
 */
function helpscoutSeenAfterLoad(conversations, seen) {
  const out = {};
  for (const c of conversations || []) {
    if (!seen) out[c.id] = helpscoutSeenKey(c);
    else if (c.id in seen) out[c.id] = seen[c.id];
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { helpscoutSeenKey, helpscoutIsNew, helpscoutNewSummary, helpscoutNewText, helpscoutSeenAfterLoad };
}
