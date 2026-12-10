// --- GitHub tab: your pull requests and the ones waiting for your review ---
// The sidebar lists both, and below them (folded) the latest merged or closed
// ones you opened or were asked to review, read live from GitHub; picking one
// shows the same PR panel the projects' Plan tab has (merge, checks, reviews, Claude
// sessions, Files changed). It runs as the pseudo-project GITHUB_VIEW_PROJECT
// in its own viewer (#github-viewer), so that code needs no second copy.
// Above the lists a search box and filters (product, repo, plan, type)
// narrow all three; each row shows its type (github-pr-filter.js).
// Depends on: project-github-view.js (GITHUB_VIEW_PROJECT, githubTabState,
// githubPrChip, githubItemKey, selectGithubItem, paintGithubPanel,
// renderProjectGithubTab), utils.js (escapeHtml, formatDate), PICONS,
// session-context.js (sessionContexts, leaveSessionSplit),
// github-pr-filter.js (prType, prTypeIcon, prProducts, prPlans, prMatches, filterActive, REPO_PRODUCTS).

const githubViewContent = document.getElementById('github-content');
const githubViewer = document.getElementById('github-viewer');
const GITHUB_VIEW_REFRESH_MS = 2 * 60 * 1000;

const githubViewState = { foldedPlans: new Set(), queues: null, queuesError: null, foldedStacks: new Set(), mine: null, review: null, closed: null, error: null, loading: false, fetchedAt: null, timer: null, filter: null, foldedByHand: new Set(), reviewedByMe: new Map() };
// GitHub's search lags a review behind: a PR you just reviewed stays out of
// Review requested this long, unless asked again since.
const GITHUB_VIEW_REVIEWED_MS = 10 * 60 * 1000;
const GITHUB_VIEW_FOLDS_KEY = 'githubViewFolds';
const GITHUB_VIEW_FILTER_KEY = 'githubViewFilter';

/** The search and filters: the text lives only while the app runs, the rest is remembered. */
function githubViewFilter() {
  if (!githubViewState.filter) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(GITHUB_VIEW_FILTER_KEY) || '{}') || {}; } catch {}
    githubViewState.filter = { q: '', product: saved.product || '', repo: saved.repo || '', plan: saved.plan || '', types: Array.isArray(saved.types) ? saved.types : [] };
  }
  return githubViewState.filter;
}

function setGithubViewFilter(change) {
  const f = Object.assign(githubViewFilter(), change);
  // A new filter opens the sections with matches again, also ones folded by hand.
  githubViewState.foldedByHand.clear();
  // A repo that is not the product's goes when the product changes.
  if ('product' in change && f.repo && f.product && !githubViewItems().some(i => i.repo === f.repo && prProducts(i).includes(f.product))) f.repo = '';
  try { localStorage.setItem(GITHUB_VIEW_FILTER_KEY, JSON.stringify({ product: f.product, repo: f.repo, plan: f.plan, types: f.types })); } catch {}
  if ('q' in change) searchAllGithubPrs();
  renderGithubViewList();
}

// --- Searching all pull requests, not only yours ---
// A search of two or more characters also asks GitHub for every PR in the
// repos' owners (open, merged or closed): by title, text, number or author.
// They show under "All pull requests", without the ones already listed.

const GITHUB_SEARCH_DELAY_MS = 400;
let githubSearchTimer = null;

function searchAllGithubPrs() {
  const s = githubViewState;
  const q = githubViewFilter().q.trim();
  clearTimeout(githubSearchTimer);
  if (q.length < 2) { s.search = null; syncGithubViewResults(); return; }
  if (s.search?.q === q) return;
  s.search = { q, items: s.search?.items || null, loading: true, error: null };
  githubSearchTimer = setTimeout(async () => {
    const owners = [...new Set(githubViewItems().map(i => i.repo.split('/')[0]))];
    const result = await window.api.searchGithubPullRequests(q, owners).catch(err => ({ error: err?.message || String(err) }));
    if (s.search?.q !== q) return; // typed on meanwhile
    s.search = { q, items: result?.error ? [] : result.items || [], loading: false, error: result?.error || null };
    applyGithubMapPlans();
    syncGithubViewResults();
    renderGithubViewList();
  }, GITHUB_SEARCH_DELAY_MS);
}

/** The search's PRs that are not in your own lists, through the other filters (the words GitHub matched itself). */
function githubSearchSection(selectedKey) {
  const search = githubViewState.search;
  if (!search) return '';
  const listed = new Set(githubViewItems().map(i => `${i.repo}#${i.number}`));
  const { q, ...rest } = githubViewFilter();
  const items = (search.items || []).filter(i => !listed.has(`${i.repo}#${i.number}`) && prMatches(i, rest));
  const note = search.loading && !search.items ? 'Searching…' : search.error ? search.error : 'No other pull requests match.';
  return `<div class="ghv-section"><div class="ghv-section-h" title="Every pull request in these repositories that matches the search: title, text, number or author">All pull requests<span class="ghv-count">${search.loading ? '…' : items.length}</span></div>
    ${items.length ? githubViewRows(items, selectedKey) : `<div class="ghv-empty${search.error ? ' gh-error' : ''}">${escapeHtml(note)}</div>`}</div>`;
}

