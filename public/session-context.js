// --- What a session works on, and the way back to where it was opened ---
// A session's context is everything it belongs to or works on: its project,
// plan items and the issues and PRs among them (plan links), a PR or
// issue it was started from elsewhere, a Help Scout ticket, a Grafana alert, a
// Bugsnag error or log search (session_links), and the PR of the branch it
// works on (found from its transcript). The terminal header shows it as a
// breadcrumb anyone can click through, the sidebar and rail as a short label.
// A session also has an origin, the place it was opened from in this run of
// the app: the header's back button returns there, and closing the session
// returns there too while you are still in that tab.
// In a tab with a detail page (GitHub, a project's Plan, Help Scout, Grafana)
// a session opens beside the page; the header's Hide button puts the page back
// on its own (registerSessionSplit).
// Depends on: app.js (activeTab, activeSessionId, sessionMap, openSessions),
// projects-view.js (projectForSession, findTreeProject, selectProject, PICONS,
// planState, loadProjectPlan, mainEl), project-github-view.js
// (githubLinkForSession, githubTabState, githubRepoName), github-view.js
// (openGithubViewPullRequest), helpscout-view.js (helpscoutLinkFor, helpscoutLinkApp,
// helpscoutLinkHere, openHelpscoutLink,
// openHelpscoutTicket), grafana-view.js (openGrafanaAlert, selectGrafana),
// observability-view.js (openObservabilityError, observabilityPlaceLabel).

const sessionLinkRows = new Map(); // sessionId → [{ kind, ref, label }]
const sessionBranchPrs = new Map(); // sessionId → { pr, at } from its branch
const sessionOrigins = new Map(); // sessionId → { tab, label, restore }
const SESSION_BRANCH_PR_MS = 10 * 60 * 1000;
const SESSION_NO_PR_MS = 2 * 60 * 1000;

async function loadSessionLinks() {
  const rows = await window.api.getSessionLinks().catch(() => []);
  sessionLinkRows.clear();
  for (const row of Array.isArray(rows) ? rows : []) {
    const list = sessionLinkRows.get(row.sessionId) || [];
    list.push({ kind: row.kind, ref: row.ref, label: row.label });
    sessionLinkRows.set(row.sessionId, list);
  }
}

/** Remember that a session works on something: kind pr, issue, ticket, alert or logs. */
function linkSession(sessionId, kind, ref, label = null) {
  if (!sessionId || !kind || !ref) return;
  const list = sessionLinkRows.get(sessionId) || [];
  if (!list.some(l => l.kind === kind && l.ref === ref)) list.push({ kind, ref, label });
  sessionLinkRows.set(sessionId, list);
  window.api.addSessionLink({ sessionId, kind, ref: String(ref), label }).catch(() => {});
  refreshSessionContextViews(sessionId);
}

/** The sessions linked to something (kind, ref), newest first. */
function sessionsLinkedTo(kind, ref) {
  const want = String(ref).toLowerCase();
  const ids = [];
  for (const [sessionId, links] of sessionLinkRows) if (links.some(l => l.kind === kind && String(l.ref).toLowerCase() === want)) ids.push(sessionId);
  return ids.reverse();
}

/**
 * The PR of the branch a session works on, and the PRs it opened itself (its
 * subagents too), read once in a while; repaints when they change. Nothing
 * found is asked again soon, as the session may be about to open its PR.
 */
function sessionBranchPr(sessionId) {
  return sessionBranchInfo(sessionId).pr;
}

function sessionOpenedPrKeys(sessionId) {
  return sessionBranchInfo(sessionId).opened;
}

function sessionBranchInfo(sessionId) {
  const known = sessionBranchPrs.get(sessionId);
  const found = !!known?.pr || !!known?.opened?.length;
  if (known && Date.now() - known.at < (found ? SESSION_BRANCH_PR_MS : SESSION_NO_PR_MS)) return known;
  sessionBranchPrs.set(sessionId, { pr: known?.pr || null, opened: known?.opened || [], at: Date.now() });
  window.api.getSessionBranchPr(sessionId).then(result => {
    const ok = result && !result.error;
    const pr = ok ? result.pr : null;
    const opened = ok && Array.isArray(result.opened) ? result.opened : [];
    const before = JSON.stringify([known?.pr?.key || null, known?.opened || []]);
    sessionBranchPrs.set(sessionId, { pr, opened, at: Date.now() });
    if (JSON.stringify([pr?.key || null, opened]) !== before) refreshSessionContextViews(sessionId);
  }).catch(() => {});
  return { pr: known?.pr || null, opened: known?.opened || [] };
}

// --- Going to a context ---

/** The Projects tab on a project, on one of its tabs (plan, sessions, …). */
function openProjectAt(project, tab = PROJECT_DEFAULT_TAB) {
  const projectsTab = document.querySelector('.sidebar-tab[data-tab="projects"]');
  if (projectsTab && activeTab !== 'projects') projectsTab.click();
  selectProject(project.id, { tab });
}

