// --- Snoozing a Grafana alert, in Switchboard only ---
// A snoozed alert stays out of the badge, notifications, dots and counts until
// its time is up, or until it stops firing ("until it resolves"). Grafana and
// its Slack or mail messages know nothing of it. While snoozed its state reads
// "snoozed" (its own in `realState`), so every check for firing or pending
// passes it by. Kept per alert rule (uid) in localStorage.

const GRAFANA_SNOOZE_KEY = 'grafanaSnoozes';

/** The choices, each giving its end from now (ms) or null for "until it resolves". */
const GRAFANA_SNOOZE_CHOICES = [
  { label: 'For 1 hour', until: (now) => now + 3600e3 },
  { label: 'For 4 hours', until: (now) => now + 4 * 3600e3 },
  { label: 'Until tomorrow 9:00', until: (now) => { const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); } },
  { label: 'For a week', until: (now) => now + 7 * 86400e3 },
  { label: 'Until it resolves', until: () => null },
];

/**
 * Mark the snoozed alerts and drop the snoozes that ended: their time is up,
 * or an "until it resolves" alert is no longer firing or pending.
 * Returns the snoozes still on ({ uid: { until, at } }).
 */
function applyGrafanaSnoozes(alerts, snoozes, now = Date.now()) {
  const kept = {};
  for (const a of alerts || []) {
    const snooze = snoozes?.[a.uid];
    const state = a.realState || a.state;
    if (!snooze) continue;
    const active = state === 'firing' || state === 'pending';
    if (snooze.until != null ? snooze.until <= now : !active) continue;
    kept[a.uid] = snooze;
    if (!active) continue; // snoozed while quiet: nothing to hide yet
    a.realState = state;
    a.state = 'snoozed';
    a.snoozedUntil = snooze.until;
  }
  // A rule missing from this read (Grafana answered in part) keeps its snooze while its time runs.
  for (const [uid, snooze] of Object.entries(snoozes || {})) {
    if (!(uid in kept) && !(alerts || []).some(a => a.uid === uid) && snooze.until != null && snooze.until > now) kept[uid] = snooze;
  }
  return kept;
}

/** "until 14:05", "until Tue 09:00", "until it resolves". */
function grafanaSnoozeText(until, now = Date.now()) {
  if (until == null) return 'until it resolves';
  const d = new Date(until);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? `until ${time}` : `until ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
}

function readGrafanaSnoozes() {
  try { return JSON.parse(localStorage.getItem(GRAFANA_SNOOZE_KEY) || '{}') || {}; } catch { return {}; }
}

function writeGrafanaSnoozes(snoozes) {
  try { localStorage.setItem(GRAFANA_SNOOZE_KEY, JSON.stringify(snoozes)); } catch {}
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { GRAFANA_SNOOZE_CHOICES, applyGrafanaSnoozes, grafanaSnoozeText };
}