/** A review you just submitted: out of Review requested now, and for a while after (see GITHUB_VIEW_REVIEWED_MS). */
function noteGithubReviewedByMe(prKey) {
  const s = githubViewState;
  s.reviewedByMe.set(prKey, Date.now());
  if (s.review) s.review = withoutJustReviewed(s.review);
  syncGithubViewResults();
  renderGithubViewList();
}

function withoutJustReviewed(items) {
  const s = githubViewState;
  for (const [key, at] of s.reviewedByMe) if (Date.now() - at > GITHUB_VIEW_REVIEWED_MS) s.reviewedByMe.delete(key);
  return items.filter(i => !s.reviewedByMe.has(`${i.repo}#${i.number}`));
}

function githubViewItems() {
  return [...(githubViewState.mine || []), ...(githubViewState.review || []), ...(githubViewState.closed || [])];
}

/** Your lists and the search's other PRs: what the panel can open. */
function githubViewAllItems() {
  return [...githubViewItems(), ...(githubViewState.search?.items || [])];
}

/** Put the lists where the PR panel finds its items (findGithubItem). */
function syncGithubViewResults() {
  const state = githubTabState(GITHUB_VIEW_PROJECT.id);
  // A PR opened from elsewhere (the Todo tab) stays findable across refreshes.
  const opened = state.results.get('github-opened');
  state.results = new Map([['github-view', { items: githubViewAllItems() }]]);
  if (opened) state.results.set('github-opened', opened);
}

/**
 * Open any PR in this tab's panel, also one that is not in its lists.
 * The panel reads the PR itself; the item here only has to exist.
 */
function openGithubViewPullRequest(key, { url = '', title = '' } = {}) {
  const target = githubTarget(key);
  if (!target) return;
  const repo = `${target.owner}/${target.repo}`;
  const tab = document.querySelector('.sidebar-tab[data-tab="github"]');
  if (tab && activeTab !== 'github') tab.click();
  if (!findGithubItem(githubTabState(GITHUB_VIEW_PROJECT.id), key)) {
    const pr = { repo, number: target.number, title: title || `#${target.number}`, url, state: 'OPEN', link: 'linked' };
    const opened = githubTabState(GITHUB_VIEW_PROJECT.id).results.get('github-opened') || { items: [] };
    opened.items = [...opened.items.filter(i => githubItemKey(i) !== key),
      { repo, number: target.number, title: pr.title, url, isPullRequest: true, pullRequests: [pr], status: 'open' }];
    githubTabState(GITHUB_VIEW_PROJECT.id).results.set('github-opened', opened);
  }
  openGithubViewItem(key, key);
}

async function loadGithubView({ quiet = false } = {}) {
  if (githubViewState.loading) return;
  githubViewState.loading = true;
  if (!quiet) renderGithubViewList();
  loadGithubMergeQueues();
  const result = await window.api.getMyGithubPullRequests().catch(err => ({ error: err?.message || String(err) }));
  githubViewState.loading = false;
  if (result?.error) githubViewState.error = result.error;
  else {
    // A list GitHub could not give this time keeps what it had, and says so.
    const missing = result.missing || [];
    githubViewState.error = missing.length ? `GitHub did not answer for ${missing.join(' and ')}; showing the last list.` : null;
    if (!missing.includes('My pull requests') || !githubViewState.mine) githubViewState.mine = result.mine || [];
    if (!missing.includes('Review requested') || !githubViewState.review) githubViewState.review = withoutJustReviewed(result.review || []);
    if (!missing.includes('Merged or closed') || !githubViewState.closed) githubViewState.closed = result.closed || [];
    githubViewState.fetchedAt = result.fetchedAt;
    applyGithubMapPlans();
    syncGithubViewResults();
    loadGithubMapPlans();
    // Your PRs as just read: the auto-fix monitor looks at them too (github-autofix-monitor.js).
    if (!missing.includes('My pull requests')) githubAutofixRun(githubViewState.mine);
  }
  renderGithubViewList();
  // A PR on screen is refreshed with the list.
  if (activeTab === 'github' && !githubTabState(GITHUB_VIEW_PROJECT.id).review) paintGithubPanel(GITHUB_VIEW_PROJECT);
}

/**
 * The plans for the filter: every open wayfinder map in the repos of the
 * lists, and per PR the maps whose tickets it works on (project-maps.js).
 * Read after the lists, as it takes a while; the filter fills in when it is there.
 */
/**
 * The merge queues of the organisations in the lists, asked beside them:
 * one search over every labelled PR. A failed fetch keeps the last queues.
 */
async function loadGithubMergeQueues() {
  if (!window.api.getGithubMergeQueues) return;
  const owners = [...new Set(['MoveLab-Studio', ...githubViewItems().map(i => String(i.repo).split('/')[0])])];
  const result = await window.api.getGithubMergeQueues(owners).catch(err => ({ error: err?.message || String(err) }));
  githubViewState.queuesError = result?.error ? `The merge queue could not be read: ${result.error}` : null;
  if (!result?.error) githubViewState.queues = result.queues || [];
  renderGithubViewList();
}