/** A PR or issue: in the project whose plan has it, else in the GitHub tab (a PR) or the browser. */
function openGithubContext(key, { project = null, item = null, url = '' } = {}) {
  if (project && item) {
    githubTabState(project.id).selection = { itemKey: item.itemKey, view: item.view };
    githubTabState(project.id).review = null;
    openProjectAt(project, 'plan');
    return;
  }
  if (typeof openGithubViewPullRequest === 'function' && /#\d+$/.test(key)) openGithubViewPullRequest(key, { url });
  else if (url) window.api.openExternal(url);
}

/**
 * Everything a session works on, in breadcrumb order:
 * [{ kind, key, label, title, open, detected? }], project first.
 */
function sessionContexts(sessionId, { withPlan = false } = {}) {
  const session = sessionMap.get(sessionId) || openSessions.get(sessionId)?.session || null;
  const out = [];
  const seen = new Set();
  const push = (ctx) => { if (!seen.has(ctx.key)) { seen.add(ctx.key); out.push(ctx); } };
  const owner = session && typeof projectForSession === 'function' ? projectForSession(session) : null;
  const project = owner?.project || null;
  if (project) {
    push({ kind: 'project', key: `project:${project.id}`, label: project.name, title: `Project ${project.name}`, open: () => openProjectAt(project, 'sessions') });
    // The plan's links: the issue or PR an item is (githubLinkForSession), else the item itself.
    const state = planState(project);
    if (!state.data && !state.loading) {
      state.loading = true;
      loadProjectPlan(project).finally(() => { state.loading = false; refreshSessionContextViews(sessionId); });
    }
    const link = typeof githubLinkForSession === 'function' ? githubLinkForSession(project, sessionId) : null;
    if (link) {
      const isPr = link.view && link.view !== 'issue';
      const key = isPr ? link.view : link.itemKey;
      push({ kind: isPr ? 'pr' : 'issue', key: key.toLowerCase(), ref: key, label: link.label, title: `${key} in ${project.name}'s plan`, open: () => openGithubContext(key, { project, item: link }) });
    }
    for (const l of state.data?.links || []) {
      if (l.sessionId !== sessionId || /#\d+$/.test(l.itemText)) continue;
      push({ kind: 'plan', key: `plan:${l.file}:${l.itemText}`, label: l.itemText.length > 40 ? `${l.itemText.slice(0, 40)}…` : l.itemText, title: `Plan item: ${l.itemText}`, open: () => openProjectAt(project, 'plan') });
    }
  }
  for (const l of sessionLinkRows.get(sessionId) || []) {
    if (l.kind === 'pr' || l.kind === 'issue') {
      const n = String(l.ref).split('#')[1];
      push({ kind: l.kind, key: String(l.ref).toLowerCase(), ref: l.ref, label: `${l.kind === 'pr' ? 'PR' : 'Issue'} #${n}`, title: `${l.ref}${l.label ? `: ${l.label}` : ''}`, open: () => openGithubContext(l.ref) });
    } else if (l.kind === 'alert') {
      push({ kind: 'alert', key: `alert:${l.ref}`, label: l.label ? `Alert: ${l.label}` : 'Alert', title: `Grafana alert ${l.label || l.ref}`, open: () => openGrafanaAlert(l.ref) });
    } else if (l.kind === 'error') {
      push({ kind: 'error', key: `error:${l.ref}`, label: l.label ? `Error: ${l.label}` : 'Error', title: `Bugsnag error ${l.label || ''} in ${String(l.ref).split('|').slice(0, 2).join(' ')}`, open: () => openObservabilityError(l.ref) });
    } else if (l.kind === 'logs') {
      push({ kind: 'logs', key: `logs:${l.ref}`, label: l.label || 'Logs', title: 'Grafana log search', open: () => openGrafanaLogs(l.ref) });
    }
  }
  const ticket = typeof helpscoutLinkFor === 'function' ? helpscoutLinkFor(sessionId) : null;
  if (ticket) {
    // A ticket in the other app (Settings switched since) opens on the web, and has no status to read here.
    const app = helpscoutLinkApp(ticket);
    const elsewhere = !helpscoutLinkHere(ticket);
    push({ kind: 'ticket', key: `ticket:${app}:${ticket.conversation}`, ref: ticket.conversation, elsewhere, label: `Ticket #${ticket.number}`, title: `${app} ticket: ${ticket.subject || ''}${elsewhere ? `\nOpens in ${app} on the web` : ''}`, open: () => openHelpscoutLink(ticket) });
  }
  // Only for sessions open in this run: reading every listed session's branch would be a flood.
  const branchPr = session && openSessions.has(sessionId) ? sessionBranchPr(sessionId) : null;
  if (branchPr) push({ kind: 'pr', key: branchPr.key.toLowerCase(), ref: branchPr.key, label: `PR #${branchPr.number}`, title: `${branchPr.key}: ${branchPr.title}\nThe PR of the branch this session works on`, detected: true, open: () => openGithubContext(branchPr.key, { url: branchPr.url, ...prInProject(branchPr.key) }) });
  // The PRs it (or its subagents) opened, which its branch may no longer lead to.
  for (const key of session && openSessions.has(sessionId) ? sessionOpenedPrKeys(sessionId) : []) {
    push({ kind: 'pr', key: key.toLowerCase(), ref: key, label: `PR #${key.split('#')[1]}`, title: `${key}\nOpened by this session`, detected: true, open: () => openGithubContext(key, prInProject(key)) });
  }
  // The map its PR or issue is a ticket of; its own project's plan is the project crumb already.
  if (withPlan) {
    const plan = sessionPlanContext(sessionId, out);
    if (plan && !plan.ownProject) push(plan);
  }
  return out;
}

/** The project whose plan lists a PR, and that item, so the PR opens there: { project, item } or {}. */
function prInProject(key) {
  const k = key.toLowerCase();
  for (const project of cachedProjectTreeAll?.projects || []) {
    const state = typeof githubTabState === 'function' ? githubTabState(project.id) : null;
    for (const result of state?.results?.values() || []) {
      for (const item of result?.items || []) {
        const pr = (item.pullRequests || []).find(p => `${p.repo}#${p.number}`.toLowerCase() === k);
        if (pr) return { project, item: { itemKey: githubItemKey(item), view: `${pr.repo}#${pr.number}` } };
      }
    }
  }
  return {};
}

function openGrafanaLogs(platform) {
  const tab = document.querySelector('.sidebar-tab[data-tab="grafana"]');
  if (platform) grafanaViewState.platform = platform;
  grafanaViewState.selected = { kind: 'logs', id: null };
  if (tab && activeTab !== 'grafana') tab.click();
  else selectGrafana({ kind: 'logs', id: null });
}

// --- The plan a session belongs to: its project's, or the map its PR or issue is a ticket of ---

/**
 * The open wayfinder maps a PR or issue is a ticket of, as the GitHub tab read
 * them (github-view.js). Not read here: that reads every map's tracker in each
 * repo, too much for a label.
 */
function sessionMapPlansFor(key) {
  return (typeof githubViewState !== 'undefined' ? githubViewState.mapPlans?.[key.toLowerCase()] : null) || [];
}

// Every project plan's issues and PRs → that project. Mostly from the plans
// already read (a project's Plan tab keeps its tracker in githubTabState); the
// rest once per run of the app, one plan at a time: a plan's tracker costs
// GitHub some 27 points, too much to read again for a label.
const sessionProjectPlans = { index: new Map(), read: false, live: null, liveAt: 0 };

function sessionProjectPlanFor(key) {
  if (!sessionProjectPlans.read) { sessionProjectPlans.read = true; setTimeout(readSessionProjectPlans, 3000); }
  const k = key.toLowerCase();
  return sessionLivePlanIndex().get(k) || sessionProjectPlans.index.get(k) || null;
}

/** The plans the app has open now, indexed again at most every few seconds. */
function sessionLivePlanIndex() {
  if (sessionProjectPlans.live && Date.now() - sessionProjectPlans.liveAt < 5000) return sessionProjectPlans.live;
  const index = new Map();
  for (const project of (cachedProjectTreeAll?.projects || []).filter(p => p.githubRefs?.length)) {
    for (const ref of project.githubRefs) indexPlanItems(index, project, githubTabState(project.id).results.get(ref));
  }
  sessionProjectPlans.live = index;
  sessionProjectPlans.liveAt = Date.now();
  return index;
}

function indexPlanItems(index, project, result) {
  for (const item of result?.items || []) {
    if (item.number && !index.has(`${item.repo}#${item.number}`.toLowerCase())) index.set(`${item.repo}#${item.number}`.toLowerCase(), project);
    // As project-maps.js planPullRequests: linked or closing PRs, and mentions from the ticket's own repo.
    const work = (item.pullRequests || []).filter(p => p.link !== 'mentions' || String(p.repo).toLowerCase() === String(item.repo).toLowerCase());
    for (const pr of work) if (!index.has(`${pr.repo}#${pr.number}`.toLowerCase())) index.set(`${pr.repo}#${pr.number}`.toLowerCase(), project);
  }
}

async function readSessionProjectPlans() {
  const projects = (cachedProjectTreeAll?.projects || []).filter(p => p.githubRefs?.length);
  // Asked before the projects were known: try again in a while.
  if (!projects.length) { setTimeout(readSessionProjectPlans, 5000); return; }
  const index = new Map();
  // One plan at a time, skipping the ones open already: all at once trips GitHub's limit on bursts.
  for (const project of projects) {
    for (const ref of project.githubRefs) {
      if (githubTabState(project.id).results.get(ref)) continue;
      const result = await window.api.getGithubTracker(ref).catch(() => null);
      if (result && !result.error) indexPlanItems(index, project, result);
    }
  }
  sessionProjectPlans.index = index;
  refreshSidebarContextLabels();
  // The GitHub tab groups its PRs by these plans too.
  if (typeof renderGithubViewList === 'function' && activeTab === 'github') renderGithubViewList();
  if (activeSessionId) renderSessionContextHeader();
}

/** The project made from a map, when there is one. */
function projectForMap(mapKey) {
  const k = mapKey.toLowerCase();
  return (cachedProjectTreeAll?.projects || []).find(p => (p.githubRefs || []).some(r => String(r).toLowerCase() === k)) || null;
}

function sessionPlanLabel(title) {
  // The name as the projects overview shows it; the row ends it in an ellipsis.
  return `Plan: ${String(title || '')}`;
}

/**
 * The plan a session belongs to, as a context: the GitHub plan of the
 * project it was started in, else the wayfinder map whose ticket its PR or
 * issue is. Null for none. `ownProject` says it is the session's own project.
 */
function sessionPlanContext(sessionId, contexts = sessionContexts(sessionId)) {
  const session = sessionMap.get(sessionId) || openSessions.get(sessionId)?.session || null;
  const owner = session && typeof projectForSession === 'function' ? projectForSession(session) : null;
  // Only a project the session was started in: one whose folder it merely runs in is no plan of it.
  if (owner && !owner.byCwd && owner.project.githubRefs?.length) {
    const project = owner.project;
    return { kind: 'map', key: `map:${project.githubRefs[0].toLowerCase()}`, ownProject: true, label: sessionPlanLabel(project.name), title: `Plan of ${project.name}`, open: () => openProjectAt(project, 'plan') };
  }
  const works = contexts.filter(c => c.kind === 'pr' || c.kind === 'issue');
  // The plan of a project that lists its PR or issue.
  for (const c of works) {
    const project = sessionProjectPlanFor(c.ref || c.key);
    if (!project) continue;
    return {
      kind: 'map', key: `map:${project.githubRefs[0].toLowerCase()}`, label: sessionPlanLabel(project.name),
      title: `Plan of ${project.name}\n${c.label} is in it`,
      open: () => {
        const at = prInProject(c.ref || c.key);
        if (at.project?.id === project.id) openGithubContext(c.ref || c.key, at);
        else openProjectAt(project, 'plan');
      },
    };
  }
  // Else the open wayfinder map it is a ticket of.
  for (const c of works) {
    const plan = sessionMapPlansFor(c.ref || c.key)[0];
    if (!plan) continue;
    const project = projectForMap(plan.key);
    return {
      kind: 'map', key: `map:${plan.key.toLowerCase()}`, label: sessionPlanLabel(project?.name || plan.title),
      title: `${plan.key}: ${plan.title}\nThe map ${c.label} is a ticket of${project ? '' : '; opens on GitHub'}`,
      open: () => {
        if (!project) { window.api.openExternal(plan.url); return; }
        const at = prInProject(c.ref || c.key);
        if (at.project?.id === project.id) openGithubContext(c.ref || c.key, at);
        else openProjectAt(project, 'plan');
      },
    };
  }
  return null;
}

/** A session row's plan label (sidebar.js), beside its context label. */
function sessionPlanChip(el, sessionId) {
  const ctx = sessionPlanContext(sessionId);
  // The map icon says it is a plan; the row leaves the word out for the name's sake.
  el.innerHTML = ctx ? sessionContextInner({ ...ctx, label: ctx.label.replace(/^Plan: /, '') }, null) : '';
  el.className = `session-ctx${ctx ? ' session-ctx--map' : ''}`;
  el.title = ctx ? `${ctx.title}\nClick to open` : '';
  el.onclick = ctx ? (e) => { e.stopPropagation(); ctx.open(); } : null;
}

const SESSION_CONTEXT_RANK = ['ticket', 'pr', 'issue', 'alert', 'error', 'logs', 'plan'];

/** The one context a session row shows: ticket, PR, issue, alert, log search or plan item; null for none. */
function sessionContextLabel(sessionId) {
  const contexts = sessionContexts(sessionId).filter(c => SESSION_CONTEXT_RANK.includes(c.kind));
  contexts.sort((a, b) => SESSION_CONTEXT_RANK.indexOf(a.kind) - SESSION_CONTEXT_RANK.indexOf(b.kind));
  return contexts[0] || null;
}

// --- Origin: where a session was opened, and back there ---

/** Where you are now, as a place to come back to: { tab, label, restore } or null in the Sessions tab. */
function sessionPlaceHere() {
  const tab = activeTab;
  if (tab === 'github' && typeof githubTabState === 'function') {
    const sel = githubTabState(GITHUB_VIEW_PROJECT.id).selection;
    if (!sel) return null;
    const key = sel.view !== 'issue' ? sel.view : sel.itemKey;
    return {
      tab, key: `github|${sel.itemKey}|${sel.view}`, label: `PR #${String(key).split('#')[1]}`,
      restore: () => {
        const ghTab = document.querySelector('.sidebar-tab[data-tab="github"]');
        if (ghTab && activeTab !== 'github') ghTab.click();
        openGithubViewItem(sel.itemKey, sel.view);
      },
    };
  }
  if (tab === 'projects') {
    const project = selectedProject();
    if (!project) return null;
    const sel = githubTabState(project.id).selection;
    if (sel) {
      const key = sel.view !== 'issue' ? sel.view : sel.itemKey;
      return { tab, key: `projects|${project.id}|${sel.itemKey}|${sel.view}`, label: `${sel.view !== 'issue' ? 'PR' : 'Issue'} #${String(key).split('#')[1]}`, restore: () => { githubTabState(project.id).selection = { ...sel }; openProjectAt(project, 'plan'); } };
    }
    const navTab = projectNavigation(project).tab || PROJECT_DEFAULT_TAB;
    return { tab, key: `projects|${project.id}|${navTab}`, label: project.name, restore: () => openProjectAt(project, navTab) };
  }
  if (tab === 'helpscout' && helpscoutViewState.selectedId) {
    const id = helpscoutViewState.selectedId;
    const number = helpscoutViewState.conversation?.number;
    return { tab, key: `helpscout|${id}`, label: number ? `Ticket #${number}` : 'Ticket', restore: () => openHelpscoutTicket(id) };
  }
  if (tab === 'grafana') {
    const sel = { ...grafanaViewState.selected };
    const alert = sel.kind === 'alert' ? grafanaViewState.alerts?.find(a => a.uid === sel.id) : null;
    const restore = () => {
      if (sel.kind === 'alert') { openGrafanaAlert(sel.id); return; }
      if (sel.kind === 'logs') { openGrafanaLogs(grafanaViewState.platform); return; }
      const grafanaTab = document.querySelector('.sidebar-tab[data-tab="grafana"]');
      if (grafanaTab && activeTab !== 'grafana') { grafanaViewState.selected = sel; grafanaTab.click(); } else selectGrafana(sel);
    };
    return { tab, key: `grafana|${sel.kind}|${sel.id ?? ''}`, label: alert ? `Alert: ${alert.title}` : sel.kind === 'logs' ? 'Logs' : observabilityPlaceLabel(sel) || 'Production', restore };
  }
  return null;
}

/** Called when a session is opened from a place: the back button and closing it lead there. */
function rememberSessionOrigin(sessionId, place = sessionPlaceHere()) {
  if (!sessionId || !place) return;
  sessionOrigins.set(sessionId, place);
  if (sessionId === activeSessionId) renderSessionContextHeader();
}

/** On closing or stopping a session: back to its origin, if you are still in that tab. */
function returnFromSession(sessionId) {
  const origin = sessionOrigins.get(sessionId);
  sessionOrigins.delete(sessionId);
  leaveSessionSplit();
  if (origin) { if (origin.tab === activeTab) origin.restore(); return; }
  // Opened before this run of the app: a ticket's session still leads back to it.
  if (typeof returnToHelpscoutTicket === 'function') returnToHelpscoutTicket(sessionId);
}

// --- The session beside a page ---

const sessionSplits = new Map(); // tab → { viewer, className, hide, applies(sessionId) }

/**
 * A tab whose page a shown session sits beside. `viewer` is its main element,
 * `className` the class on #main that splits it, `hide()` puts the page back
 * alone, `applies(sessionId)` says whether this session should (default all).
 */
function registerSessionSplit(tab, spec) {
  sessionSplits.set(tab, spec);
}

/** From showSession: put the page back beside the session, in a tab that has one. */
function onSessionSplitShown(sessionId) {
  // A PR walkthrough: the session on the left, the PR's files on the right.
  if (prWalkApplies(sessionId)) { showPrWalk(sessionId); return true; }
  const spec = sessionSplits.get(activeTab);
  if (!spec || gridViewActive || (spec.applies && !spec.applies(sessionId))) return false;
  mainEl.classList.add(spec.className);
  spec.viewer().style.display = 'flex';
  placeholder.style.display = 'none';
  terminalArea.style.display = '';
  if (spec.onShown) spec.onShown(sessionId);
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  return true;
}

/** Undo any split: the page alone again. */
function leaveSessionSplit() {
  if (mainEl.classList.contains('pr-walk')) {
    mainEl.classList.remove('pr-walk', 'pr-walk--brief');
    if (activeTab === 'github') terminalArea.style.display = 'none';
    else githubViewer.style.display = 'none';
    // The Sessions tab: the session alone until its next step.
    if (activeTab === 'sessions') prWalkSteps.delete(activeSessionId);
    if (activeTab === 'projects') { terminalArea.style.display = 'none'; projectViewer.style.display = ''; }
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    renderSessionContextHeader();
  }
  for (const [tab, spec] of sessionSplits) {
    if (!mainEl.classList.contains(spec.className)) continue;
    mainEl.classList.remove(spec.className);
    if (activeTab === tab) terminalArea.style.display = 'none';
    if (spec.onLeave) spec.onLeave();
  }
}

// The GitHub tab: the PR panel on the left.
registerSessionSplit('github', { viewer: () => githubViewer, className: 'ghv-split', hide: () => leaveSessionSplit() });

// A project: only sessions opened from its PR panel sit beside the Plan tab;
// the others open in the project's working view (strip, panes, terminal).
const projectSplitSessions = new Set();
let projectSplitNext = false; // a PR session being launched from a project's panel
// The session sits under the project's header: its height, kept current while
// split (the page redraws its header, so the observer follows the new one).
let observedProjectHead = null;
const projectHeadObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measureProjectHead()) : null;
function measureProjectHead() {
  const head = projectViewer.querySelector('.ws-header');
  if (!head) return;
  mainEl.style.setProperty('--proj-head-h', `${head.offsetHeight}px`);
  if (projectHeadObserver && head !== observedProjectHead && mainEl.classList.contains('proj-split')) {
    projectHeadObserver.disconnect();
    projectHeadObserver.observe(head);
    observedProjectHead = head;
  }
}
window.addEventListener('resize', () => { if (mainEl.classList.contains('proj-split')) measureProjectHead(); });
registerSessionSplit('projects', {
  viewer: () => projectViewer,
  className: 'proj-split',
  applies: (sessionId) => projectSplitSessions.has(sessionId) || projectSplitNext,
  onShown: () => measureProjectHead(),
  onLeave: () => { projectHeadObserver?.disconnect(); observedProjectHead = null; },
  hide: () => leaveSessionSplit(),
});

/**
 * Starts a session from a project's Plan tab (a ticket, a todo, the next wayfinder ticket) beside the
 * plan, as a PR's session is, with the way back to it: the plan stays in view, so the next session
 * is one click away instead of via the Sessions tab. Anywhere else it starts as before.
 */
async function launchBesidePlan(project, target, options) {
  if (project?.isGithubView || activeTab !== 'projects') return launchNewSession(target, options);
  const origin = sessionPlaceHere();
  projectSplitNext = true;
  let sessionId;
  try { sessionId = await launchNewSession(target, options, { focus: true }); } finally { projectSplitNext = false; }
  if (sessionId) {
    rememberSessionOrigin(sessionId, origin);
    projectSplitSessions.add(sessionId);
  }
  return sessionId;
}

/** Opens an existing session beside the project's plan, with the way back to it. */
function openSessionBesidePlan(session, project) {
  if (project && !project.isGithubView && activeTab === 'projects') {
    rememberSessionOrigin(session.sessionId);
    projectSplitSessions.add(session.sessionId);
  }
  openSession(session);
}

function sessionSplitActive() {
  return mainEl.classList.contains('pr-walk') || [...sessionSplits.values()].some(spec => mainEl.classList.contains(spec.className));
}

// --- Cmd+arrow in a tab with a session beside its page ---
// There the arrows step through the page's own list (PRs, tickets, alerts)
// instead of through sessions; the session beside it follows: the selected
// entity's running session, or none.

const SPLIT_STEP_ROWS = {
  github: { root: () => githubViewContent, rows: '.ghv-row[data-item]', current: 'selected', follow: () => followGithubSelection(GITHUB_VIEW_PROJECT) },
  helpscout: { root: () => helpscoutViewContent, rows: '.ghv-row[data-conv]', current: 'selected' },
  grafana: { root: () => grafanaViewContent, rows: '.gfv-row:not([data-obs-fold])', current: 'active' },
  // A project's plan only while a session sits beside it; else its sessions as usual.
  projects: {
    root: () => projectViewer, rows: '.gh-item[data-item]', current: 'selected',
    applies: () => mainEl.classList.contains('proj-split') || mainEl.classList.contains('pr-walk'),
    follow: () => { const project = selectedProject(); if (project) followGithubSelection(project); },
  },
};

/** Whether Cmd+arrow steps through this tab's own list now. */
function splitStepApplies() {
  const step = SPLIT_STEP_ROWS[activeTab];
  return !!step && !gridViewActive && (!step.applies || step.applies());
}

/** Select the next (dir 1) or previous (-1) row of the tab's list. False when the tab has none to step. */
function stepSplitEntity(dir) {
  if (!splitStepApplies()) return false;
  const step = SPLIT_STEP_ROWS[activeTab];
  const rows = [...(step.root()?.querySelectorAll(step.rows) || [])].filter(r => r.offsetParent !== null);
  if (!rows.length) return true;
  const at = rows.findIndex(r => r.classList.contains(step.current));
  const next = rows[at === -1 ? (dir > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + dir))];
  if (next === rows[at]) return true;
  next.click();
  if (step.follow) step.follow();
  // The list redraws on selecting: bring the new selection into view.
  requestAnimationFrame(() => step.root()?.querySelector(`${step.rows}.${step.current}`)?.scrollIntoView({ block: 'nearest' }));
  return true;
}

