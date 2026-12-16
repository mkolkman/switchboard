// --- Up next: which sessions are in the stack, and in what order ---
// Pure functions; up-next.js draws them. Loaded in the renderer as globals and
// by the tests through require.
//
// Up next is a stack of the sessions that need you (asked something), and with
// the unread filter on also those that finished a turn you have not read. The
// one on top stays on top until you move on, also once opening it made it count
// as read. Parked sessions are out of it. Longest waiting first, asked ones
// before unread ones.

(function (root) {
  /**
   * The ids in the stack, the current one first.
   * known: ids of sessions that exist; attention, unread, parked: Sets;
   * waitingSince(id): ms since the session started waiting.
   */
  function upNextQueue({ known, attention, unread, parked, current, includeUnread = false, waitingSince = () => 0 }) {
    const usable = (id) => known.has(id) && !parked.has(id);
    const byWait = (a, b) => (waitingSince(a) - waitingSince(b)) || String(a).localeCompare(String(b));
    const asked = [...attention].filter(usable).sort(byWait);
    const read = includeUnread ? [...unread].filter(id => usable(id) && !attention.has(id)).sort(byWait) : [];
    const rest = [...new Set([...asked, ...read])];
    return current && usable(current) ? [current, ...rest.filter(id => id !== current)] : rest;
  }

  /** The session after `current`: the first one in the stack that is not it, or null. */
  function upNextAfter(queue, current) {
    return queue.find(id => id !== current) || null;
  }

  /** The time a snooze ends, in ms: 'hour', 'three-hours', 'tomorrow' (09:00), or null for until unparked. */
  function snoozeEnd(kind, now = Date.now()) {
    if (kind === 'hour') return now + 3600 * 1000;
    if (kind === 'three-hours') return now + 3 * 3600 * 1000;
    if (kind === 'tomorrow') {
      const d = new Date(now);
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d.getTime();
    }
    return null;
  }

  /** Parked sessions whose snooze has ended, or whose session is gone. `parked` is a Map id → end in ms or null. */
  function parkedToRelease(parked, known, now = Date.now()) {
    const out = { back: [], gone: [] };
    for (const [id, until] of parked) {
      if (!known.has(id)) out.gone.push(id);
      else if (until !== null && until <= now) out.back.push(id);
    }
    return out;
  }

  /** "until 14:30", "until tomorrow 09:00", or "until you unpark it". */
  function parkedLabel(until, now = Date.now()) {
    if (until === null || until === undefined) return 'until you unpark it';
    const d = new Date(until);
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const sameDay = new Date(now).toDateString() === d.toDateString();
    return sameDay ? `until ${time}` : `until ${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  }

  const api = { upNextQueue, upNextAfter, snoozeEnd, parkedToRelease, parkedLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