async function loadGithubMapPlans() {
  // The product repos always, so every map shows, also one with no PR in the lists yet.
  const repos = [...new Set([...Object.keys(REPO_PRODUCTS).map(r => `MoveLab-Studio/${r}`), ...githubViewItems().map(i => i.repo)])];
  const result = await window.api.getGithubMapPlans({ repos }).catch(() => null);
  if (!result || result.error) return;
  githubViewState.maps = result.maps || [];
  githubViewState.mapPlans = result.plans || {};
  applyGithubMapPlans();
  renderGithubViewList();
  // The Sessions tab's plan labels read them too (session-context.js).
  if (typeof refreshSidebarContextLabels === 'function') refreshSidebarContextLabels();
}

function applyGithubMapPlans() {
  for (const item of githubViewAllItems()) item.mapPlans = githubViewState.mapPlans?.[`${item.repo}#${item.number}`.toLowerCase()] || [];
}

function githubViewRow(item, selectedKey) {
  const key = githubItemKey(item);
  const pr = item.pullRequests[0];
  const type = prType(item);
  const place = item.stack ? githubStackPlace(item.stack, item.number) : null;
  const stackBadge = place ? `<span class="ghv-stack-badge" title="${escapeHtml(`In stack #${item.stack.number}: ${place.entry.position} of ${item.stack.size}, onto ${item.stack.base}${place.below ? `\nOn top of #${place.below.number}` : ''}`)}">${GITHUB_STACK_ICON}${place.entry.position}/${item.stack.size}</span>` : '';
  return `<div class="ghv-row${key === selectedKey ? ' selected' : ''}" data-item="${escapeHtml(key)}" title="${escapeHtml(`${item.repo}#${item.number}: ${item.title}`)}">
      <div class="ghv-row-title">${escapeHtml(item.title)}</div>
      <div class="ghv-row-meta"><span class="ghv-type ghv-type--${type.type}" title="${escapeHtml(`${PR_TYPE_LABELS[type.type]}: ${type.reason}`)}" aria-label="${escapeHtml(PR_TYPE_LABELS[type.type])}">${prTypeIcon(type.type)}</span><span class="ghv-row-ref">${escapeHtml(githubRepoName(item.repo))}</span>
        ${item.author && item.author !== 'ghost' ? `<span class="ghv-row-author">${escapeHtml(item.author)}</span>` : ''}
        ${stackBadge}<span class="ws-flex"></span>${githubAutofixChip(key)}${githubPrChip(pr, key)}</div>
    </div>`;
}

/**
 * A list's rows, the PRs of one stack as a chain: its top PR first, down to
 * the branch it lands on. PRs of the stack that are not in this list (merged,
 * someone else's) are short rows in it, so the chain has no holes.
 */
function githubViewRows(items, selectedKey) {
  // Stacks first, then the plans around them: a stack in a plan stays a chain in its block.
  const rows = githubStackGroups(items);
  // A stack's plan is that of any of its PRs: its top one need not be a ticket of the map.
  const planOf = (row) => (row.item ? githubViewPlanOf(row.item) : row.items.map(githubViewPlanOf).find(Boolean) || null);
  const drawRow = (row) => (row.item ? githubViewRow(row.item, selectedKey) : githubViewStack(row, selectedKey));
  return githubPlanGroups(rows, planOf).map(g => (g.plan ? githubViewPlan(g, selectedKey, drawRow) : drawRow(g.item))).join('');
}

/**
 * The plan a PR is in: the open wayfinder map whose ticket it works on (the
 * map plans this tab reads), else the project plan that lists it
 * (session-context.js). { key, title, url, project } or null.
 */
function githubViewPlanOf(item) {
  // In several maps (one names the other's PR): the map in the PR's own repo.
  const maps = item.mapPlans || [];
  const map = maps.find(m => m.key.toLowerCase().startsWith(`${item.repo.toLowerCase()}#`)) || maps[0];
  if (map) {
    const project = typeof projectForMap === 'function' ? projectForMap(map.key) : null;
    return { key: map.key, title: project?.name || map.title, url: map.url, project };
  }
  const project = typeof sessionProjectPlanFor === 'function' ? sessionProjectPlanFor(`${item.repo}#${item.number}`) : null;
  return project ? { key: project.githubRefs[0], title: project.name, url: '', project } : null;
}