/** After stepping to a PR or issue: its running session beside the page, or the page alone. */
function followGithubSelection(project) {
  const sel = githubTabState(project.id).selection;
  if (!sel) { leaveSessionSplit(); return; }
  const key = sel.view === 'issue' ? sel.itemKey : sel.view;
  const ids = sel.view === 'issue' ? sessionsLinkedTo('issue', String(key).toLowerCase()) : prSessionIds(project, key);
  const id = ids.find(sid => openSessions.has(sid) && !openSessions.get(sid).closed);
  if (!id) { leaveSessionSplit(); return; }
  if (id === activeSessionId && sessionSplitActive()) return;
  rememberSessionOrigin(id);
  if (!project.isGithubView) projectSplitSessions.add(id);
  showSession(id);
}

// --- A PR walkthrough: the session on the left, the PR's files on the right ---
// A walkthrough session (/pr-walkthrough) sends the files of each step it
// explains through its show_pr_files tool (preview-mcp.js). They show in Files
// changed (the GitHub tab's review, in githubViewer) right of the session, in
// whatever tab it is open: in the Sessions tab from its first step on, in the
// GitHub tab and beside a project's plan from the start, there under a short
// brief of the PR and plan item. Out of sight, a step waits until the session
// is shown (applyPendingPrStep). The tool hears back what happened.

