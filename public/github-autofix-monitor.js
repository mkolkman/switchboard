// --- Auto-fix: keep your own PRs ready to merge ---
// Watches your open, non-draft pull requests. One with failed checks or a
// merge conflict gets a background Claude session (ciFixPrompt or
// conflictPrompt) that fixes it and pushes to its branch; it never merges.
// What to start is decided in github-autofix.js; this file runs it: reading
// the list, starting the sessions, remembering the tries (localStorage, so a
// restart does not start them again) and the status chip on the list rows.
// The list is the GitHub tab's own when it was read lately (loadGithubView
// calls githubAutofixRun), else read here every few minutes.
// Depends on: github-autofix.js (planAutofix, recordAutofixAttempt),
// github-view.js (githubViewState, renderGithubViewList), project-github-view.js
// (GITHUB_VIEW_PROJECT, githubTabState, githubTarget, findLocalClone,
// startPrSession, conflictPrompt, ciFixPrompt, prSessionState, currentSession).

const GITHUB_AUTOFIX_KEY = 'githubAutofix';
const GITHUB_AUTOFIX_POLL_MS = 5 * 60 * 1000;

const githubAutofix = { running: false, statuses: {}, skipped: {}, timer: null, saved: null };

/** { enabled, attempts, live } as kept across restarts. */
function githubAutofixSaved() {
  if (!githubAutofix.saved) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(GITHUB_AUTOFIX_KEY) || '{}') || {}; } catch {}
    githubAutofix.saved = { enabled: saved.enabled !== false, attempts: saved.attempts || {}, live: saved.live || {} };
  }
  return githubAutofix.saved;
}

function saveGithubAutofix() {
  try { localStorage.setItem(GITHUB_AUTOFIX_KEY, JSON.stringify(githubAutofixSaved())); } catch {}
}

function githubAutofixEnabled() {
  return githubAutofixSaved().enabled;
}

function setGithubAutofixEnabled(on) {
  githubAutofixSaved().enabled = !!on;
  saveGithubAutofix();
  if (on) githubAutofixRun();
  else githubAutofixRepaint();
}

function githubAutofixRepaint() {
  if (typeof activeTab !== 'undefined' && activeTab === 'github' && typeof renderGithubViewList === 'function') renderGithubViewList();
}

/** The sessions started here, with their state now; a closed one reads as stopped. */
function githubAutofixLive() {
  const live = {};
  for (const [key, l] of Object.entries(githubAutofixSaved().live)) {
    const known = currentSession(l.sessionId) || openSessions.has(l.sessionId) || sessionMap.has(l.sessionId);
    live[key] = { ...l, state: known ? prSessionState(l.sessionId)[0] : 'stopped' };
  }
  return live;
}

/** Your open PRs: the GitHub tab's list when it is fresh, else read now. */
async function githubAutofixItems(items) {
  if (items) return items;
  const fresh = githubViewState.fetchedAt && Date.now() - Date.parse(githubViewState.fetchedAt) < GITHUB_AUTOFIX_POLL_MS;
  if (fresh && githubViewState.mine) return githubViewState.mine;
  const result = await window.api.getMyGithubPullRequests().catch(() => null);
  // Without My pull requests this time, nothing is decided (and no tries are forgotten).
  if (!result || result.error || (result.missing || []).includes('My pull requests')) return null;
  return result.mine || [];
}

/** Look at your PRs and start what they need. `items` is My pull requests when the caller has it. */
async function githubAutofixRun(items = null) {
  if (githubAutofix.running) return;
  // Switched off, nothing is read for it; the tab's own refresh still shows what was tried.
  if (!items && !githubAutofixEnabled()) return;
  githubAutofix.running = true;
  try {
    const list = await githubAutofixItems(items);
    if (!list) return;
    const saved = githubAutofixSaved();
    const plan = planAutofix({ items: list, attempts: saved.attempts, live: githubAutofixLive(), skipped: githubAutofix.skipped, enabled: saved.enabled });
    saved.attempts = plan.attempts;
    // A PR that is fine again, or gone, lets go of its session.
    const keys = new Set(list.map(i => `${i.repo}#${i.number}`));
    for (const key of Object.keys(saved.live)) if (!keys.has(key)) delete saved.live[key];
    saveGithubAutofix();
    githubAutofix.statuses = plan.statuses;
    for (const s of plan.start) await githubAutofixStart(s);
  } finally {
    githubAutofix.running = false;
    githubAutofixRepaint();
  }
}