/** A plan's PRs as one foldable block: its name, how many, and a way to the plan itself. */
function githubViewPlan({ plan, items: rows }, selectedKey, drawRow) {
  const key = plan.key.toLowerCase();
  const open = !githubViewState.foldedPlans.has(key);
  const prs = rows.reduce((n, r) => n + (r.item ? 1 : r.items.length), 0);
  // The plan's name as the projects overview shows it: the project's, else the map's title.
  const name = String(plan.title || plan.key);
  const icon = typeof SESSION_CONTEXT_ICONS !== 'undefined' ? SESSION_CONTEXT_ICONS.map() : '';
  return `<div class="ghv-plan${open ? '' : ' ghv-plan--shut'}">
      <div class="ghv-plan-h" data-plan="${escapeHtml(key)}" title="${escapeHtml(`${plan.title}\n${prs} PRs in this list. Click to ${open ? 'fold' : 'unfold'}`)}">
        <span class="ghv-fold${open ? '' : ' shut'}">${PICONS.chevronDown(9)}</span><span class="ghv-plan-name">${escapeHtml(name)}</span>
        <span class="ghv-count">${prs}</span><span class="ws-flex"></span>
        <button type="button" class="ghv-plan-open" data-plan-open="${escapeHtml(key)}" data-url="${escapeHtml(plan.url || '')}" title="${plan.project ? `Open ${escapeHtml(plan.project.name)}'s plan` : 'Open the map on GitHub'}">${icon}</button></div>
      ${open ? `<div class="ghv-plan-rows">${rows.map(drawRow).join('')}</div>` : ''}
    </div>`;
}

function githubViewStack({ stack, items }, selectedKey) {
  const key = githubStackKey(stack);
  const open = !githubViewState.foldedStacks.has(key);
  const note = githubStackNote(stack);
  const listed = new Map(items.map(i => [i.number, i]));
  const progress = githubStackProgress(stack);
  const done = progress.merged ? `${progress.merged}/${progress.total} merged` : `${progress.total} PRs`;
  const entries = [...stack.entries].reverse().map(e => {
    const item = listed.get(e.number);
    const state = githubStackEntryState(e);
    const next = progress.next?.number === e.number;
    const body = item ? githubViewRow(item, selectedKey)
      : `<button type="button" class="ghv-stack-other" data-stack-pr="${escapeHtml(`${e.repo}#${e.number}`)}" data-url="${escapeHtml(e.url)}" data-title="${escapeHtml(e.title)}" title="${escapeHtml(`#${e.number}: ${e.title}\n${{ merged: 'Merged', closed: 'Closed', draft: 'Draft', open: 'Open' }[state]}, not in this list. Click to open`)}"><span class="ghv-stack-num">#${e.number}</span><span class="ghv-stack-other-title">${escapeHtml(e.title)}</span></button>`;
    return `<div class="ghv-stack-entry ghv-stack-entry--${state}${next ? ' ghv-stack-entry--next' : ''}"><span class="ghv-stack-node" title="${escapeHtml(`Position ${e.position} of ${stack.size}${next ? ', lands next' : ''}`)}">${e.position}</span>${body}</div>`;
  }).join('');
  return `<div class="ghv-stack${open ? '' : ' ghv-stack--shut'}">
      <div class="ghv-stack-h" data-stack="${escapeHtml(key)}" title="${escapeHtml(`Stack #${stack.number} in ${stack.repo}: each PR builds on the one below it and lands in ${stack.base} from the bottom up.\nClick to ${open ? 'fold' : 'unfold'}`)}">
        <span class="ghv-fold${open ? '' : ' shut'}">${PICONS.chevronDown(9)}</span>${GITHUB_STACK_ICON}<span class="ghv-stack-name">${escapeHtml(githubStackName(stack))}</span>${note?.title ? `<span class="ghv-stack-num">#${stack.number}</span>` : ''}<span class="ghv-row-ref">${escapeHtml(githubRepoName(stack.repo))}</span>
        <span class="ws-flex"></span><button type="button" class="ghv-stack-edit" data-stack-edit="${escapeHtml(key)}" title="${note ? 'Edit' : 'Give'} this stack a title and description (kept in Switchboard)">${PICONS.pencil(10)}</button><span class="ghv-stack-done">${escapeHtml(done)}</span>
        <span class="ghv-stack-bar"><span style="width:${Math.round(100 * progress.merged / Math.max(1, progress.total))}%"></span></span></div>
      ${open && note?.description ? `<div class="ghv-stack-desc">${escapeHtml(note.description)}</div>` : ''}
      ${open ? `<div class="ghv-stack-chain">${entries}<div class="ghv-stack-base"><span class="ghv-stack-node ghv-stack-node--base"></span><code>${escapeHtml(stack.base)}</code></div></div>` : ''}
    </div>`;
}

// --- Stack notes: a title and description of your own; GitHub has neither ---
// Kept in Switchboard's settings (stackNotes), by "owner/repo#stackN"; only you see them.

const STACK_NOTES_SETTING = 'stackNotes';
const githubStackNotes = { notes: null, loading: false };

function githubStackNote(stack) {
  if (githubStackNotes.notes === null && !githubStackNotes.loading) loadGithubStackNotes();
  return githubStackNotes.notes?.[githubStackKey(stack).toLowerCase()] || null;
}

async function loadGithubStackNotes() {
  githubStackNotes.loading = true;
  const saved = await window.api.getSetting(STACK_NOTES_SETTING).catch(() => null);
  githubStackNotes.notes = saved && typeof saved === 'object' ? saved : {};
  githubStackNotes.loading = false;
  repaintGithubStackViews();
}

/** Ask for a stack's title and description; empty fields take the note away. */
async function editGithubStackNote(stack) {
  const note = githubStackNote(stack) || {};
  const result = await showStackNoteDialog(stack, note);
  if (!result) return;
  // Read again first: another window may have saved a note meanwhile.
  const saved = await window.api.getSetting(STACK_NOTES_SETTING).catch(() => null);
  const notes = saved && typeof saved === 'object' ? { ...saved } : {};
  const key = githubStackKey(stack).toLowerCase();
  if (result.title || result.description) notes[key] = { title: result.title, description: result.description };
  else delete notes[key];
  await window.api.setSetting(STACK_NOTES_SETTING, notes);
  githubStackNotes.notes = notes;
  repaintGithubStackViews();
}

function showStackNoteDialog(stack, note) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'add-project-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'add-project-dialog ws-prompt stack-note-dialog';
    dialog.innerHTML = `
      <h3>Stack #${stack.number} in ${escapeHtml(githubRepoName(stack.repo))}</h3>
      <label class="new-project-label">Title</label>
      <div class="folder-input-row"><input type="text" id="stack-note-title" autocomplete="off" placeholder="What the stack builds" value="${escapeHtml(note.title || '')}"></div>
      <label class="new-project-label">Description</label>
      <textarea id="stack-note-desc" rows="4" placeholder="Why it is split this way, what lands when">${escapeHtml(note.description || '')}</textarea>
      <div class="add-project-hint">Kept in Switchboard only: GitHub has no title or description for a stack.</div>
      <div class="add-project-actions">
        <button class="add-project-cancel-btn" type="button" title="${kbdTitle('Cancel', 'esc')}" ${kbdAttrs('esc')}>Cancel</button>
        <button class="add-project-add-btn" type="button" title="${kbdTitle('Save', 'mod+enter')}" ${kbdAttrs('mod+enter')}>Save</button>
      </div>`;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    const title = dialog.querySelector('#stack-note-title');
    const desc = dialog.querySelector('#stack-note-desc');
    const finish = (result) => { overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve(result); };
    const save = () => finish({ title: title.value.trim(), description: desc.value.trim() });
    // Enter saves in the title; in the description it is a new line, Cmd+Enter saves.
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      else if (e.key === 'Enter' && (e.target === title || e.metaKey)) { e.preventDefault(); save(); }
    };
    document.addEventListener('keydown', onKey, true);
    dialog.querySelector('.add-project-cancel-btn').onclick = () => finish(null);
    dialog.querySelector('.add-project-add-btn').onclick = save;
    title.focus();
    title.select();
  });
}

/** Everything that shows a stack's name: the lists, the PR panels, the session rows. */
function repaintGithubStackViews() {
  renderGithubViewList();
  paintGithubPanel(GITHUB_VIEW_PROJECT);
  const project = typeof selectedProject === 'function' ? selectedProject() : null;
  if (project) paintGithubPanel(project);
  if (typeof refreshSidebarContextLabels === 'function') refreshSidebarContextLabels();
}

/** A stack's name: your title, else its number. */
function githubStackName(stack) {
  return githubStackNote(stack)?.title || `Stack #${stack.number}`;
}