const pendingPrSteps = new Map(); // sessionId → { pr, title, files }
const prWalkSteps = new Map(); // sessionId → the last step shown
const prWalkDetails = new Map(); // PR key (lower case) → its detail for the brief, a promise while read
let prWalkLaunching = null; // the PR a walkthrough is being started on (startPrSessionByKey)

/** A session that walks through a PR: started as one, or one that sent a step. */
function isPrWalkSession(sessionId) {
  if (prWalkLaunching || prWalkSteps.has(sessionId) || pendingPrSteps.has(sessionId)) return true;
  if (typeof prSessionLabels !== 'undefined' && prSessionLabels.get(sessionId) === PR_SESSION_KINDS.walkthrough.running) return true;
  const session = sessionMap.get(sessionId) || openSessions.get(sessionId)?.session;
  return /^\/pr-walkthrough\b/.test(String(session?.firstPrompt || '').trim());
}

/** The PR a walkthrough session is on: its last step's, else the one it is linked to. */
function prWalkKey(sessionId) {
  const step = prWalkSteps.get(sessionId) || pendingPrSteps.get(sessionId);
  if (step) return step.pr;
  const link = (sessionLinkRows.get(sessionId) || []).find(l => l.kind === 'pr');
  if (link) return String(link.ref);
  return prWalkLaunching || sessionContexts(sessionId).find(c => c.kind === 'pr')?.ref || null;
}

