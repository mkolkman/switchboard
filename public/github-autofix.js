// github-autofix.js: which of your pull requests the auto-fix monitor works on.
//
// The monitor (github-autofix-monitor.js) watches your own open, non-draft
// PRs. A PR with failed checks or a merge conflict gets a background Claude
// session that fixes it and pushes to its branch; it never merges. This file
// is the decision only, with no DOM or IPC, so the tests can require it:
// what each PR needs, given the attempts made so far and the sessions still
// at work. Loaded by the renderer as a classic script, like github-my-review.js.

(function (root) {
  const AUTOFIX_MAX_TRIES = 3; // per PR and problem, until the problem is gone
  const AUTOFIX_MAX_RUNNING = 3; // auto sessions at work at once
  const REBASE_FAILED_LABEL = 'autorebase:non-rebaseable';
  // A conflict first: CI on a branch that cannot merge tells little.
  const AUTOFIX_KINDS = ['conflict', 'ci'];
  const BUSY = new Set(['working', 'needs']);
  // A PR just opened or pushed to is often still in hand: the session that
  // opened it reviews it, fixes what it finds and watches CI itself.
  const AUTOFIX_SETTLE_OPENED_MS = 20 * 60 * 1000;
  const AUTOFIX_SETTLE_PUSHED_MS = 10 * 60 * 1000;

  const prOf = (item) => item?.pullRequests?.[0] || null;
  const keyOf = (item) => `${item.repo}#${item.number}`;

  /** Checks that are done and failed: not while some still run or the merge queue holds them. */
  function ciFailed(item) {
    const pr = prOf(item);
    return !!pr && pr.checks !== 'PENDING' && pr.checks !== 'WAITING' && (pr.checksFailed || 0) > 0;
  }

  /** Checks that are done and none failed (no checks at all counts as done). */
  function ciGreen(item) {
    const pr = prOf(item);
    return !!pr && pr.checks !== 'PENDING' && pr.checks !== 'WAITING' && !(pr.checksFailed || 0);
  }

  const conflicting = (item) => item.mergeable === 'CONFLICTING' || (item.labels || []).includes(REBASE_FAILED_LABEL);
  // UNKNOWN while GitHub computes it: not gone yet.
  const conflictGone = (item) => item.mergeable === 'MERGEABLE' && !(item.labels || []).includes(REBASE_FAILED_LABEL);

  /** The problems of a PR the monitor can fix, most urgent first. */
  function autofixProblems(item) {
    return AUTOFIX_KINDS.filter(kind => (kind === 'conflict' ? conflicting(item) : ciFailed(item)));
  }

  /** Whether a PR is one the monitor may touch: yours, open and not a draft. */
  function autofixEligible(item, me) {
    const pr = prOf(item);
    if (!pr || pr.state !== 'OPEN' || pr.isDraft || !pr.headOid) return false;
    return !me || String(item.author || '').toLowerCase() === String(me).toLowerCase();
  }

  const STATUS_TEXT = {
    running: { conflict: 'Auto-fixing conflicts', ci: 'Auto-fixing CI' },
    needs: { conflict: 'Auto-fix needs you', ci: 'Auto-fix needs you' },
    tried: { conflict: 'Auto-fix tried; still conflicts', ci: 'Auto-fix tried; CI still red' },
    gaveup: { conflict: `Auto-fix gave up after ${AUTOFIX_MAX_TRIES} tries`, ci: `Auto-fix gave up after ${AUTOFIX_MAX_TRIES} tries` },
    queued: { conflict: 'Auto-fix waits for a free slot', ci: 'Auto-fix waits for a free slot' },
  };
  const status = (state, kind, extra = {}) => ({ state, kind, text: STATUS_TEXT[state][kind], ...extra });

  /**
   * What to do now. `items` are your open PRs (the GitHub tab's My pull
   * requests); `attempts` is { key: { kind: { tries, heads } } } as kept so
   * far; `live` is { key: { sessionId, kind, state } } with the session's state
   * (prSessionState: working, needs, ready, idle, stopped); `skipped` is
   * { key: reason } for PRs that could not be started (no local clone).
   * Returns { start: [{ key, kind, head }], statuses: { key: status },
   * attempts } with attempts cleared for problems that are gone and for PRs
   * no longer in the list.
   */
  function planAutofix({ items = [], me = null, attempts = {}, live = {}, skipped = {}, enabled = true, maxRunning = AUTOFIX_MAX_RUNNING, maxTries = AUTOFIX_MAX_TRIES } = {}) {
    const next = {};
    const statuses = {};
    const candidates = [];
    let running = Object.values(live).filter(l => BUSY.has(l?.state)).length;
    for (const item of items) {
      if (!autofixEligible(item, me)) continue;
      const key = keyOf(item);
      const head = prOf(item).headOid;
      // Kept per problem until it is gone: CI that runs again keeps its count.
      const kept = {};
      for (const [kind, rec] of Object.entries(attempts[key] || {})) {
        const gone = kind === 'conflict' ? conflictGone(item) : ciGreen(item);
        if (!gone) kept[kind] = rec;
      }
      if (Object.keys(kept).length) next[key] = kept;
      const own = live[key];
      if (own && BUSY.has(own.state)) {
        statuses[key] = status(own.state === 'needs' ? 'needs' : 'running', own.kind, { sessionId: own.sessionId });
        continue;
      }
      const kind = autofixProblems(item)[0];
      if (!kind) continue;
      const rec = kept[kind] || { tries: 0, heads: [] };
      const sessionId = own?.kind === kind ? own.sessionId : undefined;
      if (rec.tries >= maxTries) { statuses[key] = status('gaveup', kind, { sessionId }); continue; }
      // One try per commit: the session's push makes a new one, a rerun of flaky CI does not.
      if (rec.heads.includes(head)) { statuses[key] = status('tried', kind, { sessionId }); continue; }
      if (!enabled) continue;
      if (skipped[key]) { statuses[key] = { state: 'skipped', kind, text: `Auto-fix skipped: ${skipped[key]}` }; continue; }
      candidates.push({ key, kind, head });
    }
    const start = [];
    for (const c of candidates) {
      if (running < maxRunning) { start.push(c); running++; } else statuses[c.key] = status('queued', c.kind);
    }
    return { start, statuses, attempts: next };
  }

  /** The attempts with one more try of `kind` on `key` at `head`. */
  function recordAutofixAttempt(attempts, key, kind, head) {
    const rec = attempts[key]?.[kind] || { tries: 0, heads: [] };
    return { ...attempts, [key]: { ...(attempts[key] || {}), [kind]: { tries: rec.tries + 1, heads: [...rec.heads, head].slice(-10) } } };
  }

  /**
   * Why to leave a PR alone for now, or null. `pr` is the PR as read fresh
   * (createdAt, headCommittedAt); `others` is how many other running sessions
   * work on it (linked to it, opened it, or on its branch).
   */
  function autofixWaitReason(pr, { others = 0, now = Date.now() } = {}) {
    if (others > 0) return others === 1 ? 'a session works on this PR' : `${others} sessions work on this PR`;
    const opened = Date.parse(pr?.createdAt || '');
    if (Number.isFinite(opened) && now - opened < AUTOFIX_SETTLE_OPENED_MS) return 'the PR was just opened';
    const pushed = Date.parse(pr?.headCommittedAt || '');
    if (Number.isFinite(pushed) && now - pushed < AUTOFIX_SETTLE_PUSHED_MS) return 'new commits were just pushed';
    return null;
  }

  const api = { AUTOFIX_MAX_TRIES, AUTOFIX_SETTLE_OPENED_MS, AUTOFIX_SETTLE_PUSHED_MS, autofixWaitReason, AUTOFIX_MAX_RUNNING, autofixProblems, autofixEligible, planAutofix, recordAutofixAttempt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