// --- The merge queue: per repo, in the order it merges ---

function githubQueueEntryHtml(e, selectedKey, node) {
  const key = `${e.repo}#${e.number}`;
  const stack = e.stack && e.stack.entries.length > 1
    ? (() => {
      const below = e.stack.entries.filter(x => x.position <= (e.stack.entries.find(y => y.number === e.number)?.position || 0) && x.state === 'OPEN');
      return `<span class="ghv-stack-badge" title="${escapeHtml(`${githubStackName(e.stack)}: merges as one with the stack below it:\n${[...below].reverse().map(x => `#${x.number} ${x.title}`).join('\n')}`)}">${GITHUB_STACK_ICON}${below.length} PRs</span>`;
    })()
    : '';
  const review = { APPROVED: ['approved', '✓', 'Approved'], CHANGES_REQUESTED: ['changes', '±', 'Changes requested'] }[e.review];
  const text = e.text || (e.place === 'outside' && e.isDraft ? 'A draft is not queued' : e.place === 'failed' ? 'Failed' : '');
  return `<div class="ghq-entry ghq-entry--${e.place}${key === selectedKey ? ' selected' : ''}" data-queue-pr="${escapeHtml(key)}" data-url="${escapeHtml(e.url)}" data-title="${escapeHtml(e.title)}" title="${escapeHtml(`${key}: ${e.title}\nBy ${e.author}${e.next ? ', labelled automerge:next' : ''}${text ? `\n${text}` : ''}\nClick to open`)}">
      <span class="ghq-node">${node}</span>
      <div class="ghq-body">
        <div class="ghq-title"><span class="ghv-stack-num">#${e.number}</span> ${escapeHtml(e.title)}</div>
        <div class="ghq-meta">${e.next ? '<span class="ghq-next">next</span>' : ''}${stack}<span class="ghq-text">${escapeHtml(text)}</span><span class="ws-flex"></span>${review ? `<span class="gh-review gh-review--${review[0]}" title="${review[2]}">${review[1]}</span>` : ''}${githubChecksDot(e.checks)}</div>
      </div>
    </div>`;
}

function githubQueueRepoHtml(q, selectedKey) {
  const queued = q.queued.map((e, i) => githubQueueEntryHtml(e, selectedKey, e.place === 'head' ? '▶' : i + 1)).join('');
  const aside = (title, list, mark) => list.length ? `<div class="ghq-aside">${escapeHtml(title)}</div>${list.map(e => githubQueueEntryHtml(e, selectedKey, mark)).join('')}` : '';
  return `<div class="ghq-repo">
      <div class="ghq-repo-h"><span class="ghq-repo-name">${escapeHtml(githubRepoName(q.repo))}</span><span class="ws-flex"></span><span class="gh-muted">${q.queued.length ? `${q.queued.length} queued` : 'Nothing queued'}</span></div>
      ${q.queued.length ? `<div class="ghq-chain"><div class="ghq-trunk" title="The head merges first, then the next one moves up"><span class="ghq-node ghq-node--trunk"></span><span>merges into ${escapeHtml(q.queued[0].stack?.base || q.queued[0].base || 'the trunk')}</span></div>${queued}</div>` : ''}
      ${aside('Failed', q.failed, '!')}${aside('Outside the queue', q.outside, '·')}
    </div>`;
}