/** Whether a session on screen takes the walkthrough layout in this tab. */
function prWalkApplies(sessionId) {
  if (gridViewActive || !isPrWalkSession(sessionId) || !prWalkKey(sessionId)) return false;
  if (prWalkSteps.has(sessionId)) return true;
  return activeTab === 'github' || (activeTab === 'projects' && (projectSplitSessions.has(sessionId) || projectSplitNext));
}

function showPrWalk(sessionId) {
  const key = prWalkKey(sessionId);
  // Beside a PR or plan the session gets a brief of what it walks through.
  const brief = activeTab !== 'sessions';
  mainEl.classList.add('pr-walk');
  mainEl.classList.toggle('pr-walk--brief', brief);
  if (activeTab === 'projects') projectViewer.style.display = 'none';
  githubViewer.style.display = 'flex';
  placeholder.style.display = 'none';
  terminalArea.style.display = '';
  const state = githubTabState(GITHUB_VIEW_PROJECT.id);
  const step = prWalkSteps.get(sessionId);
  if (step && state.review?.step?.source !== step) openGithubReviewStep(GITHUB_VIEW_PROJECT, step.pr, step);
  else if (!step && state.review?.prKey !== key) openGithubReview(GITHUB_VIEW_PROJECT, key, '');
  else if (typeof renderGithubViewMain === 'function') renderGithubViewMain();
  renderPrWalkBrief(sessionId, brief ? key : null);
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}

// Put above the terminal on first use: app.js, which holds terminalArea, loads after this file.
const sessionBrief = document.createElement('div');
sessionBrief.id = 'session-brief';

/** The brief above a walkthrough session: plan item, the PR with its status, its first paragraph. */
function renderPrWalkBrief(sessionId, key) {
  if (!sessionBrief.isConnected) terminalArea.prepend(sessionBrief);
  if (!key) { sessionBrief.innerHTML = ''; return; }
  const lower = key.toLowerCase();
  if (!prWalkDetails.has(lower)) {
    prWalkDetails.set(lower, window.api.getGithubPullRequest(githubTarget(key)).catch(() => null).then((d) => {
      prWalkDetails.set(lower, d && !d.error ? d : { failed: true });
      if (sessionId === activeSessionId && mainEl.classList.contains('pr-walk--brief')) renderPrWalkBrief(sessionId, key);
    }));
  }
  const known = prWalkDetails.get(lower);
  const detail = known && !known.then && !known.failed ? known : null;
  const contexts = sessionContexts(sessionId);
  const place = contexts.filter(c => ['project', 'plan'].includes(c.kind)).map(c => escapeHtml(c.label)).join(' › ');
  const ctx = { kind: 'pr', key: lower, ref: key, label: `PR #${key.split('#')[1]}` };
  const status = sessionContextStatus(ctx);
  const intro = detail?.body ? (githubFirstParagraph(detail.body) || githubMarkdown(detail.body)) : '';
  sessionBrief.innerHTML = `${place ? `<div class="swb-place">${place}</div>` : ''}
    <div class="swb-title"><span class="session-ctx session-ctx--pr${status ? ` ctx-state--${status.state}` : ''}" title="${escapeHtml(status?.text || '').replace(/"/g, '&quot;')}">${sessionContextInner(ctx, status)}</span>
      <span class="swb-name">${escapeHtml(detail?.title || sessionCtxPr(lower)?.title || key)}</span></div>
    ${intro ? `<div class="swb-intro gh-md">${intro}</div>` : ''}`;
}

/** Show a step beside its session: { shown, missing }, { queued } or { error }. */
async function showPrStepBeside(sessionId, step) {
  if (sessionId !== activeSessionId || terminalArea.style.display === 'none' || gridViewActive) { pendingPrSteps.set(sessionId, step); return { queued: true }; }
  pendingPrSteps.delete(sessionId);
  prWalkSteps.set(sessionId, step);
  // Shown again, the session takes the walkthrough layout with the step's files.
  showSession(sessionId);
  return githubReviewStepOutcome(GITHUB_VIEW_PROJECT, step);
}

/** From showSession: a step that came in while the session was out of sight. */
function applyPendingPrStep(sessionId) {
  const step = pendingPrSteps.get(sessionId);
  if (step && !gridViewActive) setTimeout(() => showPrStepBeside(sessionId, step));
}

window.api.onPrStepShow(async (sessionId, step, requestId) => {
  const result = await showPrStepBeside(sessionId, step).catch(err => ({ error: err?.message || String(err) }));
  if (requestId) window.api.prStepResult(requestId, result);
});

// --- The status of what a session works on ---
// A PR's state, reviews and checks, and a ticket's status, for its label and
// its crumb: read for the contexts on screen in one batch, and again once
// SESSION_CTX_STATUS_MS has passed. A list loaded more recently (the GitHub
// tab, the ticket open in the Help Scout tab) wins over what was read here.

const SESSION_CTX_STATUS_MS = 3 * 60 * 1000;
const sessionCtxPrs = new Map(); // 'owner/repo#n' (lower case) → { pr, at }
const sessionCtxTickets = new Map(); // conversation id → { status, at }
const sessionCtxWanted = { prs: new Set(), tickets: new Set(), timer: null };

function wantSessionCtxStatus(set, value) {
  set.add(value);
  if (!sessionCtxWanted.timer) sessionCtxWanted.timer = setTimeout(readSessionCtxStatuses, 50);
}