/** Start one fix, after checking the PR once more at GitHub. Never asks: no clone means skipped. */
async function githubAutofixStart({ key, kind, head }) {
  const pr = await window.api.getGithubPullRequest(githubTarget(key)).catch(err => ({ error: err?.message || String(err) }));
  if (!pr || pr.error) return;
  if (pr.state !== 'OPEN' || pr.isDraft || pr.headOid !== head) return;
  if (pr.me && String(pr.author).toLowerCase() !== String(pr.me).toLowerCase()) return;
  if (kind === 'conflict' && pr.mergeable !== 'CONFLICTING' && !pr.rebaseFailed) return;
  if (kind === 'ci' && !(pr.checks?.runs || []).some(r => r.status === 'COMPLETED' && r.conclusion && r.conclusion !== 'SUCCESS' && r.conclusion !== 'NEUTRAL' && r.conclusion !== 'SKIPPED' && r.conclusion !== 'CANCELLED')) return;
  // Someone is still at it: the session that opened the PR (reviewing it,
  // fixing what it found, watching CI), or one on its branch. No try is
  // counted; the next round looks again.
  const others = await githubAutofixOtherSessions(pr);
  const wait = autofixWaitReason(pr, { others: others.length });
  if (wait) {
    githubAutofix.statuses[key] = { state: 'waiting', kind, text: `Auto-fix waits: ${wait}`, sessionId: others[0] };
    return;
  }
  const clone = await findLocalClone(GITHUB_VIEW_PROJECT, pr.repo).catch(() => null);
  if (!clone) {
    githubAutofix.skipped[key] = `no local clone of ${pr.repo}`;
    githubAutofix.statuses[key] = { state: 'skipped', kind, text: `Auto-fix skipped: no local clone of ${pr.repo}` };
    return;
  }
  delete githubAutofix.skipped[key];
  const label = kind === 'conflict' ? 'Auto-fixing conflicts' : 'Auto-fixing CI';
  const prompt = kind === 'conflict' ? conflictPrompt(pr) : ciFixPrompt(pr);
  const sessionId = await startPrSession(GITHUB_VIEW_PROJECT, pr, githubTabState(GITHUB_VIEW_PROJECT.id), { prompt, label, focus: false, autoStart: 'Auto-fix' }).catch(() => null);
  if (!sessionId) return;
  const saved = githubAutofixSaved();
  saved.attempts = recordAutofixAttempt(saved.attempts, key, kind, head);
  saved.live[key] = { sessionId, kind, head, at: new Date().toISOString() };
  saveGithubAutofix();
  githubAutofix.statuses[key] = { state: 'running', kind, text: label, sessionId };
}

/**
 * The running sessions other than auto-fix's own that work on this PR: linked
 * to it or started from it, that opened it themselves, or whose last work is
 * on its branch (in a worktree of their own, often).
 */
async function githubAutofixOtherSessions(pr) {
  const own = new Set(Object.values(githubAutofixSaved().live).map(l => l.sessionId));
  const key = `${pr.repo}#${pr.number}`.toLowerCase();
  const running = [...activePtyIds].filter(id => !own.has(id));
  const hits = [];
  for (const id of running) {
    const linked = typeof sessionContexts === 'function'
      && sessionContexts(id).some(c => c.kind === 'pr' && String(c.key).toLowerCase() === key);
    if (linked) { hits.push(id); continue; }
    const r = await window.api.getSessionBranchPr(id).catch(() => null);
    if (!r || r.error) continue;
    const onIt = String(r.pr?.key || '').toLowerCase() === key
      || (r.opened || []).some(k => String(k).toLowerCase() === key);
    if (onIt) hits.push(id);
  }
  if (!hits.length && pr.headRef) {
    const r = await window.api.getSessionsOnBranch(pr.repo, pr.headRef).catch(() => null);
    for (const id of r?.sessions || []) if (activePtyIds.has(id) && !own.has(id)) hits.push(id);
  }
  return hits;
}

/** The chip on a list row: what auto-fix does or did with this PR; '' when nothing. */
function githubAutofixChip(key) {
  const s = githubAutofix.statuses[key];
  if (!s) return '';
  const open = s.sessionId ? ` data-autofix-session="${escapeHtml(s.sessionId)}"` : '';
  return `<span class="ghv-autofix ghv-autofix--${s.state}"${open} title="${escapeHtml(s.sessionId ? `${s.text}. Click to open the session.` : s.text)}">${escapeHtml(s.text)}</span>`;
}

/** The switch in the list's head. */
function githubAutofixToggleHtml() {
  const on = githubAutofixEnabled();
  return `<button type="button" class="ws-ghost ws-ghost--sm ghv-autofix-toggle${on ? ' active' : ''}" id="ghv-autofix" aria-pressed="${on}" title="Auto-fix CI and conflicts: a Claude session fixes failed checks and merge conflicts on your own open PRs and pushes to their branch. It never merges.">Auto-fix ${on ? 'on' : 'off'}</button>`;
}

/** Wire the switch and the chips after the list is drawn. */
function bindGithubAutofix(root) {
  const toggle = root.querySelector('#ghv-autofix');
  if (toggle) toggle.onclick = () => setGithubAutofixEnabled(!githubAutofixEnabled());
  root.querySelectorAll('[data-autofix-session]').forEach(chip => {
    chip.onclick = (e) => {
      e.stopPropagation();
      const session = currentSession(chip.dataset.autofixSession);
      if (session) openSession(session);
    };
  });
}

/** Poll while the app runs; the first look a little after start, once the sessions are known. */
function startGithubAutofix() {
  if (githubAutofix.timer) return;
  setTimeout(() => githubAutofixRun(), 60 * 1000);
  githubAutofix.timer = setInterval(() => githubAutofixRun(), GITHUB_AUTOFIX_POLL_MS);
}

if (typeof window !== 'undefined' && window.api) startGithubAutofix();