function githubQueueSection(selectedKey) {
  const s = githubViewState;
  const open = githubViewFoldOpen('queue');
  const queues = s.queues || [];
  const count = queues.reduce((n, q) => n + q.queued.length, 0);
  const failed = queues.reduce((n, q) => n + q.failed.length, 0);
  const body = s.queues === null ? '<div class="ghv-empty">Reading the merge queue…</div>'
    : queues.length ? queues.map(q => githubQueueRepoHtml(q, selectedKey)).join('') : '<div class="ghv-empty">Nothing in the merge queue.</div>';
  return `<div class="ghv-section"><div class="ghv-section-h ghv-section-h--fold" data-fold="queue" title="Open PRs labelled automerge:opt-in or automerge:next, per repo, in the order the merge queue merges them: the head first, then automerge:next, then the first labelled">
      <span class="ghv-fold${open ? '' : ' shut'}">${PICONS.chevronDown(9)}</span>Merge queue<span class="ghv-count">${s.queues === null ? '' : count}</span>${failed ? `<span class="ghq-failed-count" title="${failed} failed">${failed} failed</span>` : ''}</div>
    ${s.queuesError ? `<div class="ghv-empty gh-error">${escapeHtml(s.queuesError)}</div>` : ''}
    ${open ? body : ''}</div>`;
}

function githubViewSection(title, hint, items, selectedKey, empty, { foldKey = null, open = true } = {}) {
  // While filtering, a section shows only what passes, and opens when something
  // does, unless you folded or unfolded it yourself since the filter changed.
  const filter = githubViewFilter();
  if (items && filterActive(filter)) {
    items = items.filter(i => prMatches(i, filter));
    // Merged or closed stays as it was: old PRs only show when you open them.
    if (!githubViewState.foldedByHand.has(foldKey) && foldKey !== 'closed') open = open || items.length > 0;
    empty = 'Nothing matches.';
  }
  const fold = foldKey ? ` ghv-section-h--fold" data-fold="${foldKey}` : '';
  return `<div class="ghv-section"><div class="ghv-section-h${fold}" title="${escapeHtml(hint)}">${foldKey ? `<span class="ghv-fold${open ? '' : ' shut'}">${PICONS.chevronDown(9)}</span>` : ''}${escapeHtml(title)}<span class="ghv-count">${items ? items.length : ''}</span></div>
    ${items === null || !open ? '' : items.length ? githubViewRows(items, selectedKey) : `<div class="ghv-empty">${escapeHtml(empty)}</div>`}</div>`;
}

/**
 * Merged or closed, at the bottom as a folded line, the way the Sessions tab
 * keeps Archived and Automatic: old PRs only show when you open it.
 */
function githubClosedSection(selectedKey) {
  const s = githubViewState;
  const open = githubViewFoldOpen('closed');
  const filter = githubViewFilter();
  const items = s.closed && filterActive(filter) ? s.closed.filter(i => prMatches(i, filter)) : s.closed;
  const empty = filterActive(filter) ? 'Nothing matches.' : 'Nothing merged or closed yet.';
  const body = items === null || !open ? '' : items.length ? githubViewRows(items, selectedKey) : `<div class="ghv-empty">${escapeHtml(empty)}</div>`;
  return `<div class="ghv-closed-sec">
    <button type="button" class="archived-toggle${open ? ' open' : ''}" data-fold="closed" title="The latest pull requests you opened, or whose review was asked of you or done by you, that are merged or closed"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg><span>Merged or closed</span><b>${items ? items.length : ''}</b></button>
    ${body}</div>`;
}

// Each section folds; open or shut is remembered per section. Merged or
// closed starts shut, the open ones open.
function githubViewFoldOpen(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(GITHUB_VIEW_FOLDS_KEY) || '{}');
    return key in saved ? !!saved[key] : key !== 'closed';
  } catch { return key !== 'closed'; }
}

function toggleGithubViewFold(key) {
  // While filtering the section may show open only because it has matches: fold what you see.
  const shown = !!githubViewContent?.querySelector(`[data-fold="${key}"] .ghv-fold:not(.shut), [data-fold="${key}"].open`);
  githubViewState.foldedByHand.add(key);
  try {
    const saved = JSON.parse(localStorage.getItem(GITHUB_VIEW_FOLDS_KEY) || '{}');
    saved[key] = !shown;
    localStorage.setItem(GITHUB_VIEW_FOLDS_KEY, JSON.stringify(saved));
  } catch {}
}