async function readSessionCtxStatuses() {
  const prs = [...sessionCtxWanted.prs];
  const tickets = [...sessionCtxWanted.tickets];
  sessionCtxWanted.prs.clear();
  sessionCtxWanted.tickets.clear();
  sessionCtxWanted.timer = null;
  const now = Date.now();
  // Marked as read before the answer, so a failing call is not retried on every render.
  for (const key of prs) sessionCtxPrs.set(key, { pr: sessionCtxPrs.get(key)?.pr || null, at: now });
  for (const id of tickets) sessionCtxTickets.set(id, { status: sessionCtxTickets.get(id)?.status || null, at: now });
  const [prResult, ticketResult] = await Promise.all([
    prs.length ? window.api.getGithubPrSummaries(prs).catch(() => null) : null,
    tickets.length ? window.api.getHelpscoutStatuses(tickets).catch(() => null) : null,
  ]);
  let changed = false;
  for (const key of prs) {
    const pr = prResult?.prs?.[key];
    if (!pr) continue;
    changed = changed || JSON.stringify(pr) !== JSON.stringify(sessionCtxPrs.get(key)?.pr);
    sessionCtxPrs.set(key, { pr, at: now });
  }
  for (const id of tickets) {
    const status = ticketResult?.statuses?.[id];
    if (!status) continue;
    changed = changed || status !== sessionCtxTickets.get(id)?.status;
    sessionCtxTickets.set(id, { status, at: now });
  }
  if (changed) refreshSessionContextViews(activeSessionId);
}

/** A PR as the chips show it (shapePr), or null until it is read. */
function sessionCtxPr(key) {
  const known = sessionCtxPrs.get(key);
  const listedAt = typeof githubViewState !== 'undefined' && githubViewState.fetchedAt ? new Date(githubViewState.fetchedAt).getTime() : 0;
  const listed = listedAt > (known?.at || 0) && typeof githubViewItems === 'function'
    ? githubViewItems().map(i => i.pullRequests?.[0]).find(p => p && `${p.repo}#${p.number}`.toLowerCase() === key) : null;
  if (listed) return listed;
  if (!known || Date.now() - known.at > SESSION_CTX_STATUS_MS) wantSessionCtxStatus(sessionCtxWanted.prs, key);
  return known?.pr || null;
}

/** A ticket's status (active, pending, closed or spam), or null until it is read. */
function sessionCtxTicketStatus(id) {
  const open = typeof helpscoutViewState !== 'undefined' ? helpscoutViewState.conversation : null;
  if (open?.id === id && open.status) return open.status;
  const known = sessionCtxTickets.get(id);
  if (!known || Date.now() - known.at > SESSION_CTX_STATUS_MS) wantSessionCtxStatus(sessionCtxWanted.tickets, id);
  return known?.status || null;
}

const SESSION_CTX_PR_STATE_TEXT = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };
const SESSION_CTX_TICKET_STATE_TEXT = { active: 'Active', pending: 'Pending', closed: 'Closed', spam: 'Spam' };

/**
 * A PR's or ticket's status on its label: { state, icon, marks, text }, the
 * state naming its colour (ctx-state--…); null for other contexts and while unknown.
 */
function sessionContextStatus(ctx) {
  if (ctx.kind === 'pr' && typeof githubPrState === 'function') {
    const pr = sessionCtxPr(ctx.key);
    if (!pr) return null;
    const state = githubPrState(pr);
    const marks = githubPrMarks(pr);
    const text = [`${SESSION_CTX_PR_STATE_TEXT[state]}${marks.review ? `, ${marks.review}` : ''}`, marks.requested, marks.mine, githubChecksText(pr.state === 'OPEN' ? pr.checks : null, pr.checksFailed)].filter(Boolean).join('\n');
    return { state: `pr-${state}`, icon: SESSION_CONTEXT_STATE_ICONS[`pr-${state}`](), marks: marks.html, text };
  }
  if (ctx.kind === 'ticket' && !ctx.elsewhere) {
    const status = sessionCtxTicketStatus(ctx.ref);
    if (!SESSION_CTX_TICKET_STATE_TEXT[status]) return null;
    return { state: `ticket-${status}`, icon: SESSION_CONTEXT_STATE_ICONS[`ticket-${status}`](), marks: '', text: SESSION_CTX_TICKET_STATE_TEXT[status] };
  }
  return null;
}

/** A crumb's or label's inside: the status icon (else its kind's), the label, the PR's marks. */
function sessionContextInner(ctx, status) {
  const icon = status ? status.icon : SESSION_CONTEXT_ICONS[ctx.kind] ? SESSION_CONTEXT_ICONS[ctx.kind]() : '';
  return `${icon}<span>${escapeHtml(ctx.label)}</span>${status?.marks ? `<span class="ctx-marks">${status.marks}</span>` : ''}`;
}

// --- The terminal header's breadcrumb ---

const SESSION_CONTEXT_ICONS = {
  project: () => PICONS.folder(11), plan: () => PICONS.check(11),
  pr: () => '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="m13 3-3 3 3 3"/></svg>',
  issue: () => '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>',
  ticket: () => '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v12H8l-4 4z"/></svg>',
  alert: () => '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20z"/><path d="M12 10v4"/><path d="M12 17h.01"/></svg>',
  logs: () => PICONS.list(11),
  // A folded map: the plan a session belongs to.
  map: () => '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15"/><path d="M15 6v15"/></svg>',
};

// A PR's and a ticket's icon by status, coloured by ctx-state--… (style.css).
const SESSION_CTX_SVG = (body, extra = '') => `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"${extra}>${body}</svg>`;
const SESSION_CONTEXT_STATE_ICONS = {
  'pr-open': () => SESSION_CONTEXT_ICONS.pr(),
  'pr-draft': () => SESSION_CTX_SVG('<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 9v1.5"/><path d="M18 13v1.5"/>'),
  'pr-merged': () => SESSION_CTX_SVG('<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="12" r="2.5"/><path d="M6 7.5v9"/><path d="M6 7.5c0 2.6 2.4 4.5 5.4 4.5h4.1"/>'),
  'pr-closed': () => SESSION_CTX_SVG('<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="m15.5 4.5 5 5"/><path d="m20.5 4.5-5 5"/>'),
  'ticket-active': () => SESSION_CONTEXT_ICONS.ticket(),
  'ticket-pending': () => SESSION_CTX_SVG('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  'ticket-closed': () => SESSION_CTX_SVG('<path d="M4 4h16v12H8l-4 4z"/><path d="m8.5 10 2.5 2.5 4.5-4.5"/>'),
  'ticket-spam': () => SESSION_CTX_SVG('<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>'),
};

const terminalHeaderContext = document.getElementById('terminal-header-context');

/** The back button, the breadcrumb and the Hide button for the session on screen. */
/** How many PRs and issues the session header shows in a row before "+N". */
const SESSION_HEADER_WORKS = 5;

function renderSessionContextHeader() {
  if (!terminalHeaderContext) return;
  const id = activeSessionId;
  if (!id) { terminalHeaderContext.innerHTML = ''; terminalHeaderContext.style.display = 'none'; return; }
  const all = sessionContexts(id, { withPlan: true });
  // One PR or issue in the breadcrumb, as in the sidebar row: the rest behind
  // "+N", and its PR's place in a stack behind "pos/size", each a menu.
  const label = sessionContextLabel(id);
  const works = all.filter(c => c.kind === 'pr' || c.kind === 'issue');
  const main = works.find(c => c.key === label?.key) || works[0] || null;
  // Up to five in a row, the main one first; any more behind "+N".
  const shown = main ? [main, ...works.filter(c => c !== main)].slice(0, SESSION_HEADER_WORKS) : [];
  const others = works.filter(c => !shown.includes(c));
  const last = shown[shown.length - 1];
  // The shown ones together, in that order, where the first of them was.
  const contexts = [];
  for (const c of all) {
    if (!works.includes(c)) contexts.push(c);
    else if (c === works[0]) contexts.push(...shown);
  }
  const prCtx = main?.kind === 'pr' ? main : null;
  const stack = prCtx ? sessionCtxStack(prCtx.key) : null;
  const place = stack ? githubStackPlace(stack, Number(String(prCtx.ref || prCtx.key).split('#')[1])) : null;
  const origin = sessionOrigins.get(id);
  const split = sessionSplitActive();
  // Beside its page the origin is already in view: no back button then.
  // When the breadcrumb already names the origin, the button just says Back.
  const named = origin && contexts.some(c => c.label === origin.label);
  const back = origin && !split ? `<button type="button" class="ctx-back" data-ctx-back="1" title="${escapeHtml(`Back to ${origin.label}, where this session was opened`).replace(/"/g, '&quot;')}">${PICONS.back(11)}<span>${escapeHtml(named ? 'Back' : origin.label)}</span></button>` : '';
  // Project › what it works on · and more: a chevron after the project, a dot between the rest.
  const crumbs = contexts.map((c, i) => {
    const sep = !i ? '' : (contexts[i - 1].kind === 'project' ? '<span class="ctx-sep">›</span>' : '<span class="ctx-sep ctx-sep--dot"></span>');
    const status = sessionContextStatus(c);
    const title = status ? `${c.title}\n${status.text}` : c.title;
    const extra = (c === last && others.length ? `<button type="button" class="session-ref-btn ctx-ref-btn" data-ctx-more title="${escapeHtml(`Also works on:\n${others.map(o => { const t = o.kind === 'pr' ? sessionCtxPr(o.key)?.title : ''; return t ? `${o.label}: ${t}` : o.label; }).join('\n')}\nClick for the list`).replace(/"/g, '&quot;')}">+${others.length}</button>` : '')
      + (c === main && place && stack.entries.length > 1 ? `<button type="button" class="session-ref-btn ctx-ref-btn session-ref-stack" data-ctx-stack title="${escapeHtml(`${prCtx.label} is ${place.entry.position} of ${stack.size} in stack #${stack.number}, onto ${stack.base}\nClick to see the whole stack`).replace(/"/g, '&quot;')}">${GITHUB_STACK_ICON}${place.entry.position}/${stack.size}</button>` : '');
    return `${sep}<button type="button" class="ctx-crumb ctx-crumb--${c.kind}${status ? ` ctx-state--${status.state}` : ''}${c.detected ? ' ctx-crumb--detected' : ''}" data-ctx="${i}" title="${escapeHtml(title).replace(/"/g, '&quot;')}">${sessionContextInner(c, status)}</button>${extra}`;
  }).join('');
  // Beside a page: take the session full width in the Sessions tab (its back button returns), or hide it.
  const walkHere = split && activeTab === 'sessions' && mainEl.classList.contains('pr-walk');
  const hide = walkHere ? '<button type="button" class="ctx-hide" data-ctx-hide="1" title="The session alone; the next step shows its files again">Hide files</button>'
    : split ? '<button type="button" class="ctx-hide" data-ctx-full="1" title="Open it full width in the Sessions tab; Back there returns here"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg><span>Open in Sessions</span></button>'
    + '<button type="button" class="ctx-hide" data-ctx-hide="1" title="Show the page alone; the session keeps running">Hide session</button>' : '';
  terminalHeaderContext.innerHTML = `${back}${crumbs}<span class="ws-flex"></span>${hide}`;
  terminalHeaderContext.style.display = back || crumbs || hide ? '' : 'none';
  terminalHeaderContext.querySelectorAll('[data-ctx]').forEach(b => { b.onclick = () => contexts[Number(b.dataset.ctx)]?.open(); });
  const moreBtn = terminalHeaderContext.querySelector('[data-ctx-more]');
  if (moreBtn) moreBtn.onclick = () => showSessionRefsMenu(others, moreBtn);
  const stackBtn = terminalHeaderContext.querySelector('[data-ctx-stack]');
  if (stackBtn) stackBtn.onclick = () => showSessionStackMenu(stack, place.entry.number, stackBtn);
  const backBtn = terminalHeaderContext.querySelector('[data-ctx-back]');
  if (backBtn) backBtn.onclick = () => origin.restore();
  const fullBtn = terminalHeaderContext.querySelector('[data-ctx-full]');
  if (fullBtn) fullBtn.onclick = () => openSessionInSessionsTab(id);
  const hideBtn = terminalHeaderContext.querySelector('[data-ctx-hide]');
  if (hideBtn) hideBtn.onclick = () => { const spec = sessionSplits.get(activeTab); if (spec?.hide) spec.hide(); else leaveSessionSplit(); };
  // What the session asked macOS or 1Password for (access-requests.js).
  if (typeof renderAccessHeader === 'function') renderAccessHeader();
}

/**
 * A session row's references (sidebar.js): what it works on, a click goes
 * there; "+2" when it works on more PRs or issues, a menu of them; and the
 * place of its PR in a GitHub stack ("5/10"), a menu of the whole stack.
 */
function sessionContextChip(el, sessionId) {
  const contexts = sessionContexts(sessionId);
  const ctx = sessionContextLabel(sessionId);
  const status = ctx ? sessionContextStatus(ctx) : null;
  const others = ctx ? contexts.filter(c => (c.kind === 'pr' || c.kind === 'issue') && c.key !== ctx.key) : [];
  const prCtx = ctx?.kind === 'pr' ? ctx : contexts.find(c => c.kind === 'pr');
  const stack = prCtx ? sessionCtxStack(prCtx.key) : null;
  const place = stack ? githubStackPlace(stack, Number(String(prCtx.ref || prCtx.key).split('#')[1])) : null;
  el.className = 'session-refs';
  el.innerHTML = !ctx ? '' : `<span class="session-ctx session-ctx--${ctx.kind}${status ? ` ctx-state--${status.state}` : ''}${ctx.detected ? ' session-ctx--detected' : ''}" data-ref-main>${sessionContextInner(ctx, status)}</span>`
    + (others.length ? `<button type="button" class="session-ref-btn" data-ref-more title="${escapeHtml(`Also works on:\n${others.map(o => { const t = o.kind === 'pr' ? sessionCtxPr(o.key)?.title : ''; return t ? `${o.label}: ${t}` : o.label; }).join('\n')}\nClick for the list`).replace(/"/g, '&quot;')}">+${others.length}</button>` : '')
    + (place && stack.entries.length > 1 ? `<button type="button" class="session-ref-btn session-ref-stack" data-ref-stack title="${escapeHtml(`${prCtx.label} is ${place.entry.position} of ${stack.size} in ${typeof githubStackName === 'function' && githubStackNote(stack)?.title ? `\"${githubStackName(stack)}\" (stack #${stack.number})` : `stack #${stack.number}`}, onto ${stack.base}\nClick to see the whole stack`).replace(/"/g, '&quot;')}">${GITHUB_STACK_ICON}${place.entry.position}/${stack.size}</button>` : '');
  el.title = '';
  el.onclick = null;
  const main = el.querySelector('[data-ref-main]');
  if (main) {
    main.title = `${ctx.title}${status ? `\n${status.text}` : ''}\nClick to open`;
    main.onclick = (e) => { e.stopPropagation(); ctx.open(); };
  }
  const more = el.querySelector('[data-ref-more]');
  if (more) more.onclick = (e) => { e.stopPropagation(); showSessionRefsMenu(others, more); };
  const stackBtn = el.querySelector('[data-ref-stack]');
  if (stackBtn) stackBtn.onclick = (e) => { e.stopPropagation(); showSessionStackMenu(stack, place.entry.number, stackBtn); };
}

/** The other PRs and issues a session works on, each a click away. */
function showSessionRefsMenu(contexts, anchor) {
  showContextMenu(contexts.map(c => {
    const status = sessionContextStatus(c);
    const name = c.kind === 'pr' ? sessionCtxPr(c.key)?.title : null;
    return {
      label: name ? `${c.label}  ${name}` : c.label,
      icon: `<span class="ctx-ref-icon${status ? ` ctx-state--${status.state}` : ''}">${status ? status.icon : SESSION_CONTEXT_ICONS[c.kind]?.() || ''}</span>`,
      hint: status ? status.text.split('\n')[0] : '',
      onClick: () => c.open(),
    };
  }), { anchor });
}

/** A whole GitHub stack, top first down to its base, the session's PR marked; each PR opens. */
function showSessionStackMenu(stack, number, anchor) {
  const progress = githubStackProgress(stack);
  const stateText = { merged: 'merged', closed: 'closed', draft: 'draft', open: 'open' };
  showContextMenu([
    { head: `${typeof githubStackName === 'function' ? githubStackName(stack) : `Stack #${stack.number}`} · ${progress.merged}/${progress.total} merged · onto ${stack.base}` },
    ...[...stack.entries].reverse().map(e => {
      const state = githubStackEntryState(e);
      const key = `${e.repo}#${e.number}`;
      return {
        label: `#${e.number}  ${e.title}`,
        icon: `<span class="ctx-stack-node ctx-stack-node--${state}${e.number === number ? ' ctx-stack-node--here' : ''}">${e.position}</span>`,
        hint: e.number === number ? 'this session' : stateText[state],
        onClick: () => openGithubContext(key, { url: e.url, ...prInProject(key) }),
      };
    }),
  ], { anchor });
}

/** The stack a PR is in, as the GitHub tab or the session's PR summary knows it; null for none. */
function sessionCtxStack(key) {
  const k = key.toLowerCase();
  const listed = typeof githubViewItems === 'function' ? githubViewItems().find(i => `${i.repo}#${i.number}`.toLowerCase() === k) : null;
  if (listed?.stack) return listed.stack;
  sessionCtxPr(k);
  return sessionCtxPrs.get(k)?.pr?.stack || null;
}

function refreshSidebarContextLabels() {
  document.querySelectorAll('[data-ctx-session]').forEach(el => sessionContextChip(el, el.dataset.ctxSession));
  document.querySelectorAll('.session-ctx[data-plan-session]').forEach(el => sessionPlanChip(el, el.dataset.planSession));
  if (typeof renderSidebarRail === 'function') renderSidebarRail();
}

/** The session full width in the Sessions tab; where it was beside stays its origin, for Back. */
function openSessionInSessionsTab(sessionId) {
  if (!sessionOrigins.has(sessionId)) rememberSessionOrigin(sessionId);
  leaveSessionSplit();
  const tab = document.querySelector('.sidebar-tab[data-tab="sessions"]');
  if (tab && activeTab !== 'sessions') tab.click();
  if (openSessions.has(sessionId)) showSession(sessionId);
}

/** A session's context changed (a link came in, its branch PR was found): the header and its rows. */
function refreshSessionContextViews(sessionId) {
  if (sessionId === activeSessionId) renderSessionContextHeader();
  refreshSidebarContextLabels();
  paintPrSessionMarks();
}

// --- Running sessions on a PR, shown in its number label ---

const PR_SESSION_RANK = { idle: 0, working: 1, needs: 2 };
const PR_SESSION_TITLES = {
  needs: 'A Claude session on this PR needs you',
  working: 'A Claude session is working on this PR',
  idle: 'A Claude session on this PR is waiting for your next prompt',
};
let prSessionCache = null; // { at, states }

/**
 * PR key (lower case) → the state of the running sessions on it: needs (asked
 * for you, or a turn you have not read), working, or idle; the one most in
 * need wins. A session is on a PR when it is linked to it or works on its
 * branch. Read again at most every half second, as every label asks.
 */
function prSessionStates() {
  if (prSessionCache && Date.now() - prSessionCache.at < 500) return prSessionCache.states;
  const states = new Map();
  const running = new Set([...activePtyIds, ...[...pendingSessions.keys()].filter(isSessionRunning)]);
  for (const id of running) {
    const busy = sessionBusyState.get(id) === true;
    const state = attentionSessions.has(id) || (responseReadySessions.has(id) && !busy) ? 'needs' : busy ? 'working' : 'idle';
    // Its PRs, and the plan issue it was started on ("owner/repo#n") for the graph's cards.
    const keys = new Set(sessionContexts(id).filter(c => c.kind === 'pr' || c.kind === 'issue').map(c => c.key.toLowerCase()));
    // Running sessions are few, so their branch is read even when not opened in this run.
    const branchPr = sessionBranchPr(id);
    if (branchPr) keys.add(branchPr.key.toLowerCase());
    for (const key of keys) {
      if (!states.has(key) || PR_SESSION_RANK[state] > PR_SESSION_RANK[states.get(key)]) states.set(key, state);
    }
  }
  prSessionCache = { at: Date.now(), states };
  return states;
}

/** The Claude mark for a PR's number label, or '' when no session runs on it. */
function prSessionMark(prKey) {
  const state = prSessionStates().get(String(prKey).toLowerCase());
  if (!state) return '';
  return `<span class="gh-pr-claude gh-pr-claude--${state}" title="${escapeHtml(PR_SESSION_TITLES[state])}">${ICONS.claude(10)}</span>`;
}

const ITEM_SESSION_TITLES = {
  needs: 'A Claude session on this issue or its PR needs you',
  working: 'A Claude session is working on this issue or its PR',
  idle: 'A Claude session on this issue or its PR is waiting for your next prompt',
};

/**
 * The Claude mark for a plan issue's card: the running sessions started on
 * the issue or working on one of its PRs, the one most in need winning.
 */
function itemSessionMark(itemKey, prKeys = []) {
  const states = prSessionStates();
  let best = null;
  for (const key of [itemKey, ...prKeys]) {
    const state = states.get(String(key).toLowerCase());
    if (state && (!best || PR_SESSION_RANK[state] > PR_SESSION_RANK[best])) best = state;
  }
  return best ? `<span class="gh-pr-claude gh-pr-claude--${best}" title="${escapeHtml(ITEM_SESSION_TITLES[best])}">${ICONS.claude(10)}</span>` : '';
}

/** Sessions started, stopped or changed state: the marks on screen follow. */
function paintPrSessionMarks() {
  prSessionCache = null;
  for (const card of document.querySelectorAll('.gh-gcard[data-item]')) {
    const slot = card.querySelector('.gh-gcard-claude');
    const html = itemSessionMark(card.dataset.item, (card.dataset.prs || '').split(' ').filter(Boolean));
    if (slot && slot.innerHTML !== html) slot.innerHTML = html;
  }
  const chips = document.querySelectorAll('.gh-pr[data-pr]');
  if (!chips.length) return;
  for (const chip of chips) {
    const html = prSessionMark(chip.dataset.pr);
    const old = chip.querySelector('.gh-pr-claude');
    if (old && old.outerHTML === html) continue;
    if (old) old.remove();
    if (html) chip.querySelector('.gh-pr-num')?.insertAdjacentHTML('afterend', html);
  }
}

loadSessionLinks().then(() => refreshSessionContextViews(activeSessionId));
// Read the statuses again now and then; a change redraws the labels (readSessionCtxStatuses).
setInterval(() => { if (!document.hidden) refreshSessionContextViews(activeSessionId); }, SESSION_CTX_STATUS_MS + 5000);