function renderGithubViewList() {
  if (!githubViewContent) return;
  const s = githubViewState;
  const selectedKey = githubTabState(GITHUB_VIEW_PROJECT.id).selection?.itemKey || null;
  const scroll = githubViewContent.scrollTop;
  const typing = document.activeElement?.id === 'ghv-search' ? document.activeElement.selectionStart : null;
  githubViewContent.innerHTML = `
    <div class="ghv-head"><span class="ghv-head-title">Pull requests</span><span class="ws-flex"></span>
      <span class="gh-muted">${s.loading ? 'Loading…' : s.fetchedAt ? `Updated ${escapeHtml(formatDate(new Date(s.fetchedAt)))}` : ''}</span>
      ${githubAutofixToggleHtml()}<button type="button" class="ws-ghost ws-ghost--sm" id="ghv-refresh" title="Fetch the lists again">${PICONS.refresh(12)}</button></div>
    ${githubViewFilterHtml()}
    ${s.error ? `<div class="ghv-empty gh-error">${escapeHtml(s.error)}</div>` : ''}
    ${githubQueueSection(selectedKey)}
    ${githubViewSection('Review requested', 'Open pull requests that ask for your review', s.review, selectedKey, 'Nothing waiting for your review.', { foldKey: 'review', open: githubViewFoldOpen('review') })}
    ${githubViewSection('My pull requests', 'Open pull requests you opened', s.mine, selectedKey, 'You have no open pull requests.', { foldKey: 'mine', open: githubViewFoldOpen('mine') })}
    ${githubSearchSection(selectedKey)}
    ${githubClosedSection(selectedKey)}`;
  githubViewContent.scrollTop = scroll;
  githubViewContent.querySelector('#ghv-refresh').onclick = () => loadGithubView();
  bindGithubAutofix(githubViewContent);
  bindGithubViewFilter(typing);
  githubViewContent.querySelectorAll('[data-fold]').forEach(h => {
    h.onclick = () => { toggleGithubViewFold(h.dataset.fold); renderGithubViewList(); };
  });
  githubViewContent.querySelectorAll('[data-stack-edit]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const stack = githubViewItems().map(i => i.stack).find(st => st && githubStackKey(st) === btn.dataset.stackEdit);
      if (stack) editGithubStackNote(stack);
    };
  });
  githubViewContent.querySelectorAll('.ghv-stack-h').forEach(h => {
    h.onclick = () => {
      const folded = githubViewState.foldedStacks;
      if (folded.has(h.dataset.stack)) folded.delete(h.dataset.stack); else folded.add(h.dataset.stack);
      renderGithubViewList();
    };
  });
  githubViewContent.querySelectorAll('.ghv-plan-h').forEach(h => {
    h.onclick = (e) => {
      if (e.target.closest('[data-plan-open]')) return;
      const folded = githubViewState.foldedPlans;
      if (folded.has(h.dataset.plan)) folded.delete(h.dataset.plan); else folded.add(h.dataset.plan);
      renderGithubViewList();
    };
  });
  githubViewContent.querySelectorAll('[data-plan-open]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const project = typeof projectForMap === 'function' ? projectForMap(btn.dataset.planOpen) : null;
      if (project) openProjectAt(project, 'plan');
      else if (btn.dataset.url) window.api.openExternal(btn.dataset.url);
    };
  });
  githubViewContent.querySelectorAll('.ghq-entry').forEach(row => {
    row.onclick = () => openGithubViewPullRequest(row.dataset.queuePr, { url: row.dataset.url, title: row.dataset.title });
  });
  githubViewContent.querySelectorAll('.ghv-stack-other').forEach(btn => {
    btn.onclick = () => openGithubViewPullRequest(btn.dataset.stackPr, { url: btn.dataset.url, title: btn.dataset.title });
  });
  githubViewContent.querySelectorAll('.ghv-row').forEach(row => {
    row.onclick = () => openGithubViewItem(row.dataset.item, null);
  });
  githubViewContent.querySelectorAll('.gh-pr[data-pr]').forEach(chip => {
    chip.onclick = (e) => { e.stopPropagation(); openGithubViewItem(chip.dataset.item, chip.dataset.pr); };
  });
  if (typeof renderSidebarRail === 'function') renderSidebarRail();
}

/** The search box and the filters above the lists, offering only what the lists hold. */
function githubViewFilterHtml() {
  const f = githubViewFilter();
  const items = githubViewItems();
  const option = (value, label, current) => `<option value="${escapeHtml(value)}"${value === current ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  const products = [...new Set(items.flatMap(prProducts))].sort((a, b) => (PRODUCT_LABELS[a] || a).localeCompare(PRODUCT_LABELS[b] || b));
  const repos = [...new Set(items.filter(i => !f.product || prProducts(i).includes(f.product)).map(i => i.repo))].sort();
  const plans = new Map();
  for (const p of githubViewState.maps || []) plans.set(p.key, p);
  for (const i of items) for (const p of prPlans(i)) plans.set(p.key, p);
  const planList = [...plans.values()].sort((a, b) => a.title.localeCompare(b.title));
  return `<div class="ghv-filter">
      <div class="ghv-search"><input type="search" id="ghv-search" class="ws-input" placeholder="Search title, #, repo, author, plan…  ${kbdLabel('mod+shift+f')}" value="${escapeHtml(f.q)}" spellcheck="false">
        ${filterActive(f) ? '<button type="button" class="ws-ghost ws-ghost--sm" id="ghv-filter-clear" title="Clear the search and filters">×</button>' : ''}</div>
      <div class="ghv-selects">
        <select id="ghv-product" class="gfv-select" title="Product">${option('', 'All products', f.product)}${products.map(p => option(p, PRODUCT_LABELS[p] || p, f.product)).join('')}</select>
        <select id="ghv-repo" class="gfv-select" title="Repository">${option('', 'All repos', f.repo)}${repos.map(r => option(r, githubRepoName(r), f.repo)).join('')}</select>
        <select id="ghv-plan" class="gfv-select" title="Plan: the pitch or wayfinder map the PR's issue belongs to">${option('', 'All plans', f.plan)}${planList.map(p => option(p.key, p.title, f.plan)).join('')}</select>
      </div>
      <div class="ghv-types">${PR_TYPES.map(t => `<button type="button" class="ghv-type-btn ghv-type--${t}${f.types.includes(t) ? ' on' : ''}" data-type="${t}" title="${escapeHtml(PR_TYPE_LABELS[t])}" aria-label="${escapeHtml(PR_TYPE_LABELS[t])}">${prTypeIcon(t, 13)}</button>`).join('')}</div>
    </div>`;
}

function bindGithubViewFilter(caret) {
  const search = githubViewContent.querySelector('#ghv-search');
  if (!search) return;
  if (caret != null) { search.focus(); search.setSelectionRange(caret, caret); }
  search.oninput = () => setGithubViewFilter({ q: search.value });
  search.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); setGithubViewFilter({ q: '' }); } };
  githubViewContent.querySelector('#ghv-product').onchange = (e) => setGithubViewFilter({ product: e.target.value });
  githubViewContent.querySelector('#ghv-repo').onchange = (e) => setGithubViewFilter({ repo: e.target.value });
  githubViewContent.querySelector('#ghv-plan').onchange = (e) => setGithubViewFilter({ plan: e.target.value });
  githubViewContent.querySelectorAll('[data-type]').forEach(b => {
    b.onclick = () => {
      const types = githubViewFilter().types;
      setGithubViewFilter({ types: types.includes(b.dataset.type) ? types.filter(t => t !== b.dataset.type) : [...types, b.dataset.type] });
    };
  });
  const clear = githubViewContent.querySelector('#ghv-filter-clear');
  if (clear) clear.onclick = () => setGithubViewFilter({ q: '', product: '', repo: '', plan: '', types: [] });
}

function openGithubViewItem(itemKey, prKey) {
  // The session beside the panel goes when another PR is picked; it stays for its own PR.
  if ((mainEl.classList.contains('ghv-split') || mainEl.classList.contains('pr-walk')) && activeSessionId && typeof sessionContexts === 'function') {
    const own = sessionContexts(activeSessionId).filter(c => c.kind === 'pr').map(c => c.key);
    if (!own.includes(String(prKey || itemKey).toLowerCase())) leaveSessionSplit();
  }
  const state = githubTabState(GITHUB_VIEW_PROJECT.id);
  state.review = null;
  renderGithubViewMain();
  selectGithubItem(GITHUB_VIEW_PROJECT, itemKey, prKey);
  renderGithubViewList();
}

/** The main area: the PR panel on its own, or a PR's file review. */
function renderGithubViewMain() {
  if (!githubViewer) return;
  const state = githubTabState(GITHUB_VIEW_PROJECT.id);
  if (!githubViewer.querySelector('#ws-body')) githubViewer.innerHTML = '<div class="ws-body" id="ws-body"></div>';
  const body = githubViewer.querySelector('#ws-body');
  if (state.review) { paintGithubReview(GITHUB_VIEW_PROJECT); return; }
  body.className = 'ws-body gh-tab-body';
  body.innerHTML = '<div class="gh-split gh-split--solo has-panel"><aside class="gh-panel" id="gh-panel"></aside></div>';
  paintGithubPanel(GITHUB_VIEW_PROJECT, { resetScroll: true });
}

/** Called when the GitHub tab is opened (app.js). */
function showGithubView() {
  hideAllViewers();
  // hideAllViewers puts the terminal area back; this tab covers it instead.
  placeholder.style.display = 'none';
  terminalArea.style.display = 'none';
  githubViewer.style.display = 'flex';
  renderGithubViewList();
  renderGithubViewMain();
  const stale = !githubViewState.fetchedAt || Date.now() - Date.parse(githubViewState.fetchedAt) > GITHUB_VIEW_REFRESH_MS;
  if (stale) loadGithubView({ quiet: !!githubViewState.fetchedAt });
  else if (githubTabState(GITHUB_VIEW_PROJECT.id).selection) loadGithubDetail(GITHUB_VIEW_PROJECT, { quiet: true });
  clearInterval(githubViewState.timer);
  githubViewState.timer = setInterval(() => {
    if (activeTab !== 'github') { clearInterval(githubViewState.timer); githubViewState.timer = null; return; }
    loadGithubView({ quiet: true });
  }, GITHUB_VIEW_REFRESH_MS);
}

function hideGithubView() {
  if (githubViewer) githubViewer.style.display = 'none';
  // showSession passes through here too; onSessionSplitShown puts the split back.
  mainEl.classList.remove('ghv-split', 'pr-walk', 'pr-walk--brief');
}
