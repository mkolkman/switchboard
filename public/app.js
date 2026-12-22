const statusBarActivity = document.getElementById('sidebar-footer-activity');
const terminalsEl = document.getElementById('terminals');
const sidebarContent = document.getElementById('sidebar-content');
const plansContent = document.getElementById('plans-content');
const placeholder = document.getElementById('placeholder');
const archiveToggle = document.getElementById('archive-toggle');
const starToggle = document.getElementById('star-toggle');
const searchInput = document.getElementById('search-input');
const terminalHeader = document.getElementById('terminal-header');
const terminalHeaderName = document.getElementById('terminal-header-name');
const terminalHeaderId = document.getElementById('terminal-header-id');
const terminalHeaderStatus = document.getElementById('terminal-header-status');
const terminalHeaderShell = document.getElementById('terminal-header-shell');
const terminalStopBtn = document.getElementById('terminal-stop-btn');
const terminalArchiveBtn = document.getElementById('terminal-archive-btn');
const runningToggle = document.getElementById('running-toggle');
const todayToggle = document.getElementById('today-toggle');
const planViewer = document.getElementById('plan-viewer');
const planPanel = new ViewerPanel(planViewer, {
  copyPath: true, copyContent: true,
  language: 'markdown', storageKey: 'markdownPreviewMode',
  onSave: (filePath, content) => window.api.savePlan(filePath, content),
});

// currentPlanContent, currentPlanFilePath, currentPlanFilename → plans-memory-view.js
const loadingStatus = document.getElementById('loading-status');
const sessionFilters = document.getElementById('session-filters');
const searchBar = document.getElementById('search-bar');
const statsContent = document.getElementById('stats-content');
const memoryContent = document.getElementById('memory-content');
const statsViewer = document.getElementById('stats-viewer');
const statsViewerBody = document.getElementById('stats-viewer-body');
const memoryViewer = document.getElementById('memory-viewer');
const memoryPanel = new ViewerPanel(memoryViewer, {
  copyPath: true, copyContent: true,
  language: 'markdown', storageKey: 'markdownPreviewMode',
  onSave: (filePath, content) => window.api.saveMemory(filePath, content),
});
const terminalArea = document.getElementById('terminal-area');
const settingsViewer = document.getElementById('settings-viewer');
const globalSettingsBtn = document.getElementById('global-settings-btn');
const addProjectBtn = document.getElementById('add-project-btn');
const projectsContent = document.getElementById('projects-content');
const resortBtn = document.getElementById('resort-btn');
const jsonlViewer = document.getElementById('jsonl-viewer');
const jsonlViewerTitle = document.getElementById('jsonl-viewer-title');
const jsonlViewerSessionId = document.getElementById('jsonl-viewer-session-id');
const jsonlViewerBody = document.getElementById('jsonl-viewer-body');
const gridViewer = document.getElementById('grid-viewer');
const gridViewerCount = document.getElementById('grid-viewer-count');
let gridViewActive = localStorage.getItem('gridViewActive') === '1';

// Map<sessionId, { terminal, element, fitAddon, session, closed }>
const openSessions = new Map();
window._openSessions = openSessions;
// sessionStorage covers renderer reloads; localStorage also restores the last
// terminal after the Electron process itself restarts.
const ACTIVE_SESSION_KEY = 'activeSessionId';
let activeSessionId = sessionStorage.getItem(ACTIVE_SESSION_KEY) || localStorage.getItem(ACTIVE_SESSION_KEY) || null;
// A session that needed you stays under Needs you while you have it open,
// even once it counts as read, so its row does not jump away the moment you
// click it. It moves when you pick another session.
let heldNeedsYouId = null;

function setActiveSession(id) {
  activeSessionId = id;
  if (typeof upNextOnActive === 'function') upNextOnActive(id);
  // Leaving the session that was held under Needs you lets it move on.
  if (heldNeedsYouId && heldNeedsYouId !== id) {
    heldNeedsYouId = null;
    if (typeof onSessionStatusChanged === 'function') onSessionStatusChanged();
  }
  if (id) {
    sessionStorage.setItem(ACTIVE_SESSION_KEY, id);
    localStorage.setItem(ACTIVE_SESSION_KEY, id);
  } else {
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  }
  // Update file panel to show this session's open files/diffs
  if (typeof switchPanel === 'function') switchPanel(id);
}
// Persist slug group expand state across reloads
function getExpandedSlugs() {
  try { return new Set(JSON.parse(sessionStorage.getItem('expandedSlugs') || '[]')); } catch { return new Set(); }
}
function saveExpandedSlugs() {
  const expanded = [];
  document.querySelectorAll('.slug-group:not(.collapsed)').forEach(g => { if (g.id) expanded.push(g.id); });
  sessionStorage.setItem('expandedSlugs', JSON.stringify(expanded));
}
let showArchived = false;
let showStarredOnly = false;
let showRunningOnly = false;
let showTodayOnly = false;
let cachedProjects = [];
let cachedAllProjects = [];
// Projects tab (projects-view.js): project → sessions, from
// getProjectTree. Same session objects as the two caches above (dedupTree).
let cachedProjectTree = { projects: [] };    // archived excluded
let cachedProjectTreeAll = { projects: [] }; // everything
let activePtyIds = new Set();
let sortedOrder = []; // [{ projectPath, itemIds: [itemId, ...] }, ...] — single source of truth for sidebar order
// Only Sessions and Projects are remembered: the others (Plans, Agent Files,
// Stats) are places you visit, not places you work from.
const REMEMBERED_TABS = ['sessions', 'projects', 'github', 'todo', 'helpscout', 'grafana'];
const LAST_TAB_KEY = 'lastTab';
function rememberedTab() {
  try {
    const saved = localStorage.getItem(LAST_TAB_KEY);
    return REMEMBERED_TABS.includes(saved) ? saved : 'sessions';
  } catch { return 'sessions'; }
}
let activeTab = 'sessions';
let cachedPlans = [];
let visibleSessionCount = 10;
let sessionMaxAgeDays = 3;
const pendingSessions = new Map(); // sessionId → { session, projectPath, folder }

// Bridge functions for settings-panel.js
window._setVisibleSessionCount = (v) => { visibleSessionCount = v; };
window._setSessionMaxAge = (v) => { sessionMaxAgeDays = v; };
// Fullscreen hides the macOS traffic lights, so the space the sidebar header reserves
// for them is dead weight: style.css reclaims it off this class.
window.api.onFullscreenChanged((isFullscreen) => {
  document.documentElement.classList.toggle('fullscreen', isFullscreen);
});

window._applyTerminalFont = applyTerminalFont; // defined in terminal-manager.js
window._refitOpenTerminals = refitOpenTerminals; // defined in terminal-manager.js
window._applyTerminalTheme = (themeName) => {
  currentThemeName = themeName;
  TERMINAL_THEME = getTerminalTheme();
  for (const [, entry] of openSessions) {
    entry.terminal.options.theme = TERMINAL_THEME;
    entry.element.style.backgroundColor = TERMINAL_THEME.background;
  }
};
let searchMatchIds = null; // null = no search active; Set<string> = matched session IDs
let searchMatchProjectPaths = null; // Set<string> of project paths matched by name

// Sidebar grouping (sidebar.js, session-groups.js). The mode is a view choice
// for this machine, so it lives in localStorage; customers are a setting.
const GROUP_MODE_KEY = 'sidebarGroupMode';
let sidebarGroupMode = (() => {
  try {
    const saved = localStorage.getItem(GROUP_MODE_KEY);
    return isGroupMode(saved) ? saved : DEFAULT_GROUP_MODE;
  } catch { return DEFAULT_GROUP_MODE; }
})();
let customerMapping = []; // [{ name, patterns }] from Settings › Customers
const repoInfoByPath = new Map(); // projectPath → { owner, name, root } | null
let chatFolderPath = null; // where New chat sessions run, outside any repo
window._setCustomerMapping = (customers) => { customerMapping = Array.isArray(customers) ? customers : []; };

// --- Activity tracking ---
//
// Activity is determined by two signals:
//   1. OSC 0 spinner (authoritative: Claude CLI prefixes the title with a
//      braille or half-circle spinner frame)
//   2. Noise-filtered terminal output (fallback: non-noise, non-TUI-repaint data)
//
// Both feed into setActivity(sessionId, active):
//   active=true  → cli-busy (spinner dot)
//   active=false → response-ready if not focused (terminal state until user clicks)
// OSC 0 idle signal is the authoritative source for marking sessions as idle.
//
const attentionSessions = new Set(); // sessions needing user action (OSC 9)
const responseReadySessions = new Set(); // CLI finished, user hasn't looked (terminal state)
const sessionBusyState = new Map(); // sessionId → boolean (currently active)

// Unread and needs-you outlive the app. A session that finished, or asked for
// something, while you were away still says so after a restart; only opening
// it (or Mark as read) clears it. Busy is not saved: nothing is running yet.
const SESSION_NOTICES_KEY = 'sessionNotices';

// When something last happened to a session that is worth moving it for: a
// new session started, a turn finished, or the CLI asked for something.
// Opening or resuming a session does not count, so the list holds still under
// a click. Not persisted: every event coincides with a transcript write, so
// after a restart the transcript's own last-message time says the same thing.
const sessionEventTimes = new Map(); // sessionId → ms since epoch

function bumpSessionEvent(sessionId) {
  if (!sessionId) return;
  sessionEventTimes.set(sessionId, Date.now());
  saveSessionNotices();
  if (typeof refreshProjectViews === 'function') refreshProjectViews({ reason: 'sessions' });
}

/**
 * The time to sort a session by: the later of its last event and the
 * transcript's last message. A working session rewrites its transcript
 * constantly, so while the CLI is busy the session keeps the time it had when
 * the turn began (frozen in setActivity); the turn ending moves it.
 */
function sessionEventTime(session) {
  const id = session.sessionId;
  const known = sessionEventTimes.get(id) || 0;
  const t = new Date(session.modified).getTime();
  const modified = Number.isFinite(t) ? t : 0;
  if (known && sessionBusyState.get(id) === true) return known;
  return Math.max(known, modified);
}

function saveSessionNotices() {
  try {
    // Ids of sessions that no longer exist cost nothing but should not pile up.
    const cap = (set) => [...set].slice(-200);
    localStorage.setItem(SESSION_NOTICES_KEY, JSON.stringify({ ready: cap(responseReadySessions), attention: cap(attentionSessions) }));
  } catch {}
}
try {
  const saved = JSON.parse(localStorage.getItem(SESSION_NOTICES_KEY) || 'null');
  for (const id of saved?.ready || []) responseReadySessions.add(id);
  for (const id of saved?.attention || []) attentionSessions.add(id);
} catch {}

// Some CLIs (notably Codex) start under a temporary ID and are re-keyed once
// their transcript appears. Activity often begins before that detection, so it
// must move with the rest of the session or the eventual idle event will have
// no matching busy state to transition from.
function rekeySessionActivity(oldId, newId) {
  if (oldId === newId) return;

  if (attentionSessions.delete(oldId)) attentionSessions.add(newId);
  if (responseReadySessions.delete(oldId)) responseReadySessions.add(newId);
  if (sessionBusyState.has(oldId)) {
    sessionBusyState.set(newId, sessionBusyState.get(oldId));
    sessionBusyState.delete(oldId);
  }
  if (activePtyIds.delete(oldId)) activePtyIds.add(newId);
  if (sessionEventTimes.has(oldId)) { sessionEventTimes.set(newId, sessionEventTimes.get(oldId)); sessionEventTimes.delete(oldId); }
  saveSessionNotices();
}

// A session row can be on screen twice: under its folder in the Sessions tab
// and in a project's pane or sessions card. State classes go to every copy.
function forEachSessionItem(sessionId, fn) {
  document.querySelectorAll(`.session-item[data-session-id="${sessionId}"], .pane-session[data-session-id="${sessionId}"]`).forEach(fn);
}

// Central activity dispatcher
function setActivity(sessionId, active) {
  const wasActive = sessionBusyState.get(sessionId) || false;
  // A new turn clears the previous unread response. Repeated busy signals
  // during that turn preserve a manual "Mark as unread" reminder.
  if (active && !wasActive && responseReadySessions.has(sessionId)) {
    responseReadySessions.delete(sessionId);
  }

  sessionBusyState.set(sessionId, active);
  // An automatic session that went idle may be done (auto-session-cleanup.js).
  if (active !== wasActive && typeof noteAutoSessionActivity === 'function') noteAutoSessionActivity(sessionId, active);
  if (active && typeof hideSessionHoverPreview === 'function') hideSessionHoverPreview(sessionId);
  // A turn is starting: pin the row where it is until the turn ends.
  if (active && !wasActive) {
    const session = sessionMap.get(sessionId);
    if (session) sessionEventTimes.set(sessionId, sessionEventTime(session));
  }

  if (wasActive && !active) {
    bumpSessionEvent(sessionId);
    if (typeof reloadWebPreview === 'function') reloadWebPreview(sessionId);
    // Activity ended → response-ready if user isn't looking at this session
    if (sessionId !== activeSessionId) {
      responseReadySessions.add(sessionId);
    }
  }

  // Activity and unread are independent: a reminder must not stop the spinner.
  forEachSessionItem(sessionId, item => {
    item.classList.toggle('cli-busy', active);
    item.classList.toggle('response-ready', responseReadySessions.has(sessionId));
  });
  // The Projects tab rolls working / finished / needs-you up onto its rows.
  if (typeof updateProjectStatusDots === 'function') updateProjectStatusDots();
  if (typeof onSessionStatusChanged === 'function') onSessionStatusChanged();
  saveSessionNotices();
}

function clearUnread(sessionId) {
  responseReadySessions.delete(sessionId);
  forEachSessionItem(sessionId, item => item.classList.remove('response-ready'));
  if (typeof updateProjectStatusDots === 'function') updateProjectStatusDots();
  if (typeof onSessionStatusChanged === 'function') onSessionStatusChanged();
  saveSessionNotices();
}

// User-initiated reminder; it does not change what the process is doing.
function markUnread(sessionId) {
  if (responseReadySessions.has(sessionId)) return;
  responseReadySessions.add(sessionId);
  forEachSessionItem(sessionId, item => item.classList.add('response-ready'));
  if (typeof updateProjectStatusDots === 'function') updateProjectStatusDots();
  if (typeof onSessionStatusChanged === 'function') onSessionStatusChanged();
  saveSessionNotices();
}

function clearNotifications(sessionId) {
  // Opening a session is not an event: the row stays where it is so the
  // list does not reshuffle under the pointer.
  if (attentionSessions.has(sessionId) || responseReadySessions.has(sessionId)) heldNeedsYouId = sessionId;
  clearUnread(sessionId);
  attentionSessions.delete(sessionId);
  forEachSessionItem(sessionId, item => item.classList.remove('needs-attention'));
  if (typeof updateProjectStatusDots === 'function') updateProjectStatusDots();
  if (typeof onSessionStatusChanged === 'function') onSessionStatusChanged();
  saveSessionNotices();
}
// Terminal themes, utils (cleanDisplayName, formatDate, escapeHtml, shellEscape)
// are defined in terminal-themes.js and utils.js (loaded before app.js).

// Terminal key bindings, write buffering, isAtBottom, safeFit, fitAndScroll → terminal-manager.js

// --- IPC listeners from main process ---

window.api.onTerminalData((sessionId, data) => {
  const entry = openSessions.get(sessionId);
  if (entry) {
    let buf = terminalWriteBuffers.get(sessionId);
    if (!buf) {
      buf = { chunks: [], syncDepth: 0, rafId: 0, timerId: 0 };
      terminalWriteBuffers.set(sessionId, buf);
    }
    buf.chunks.push(data);

    // Track sync start/end nesting
    if (data.includes(ESC_SYNC_START)) buf.syncDepth++;
    if (data.includes(ESC_SYNC_END)) buf.syncDepth = Math.max(0, buf.syncDepth - 1);

    if (buf.syncDepth > 0) {
      // Inside a synchronized update — keep buffering.
      // Set a safety timeout so we never hold data forever.
      cancelAnimationFrame(buf.rafId);
      if (!buf.timerId) {
        buf.timerId = setTimeout(() => flushTerminalBuffer(sessionId), SYNC_BUFFER_TIMEOUT);
      }
    } else {
      // Not in a sync block (or sync just ended) — flush on next frame.
      clearTimeout(buf.timerId);
      buf.timerId = 0;
      scheduleFlush(sessionId, buf);
    }
  }
});

window.api.onSessionDetected((tempId, realId) => {
  const entry = openSessions.get(tempId);
  if (!entry) return;

  entry.session.sessionId = realId;
  if (activeSessionId === tempId) setActiveSession(realId);
  rekeySessionActivity(tempId, realId);
  rekeyTerminalHistory(tempId, realId);
  if (typeof rekeyProjectSessionState === 'function') rekeyProjectSessionState(tempId, realId);

  // Re-key in openSessions
  openSessions.delete(tempId);
  openSessions.set(realId, entry);

  // Re-key file panel state for the new session ID
  if (typeof rekeyFilePanelState === 'function') rekeyFilePanelState(tempId, realId);

  // Re-key the pending entry so the sidebar row survives until the DB has real
  // data. Without this the temp id keeps being re-injected by loadProjects and
  // the session appears twice.
  const pendingEntry = pendingSessions.get(tempId);
  pendingSessions.delete(tempId);
  if (pendingEntry) {
    pendingEntry.sessionId = realId;
    pendingSessions.set(realId, pendingEntry);
  }
  sessionMap.delete(tempId);
  sessionMap.set(realId, entry.session);

  terminalHeaderId.textContent = realId;

  // Refresh sidebar to show the new session, then select it
  loadProjects().then(() => {
    const item = document.querySelector(`[data-session-id="${realId}"]`);
    if (item) {
      document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));
      item.classList.add('active');
    }
  });
  pollActiveSessions();
});

window.api.onSessionForked((oldId, newId) => {
  const entry = openSessions.get(oldId);
  if (!entry) return;

  entry.session.sessionId = newId;
  if (activeSessionId === oldId) setActiveSession(newId);
  rekeySessionActivity(oldId, newId);
  rekeyTerminalHistory(oldId, newId);
  if (typeof rekeyProjectSessionState === 'function') rekeyProjectSessionState(oldId, newId);

  openSessions.delete(oldId);
  openSessions.set(newId, entry);

  // Re-key file panel state for the new session ID
  if (typeof rekeyFilePanelState === 'function') rekeyFilePanelState(oldId, newId);

  // Re-key pending session to newId so sidebar item persists until DB has real data
  const pendingEntry = pendingSessions.get(oldId);
  pendingSessions.delete(oldId);
  if (pendingEntry) {
    pendingEntry.sessionId = newId;
    pendingSessions.set(newId, pendingEntry);
  }
  sessionMap.delete(oldId);
  sessionMap.set(newId, entry.session);

  terminalHeaderId.textContent = newId;

  loadProjects().then(() => {
    const item = document.querySelector(`[data-session-id="${newId}"]`);
    if (item) {
      document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));
      item.classList.add('active');
      const summary = item.querySelector('.session-summary');
      if (summary) terminalHeaderName.textContent = summary.textContent;
    }
  });
  pollActiveSessions();
});

window.api.onProcessExited((sessionId, exitCode, signal, userStopped) => {
  const entry = openSessions.get(sessionId);
  const session = sessionMap.get(sessionId);
  if (entry) entry.closed = true;

  const intentional = wasIntentionalExit({ exitCode, signal, userStopped });

  // A Claude session that died stays mounted behind an exit banner so the user
  // can read the error it printed (claude / devbox / shell stderr) — without
  // this, a fast-failing pre-launch command tears the terminal down before the
  // error is readable. Cleanup is deferred to openSession, which destroys the
  // closed entry when the user re-clicks the session. The sidebar row stays
  // put too, so there's somewhere to relaunch from.
  if (session?.type !== 'terminal' && !intentional) {
    if (entry) {
      try {
        const reason = signal ? `signal ${signal}` : `code ${exitCode}`;
        entry.terminal.write(`\r\n\x1b[33m── session exited (${reason}) ──\x1b[0m\r\n`);
      } catch {}
    }
    // A pending session that died never wrote a .jsonl, so loadProjects keeps
    // re-injecting it. Mark it dead so it stops sorting as a running session.
    const pending = pendingSessions.get(sessionId);
    if (pending) { pending.exited = true; pending.exitedAt = pending.exitedAt || Date.now(); }
    if (gridViewActive) {
      gridViewerCount.textContent = gridCards.size + ' session' + (gridCards.size !== 1 ? 's' : '');
    }
    pollActiveSessions();
    return;
  }

  // Everything else — a raw shell that exited and harness sessions the user
  // ended themselves — goes away, including its retained terminal history.
  // Run cleanup even if the pane was already detached from the renderer.
  destroySession(sessionId);
  if (gridViewActive) {
    gridViewerCount.textContent = gridCards.size + ' session' + (gridCards.size !== 1 ? 's' : '');
  } else if (activeSessionId === sessionId) {
    setActiveSession(null);
    terminalHeader.style.display = 'none';
    placeholder.style.display = '';
    // A session on a Help Scout ticket hands the screen back to that ticket.
    if (typeof returnFromSession === 'function') returnFromSession(sessionId);
  }

  // Drop the sidebar row for sessions with nothing to reopen: plain terminals,
  // and Claude sessions still pending (no .jsonl was ever written). A session
  // that produced real data keeps its row and reloads from the DB.
  if (session?.type === 'terminal' || pendingSessions.has(sessionId)) {
    pendingSessions.delete(sessionId);
    for (const projList of [cachedProjects, cachedAllProjects]) {
      for (const proj of projList) {
        proj.sessions = proj.sessions.filter(s => s.sessionId !== sessionId);
      }
    }
    removeSessionFromTrees(sessionId);
    sessionMap.delete(sessionId);
    refreshSidebar();
    // The pending marker can outlive the .jsonl by a beat (reconciliation only
    // runs in loadProjects), so re-sync: a session that did write real data
    // gets its row back from the DB rather than vanishing until the next watch.
    if (session?.type !== 'terminal') loadProjects();
  }

  pollActiveSessions();
});

// --- Terminal notifications (iTerm2 OSC 9 — "needs attention") ---
window.api.onTerminalNotification((sessionId, message, kind) => {
  // `kind` is classified by the session's harness in main, since the wording is
  // per-CLI: Claude says "needs your permission to use {tool}", codex says
  // "Approval requested: <command>".
  if (kind === 'attention' && sessionId !== activeSessionId) {
    attentionSessions.add(sessionId);
    bumpSessionEvent(sessionId);
    // The same session can be on screen in both tabs.
    document.querySelectorAll(`.session-item[data-session-id="${sessionId}"]`).forEach(item => item.classList.add('needs-attention'));
    if (typeof updateProjectStatusDots === 'function') updateProjectStatusDots();
    if (typeof onSessionStatusChanged === 'function') onSessionStatusChanged();
  } else if (kind === 'idle') {
    // A completion notification is authoritative even if a quick turn never
    // produced a busy frame, or its busy state arrived under a temporary ID.
    // Active sessions are already being viewed, so they only need to go idle.
    setActivity(sessionId, false);
    if (sessionId !== activeSessionId) markUnread(sessionId);
  }

  // Show in header if active
  if (sessionId === activeSessionId && terminalHeaderPtyTitle) {
    terminalHeaderPtyTitle.textContent = message;
    terminalHeaderPtyTitle.style.display = '';
  }
});

// --- CLI busy state (OSC 0 title spinner and OSC 9;4 progress detection) ---
window.api.onCliBusyState((sessionId, busy) => {
  setActivity(sessionId, busy);
});

// --- Single entry point for all sidebar renders ---
// resort=true: re-sort items by priority+time (use for user-initiated actions)
// resort=false (default): preserve existing DOM order, new items go to top
// `reason` is passed straight to the Projects tab: 'sessions' means only the
// session list moved, so the project page patches itself instead of rebuilding.
function refreshSidebar({ resort = false, reason = 'project' } = {}) {
  // When searching, always use all projects (search ignores archive filter)
  let projects = (searchMatchIds !== null)
    ? cachedAllProjects
    : (showArchived ? cachedAllProjects : cachedProjects);

  if (searchMatchIds !== null) {
    projects = projects.map(p => {
      const hasMatchingSessions = p.sessions.some(s => searchMatchIds.has(s.sessionId));
      const projectMatched = searchMatchProjectPaths && searchMatchProjectPaths.has(p.projectPath);
      if (!hasMatchingSessions && !projectMatched) return null;
      return {
        ...p,
        sessions: hasMatchingSessions ? p.sessions.filter(s => searchMatchIds.has(s.sessionId)) : [],
        _projectMatchedOnly: projectMatched && !hasMatchingSessions,
      };
    }).filter(Boolean);
  }

  renderProjects(projects, resort);
  if (typeof refreshProjectViews === 'function') refreshProjectViews({ reason });
}

// --- Archive toggle ---
archiveToggle.innerHTML = ICONS.archive(18);
archiveToggle.addEventListener('click', () => {
  showArchived = !showArchived;
  archiveToggle.classList.toggle('active', showArchived);
  refreshSidebar({ resort: true });
});

// --- Star filter toggle ---
starToggle.addEventListener('click', () => {
  showStarredOnly = !showStarredOnly;
  if (showStarredOnly) { showRunningOnly = false; runningToggle.classList.remove('active'); }
  starToggle.classList.toggle('active', showStarredOnly);
  refreshSidebar({ resort: true });
});

// --- Running filter toggle ---
runningToggle.addEventListener('click', () => {
  showRunningOnly = !showRunningOnly;
  if (showRunningOnly) { showStarredOnly = false; starToggle.classList.remove('active'); }
  runningToggle.classList.toggle('active', showRunningOnly);
  refreshSidebar({ resort: true });
});

// --- Today filter toggle ---
todayToggle.addEventListener('click', () => {
  showTodayOnly = !showTodayOnly;
  todayToggle.classList.toggle('active', showTodayOnly);
  refreshSidebar({ resort: true });
});

// --- Re-sort button ---
resortBtn.addEventListener('click', () => {
  loadProjects({ resort: true });
});

// --- Global settings gear button ---
globalSettingsBtn.innerHTML = ICONS.gear(18);
globalSettingsBtn.addEventListener('click', () => {
  openSettingsViewer('global');
});

// --- "More" button: the tabs not in the bar and Global settings share one
// menu so the tab strip stays short. The tab buttons stay in the DOM, hidden,
// so everything that clicks them (shortcuts, the quota gauge) keeps working.
const sidebarMoreBtn = document.getElementById('sidebar-more-btn');
const moreIdleIcon = sidebarMoreBtn.innerHTML;
const tabButton = (name) => document.querySelector(`.sidebar-tab[data-tab="${name}"]`);
const menuIcon = (svg) => svg.replace(/width="18" height="18"/, 'width="14" height="14"');

// Which tabs the bar shows, in what order (the global setting sidebarTabs,
// edited in Global settings); the others are in the ••• menu in that order.
const SIDEBAR_TABS_KEY = 'sidebarTabs';
const SIDEBAR_TAB_IDS = ['todo', 'sessions', 'projects', 'github', 'grafana', 'helpscout', 'plans', 'memory', 'stats'];
let sidebarTabLayout = { order: [...SIDEBAR_TAB_IDS], shown: ['sessions'] };

/** Every known tab once, in the saved order, new ones at the end; Sessions only by default. */
function normalizeSidebarTabs(saved) {
  const order = (Array.isArray(saved?.order) ? saved.order : []).filter(id => SIDEBAR_TAB_IDS.includes(id));
  const shown = Array.isArray(saved?.shown) ? saved.shown.filter(id => SIDEBAR_TAB_IDS.includes(id)) : ['sessions'];
  for (const id of SIDEBAR_TAB_IDS) if (!order.includes(id)) order.push(id);
  return { order: [...new Set(order)], shown };
}

const sidebarTabOrder = () => sidebarTabLayout.order;
const moreMenuTabs = () => sidebarTabLayout.order.filter(id => !sidebarTabLayout.shown.includes(id));

/** Put the tab buttons in order before the ••• button, hiding the ones that live in its menu. */
function applySidebarTabs() {
  for (const id of sidebarTabLayout.order) {
    const btn = tabButton(id);
    if (!btn) continue;
    sidebarMoreBtn.parentElement.insertBefore(btn, sidebarMoreBtn);
    btn.style.display = sidebarTabLayout.shown.includes(id) ? '' : 'none';
  }
  updateMoreButton();
  if (typeof renderSidebarRail === 'function') renderSidebarRail();
  if (typeof paintTabHints === 'function') paintTabHints();
}

async function setSidebarTabs(layout) {
  sidebarTabLayout = normalizeSidebarTabs(layout);
  applySidebarTabs();
  await window.api.setSetting(SIDEBAR_TABS_KEY, sidebarTabLayout);
}

/** Show the active hidden tab's icon on the more button, or the dots when none is active. */
function updateMoreButton() {
  const tab = moreMenuTabs().includes(activeTab) ? tabButton(activeTab) : null;
  sidebarMoreBtn.innerHTML = tab ? tab.innerHTML : moreIdleIcon;
  sidebarMoreBtn.title = tab ? tab.title : 'More';
  sidebarMoreBtn.classList.toggle('active', !!tab);
  // Its icon was just redrawn: put the Grafana, Sessions and Help Scout badges back.
  if (typeof paintGrafanaBadge === 'function') paintGrafanaBadge();
  // Not while this file loads: the session state further down does not exist yet.
  if (sessionsTabBadgeReady && typeof paintSessionsTabBadge === 'function') paintSessionsTabBadge();
  if (typeof paintHelpscoutBadge === 'function' && typeof helpscoutViewState !== 'undefined') paintHelpscoutBadge();
}

sidebarMoreBtn.addEventListener('click', (e) => {
  const slackUrl = 'https://join.slack.com/t/doctly-ai/shared_invite/zt-4948uf70i-_WeI229ehttWfvjWvGxl3Q';
  const slackIcon = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><g fill="#36c5f0"><rect x="1" y="8" width="10" height="4" rx="2"/><path d="M9 7a2 2 0 1 1 2-2v2Z"/></g><g fill="#2eb67d"><rect x="12" y="1" width="4" height="10" rx="2"/><path d="M17 9a2 2 0 1 1 2 2h-2Z"/></g><g fill="#ecb22e"><rect x="13" y="12" width="10" height="4" rx="2"/><path d="M15 17a2 2 0 1 1-2 2v-2Z"/></g><g fill="#e01e5a"><rect x="8" y="13" width="4" height="10" rx="2"/><path d="M7 15a2 2 0 1 1-2-2h2Z"/></g></svg>';
  const tabItem = (name) => {
    const tab = tabButton(name);
    return { label: tab.title, icon: menuIcon(tab.innerHTML), muted: activeTab === name, onClick: () => tab.click() };
  };
  showContextMenu([
    ...moreMenuTabs().map(tabItem),
    { sep: true },
    { label: 'Global settings', icon: ICONS.gear(14), onClick: () => globalSettingsBtn.click() },
    { label: 'Join Slack', icon: slackIcon, onClick: () => window.api.openExternal(slackUrl) },
  ], { anchor: e.currentTarget });
});

applySidebarTabs();
window.api.getSetting(SIDEBAR_TABS_KEY).then(saved => {
  sidebarTabLayout = normalizeSidebarTabs(saved);
  applySidebarTabs();
}).catch(() => {});

// --- Add folder / new project buttons ---
addProjectBtn.addEventListener('click', () => {
  showAddProjectDialog();
});

// --- Search (debounced, per-tab FTS) ---
let searchDebounceTimer = null;
const searchClear = document.getElementById('search-clear');
const searchTitlesToggle = document.getElementById('search-titles-toggle');
let searchTitlesOnly = false;

// Load persisted preference
(async () => {
  const saved = await window.api.getSetting('searchTitlesOnly');
  if (saved) {
    searchTitlesOnly = true;
    searchTitlesToggle.classList.add('active');
  }
})();

searchTitlesToggle.addEventListener('click', async () => {
  searchTitlesOnly = !searchTitlesOnly;
  searchTitlesToggle.classList.toggle('active', searchTitlesOnly);
  await window.api.setSetting('searchTitlesOnly', searchTitlesOnly);
  // Re-run current search if there's a query
  const query = searchInput.value.trim();
  if (query) {
    searchInput.dispatchEvent(new Event('input'));
  }
});

function clearSearch() {
  searchInput.value = '';
  searchBar.classList.remove('has-query');
  if (searchDebounceTimer) { clearTimeout(searchDebounceTimer); searchDebounceTimer = null; }
  if (activeTab === 'sessions' || activeTab === 'projects') {
    searchMatchIds = null;
    searchMatchProjectPaths = null;
    refreshSidebar({ resort: true });
  } else if (activeTab === 'plans') {
    renderPlans(cachedPlans);
  } else if (activeTab === 'memory') {
    renderMemories();
  }
}

searchClear.addEventListener('click', () => {
  clearSearch();
  searchInput.focus();
});

searchInput.addEventListener('input', () => {
  // Toggle clear button visibility
  searchBar.classList.toggle('has-query', searchInput.value.length > 0);

  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(async () => {
    searchDebounceTimer = null;
    const query = searchInput.value.trim();

    if (!query) {
      clearSearch();
      return;
    }

    try {
      if (activeTab === 'sessions' || activeTab === 'projects') {
        const results = await window.api.search('session', query, searchTitlesOnly);
        searchMatchIds = new Set(results.map(r => r.id));
        // When title-only, also match project names
        searchMatchProjectPaths = null;
        if (searchTitlesOnly) {
          const lowerQ = query.toLowerCase();
          for (const p of cachedAllProjects) {
            const shortName = shortProjectPath(p.projectPath);
            if (shortName.toLowerCase().includes(lowerQ)) {
              if (!searchMatchProjectPaths) searchMatchProjectPaths = new Set();
              searchMatchProjectPaths.add(p.projectPath);
            }
          }
        }
        refreshSidebar({ resort: true });
      } else if (activeTab === 'plans') {
        const results = await window.api.search('plan', query, searchTitlesOnly);
        const matchIds = new Set(results.map(r => r.id));
        renderPlans(cachedPlans.filter(p => matchIds.has(p.filename)));
      } else if (activeTab === 'memory') {
        const results = await window.api.search('memory', query, searchTitlesOnly);
        const matchIds = new Set(results.map(r => r.id));
        renderMemories(matchIds);
      }
    } catch {
      if (activeTab === 'sessions' || activeTab === 'projects') {
        searchMatchIds = null;
        searchMatchProjectPaths = null;
        refreshSidebar({ resort: true });
      }
    }
  }, 200);
});

// --- Stop session helper ---
/**
 * A row for a session that never produced a transcript, and is not running.
 *
 * These exist so a session that died on launch can be relaunched or read, but
 * nothing on disk backs them — so nothing else can ever clear them, and without
 * a way out they sit in the sidebar for good.
 */
function isDismissibleSession(sessionId) {
  return pendingSessions.has(sessionId) && !activePtyIds.has(sessionId);
}

/** Drop such a row. Purely renderer state, so it cannot come back. */
function dismissSession(sessionId) {
  const session = sessionMap.get(sessionId);
  pendingSessions.delete(sessionId);
  sessionMap.delete(sessionId);
  for (const projList of [cachedProjects, cachedAllProjects]) {
    for (const proj of projList) {
      proj.sessions = proj.sessions.filter(s => s.sessionId !== sessionId);
    }
  }
  if (typeof removeSessionFromTrees === 'function') removeSessionFromTrees(sessionId);
  if (openSessions.has(sessionId)) destroySession(sessionId);
  else {
    forgetTerminalHistory(sessionId);
    if (session?.type === 'terminal') forgetPersistedTerminalSession(sessionId);
  }
  if (activeSessionId === sessionId) {
    setActiveSession(null);
    terminalHeader.style.display = 'none';
    placeholder.style.display = '';
  }
  attentionSessions.delete(sessionId);
  responseReadySessions.delete(sessionId);
  refreshSidebar();
}

/**
 * An archived session leaves the screen: its terminal is torn down rather than
 * staying behind with an exit banner for a session that is no longer listed.
 */
function closeArchivedSession(sessionId) {
  // A pending row has no transcript to archive, and loadProjects would put it
  // back unarchived: archiving it means forgetting it.
  if (pendingSessions.has(sessionId)) { dismissSession(sessionId); return; }
  if (openSessions.has(sessionId)) destroySession(sessionId);
  else forgetTerminalHistory(sessionId);
  if (activeSessionId === sessionId && !gridViewActive) {
    setActiveSession(null);
    terminalHeader.style.display = 'none';
    placeholder.style.display = '';
    if (typeof returnFromSession === 'function') returnFromSession(sessionId);
  }
}

/** Stop a session at once: its process ends, the conversation is kept. */
async function stopSessionNow(sessionId) {
  await window.api.stopSession(sessionId);
  activePtyIds.delete(sessionId);
  if (!gridViewActive && activeSessionId === sessionId) {
    setActiveSession(null);
    terminalHeader.style.display = 'none';
    placeholder.style.display = '';
    // A session on a Help Scout ticket hands the screen back to that ticket.
    if (typeof returnFromSession === 'function') returnFromSession(sessionId);
  }
  refreshSidebar();
}

// --- Terminal header controls ---
terminalStopBtn.addEventListener('click', () => {
  if (activeTaskView) return;
  if (activeSessionId) stopSessionNow(activeSessionId);
});

// Archive (or unarchive) the open session from its header, like the sidebar
// row's button: a running session is stopped first.
terminalArchiveBtn.innerHTML = ICONS.archive(15);
terminalArchiveBtn.addEventListener('click', async () => {
  if (activeTaskView || !activeSessionId) return;
  const session = sessionMap.get(activeSessionId) || pendingSessions.get(activeSessionId)?.session;
  if (!session) return;
  // Archiving waits behind an Undo toast (session-end.js); unarchiving is direct.
  if (!session.archived && typeof endSession === 'function') { endSession(session.sessionId); return; }
  await toggleArchiveSession(session);
  updateTerminalArchiveButton();
});

function updateTerminalArchiveButton() {
  const session = activeSessionId && (sessionMap.get(activeSessionId) || pendingSessions.get(activeSessionId)?.session);
  terminalArchiveBtn.style.display = session && !activeTaskView ? '' : 'none';
  if (!session) return;
  const label = session.archived ? 'Unarchive session' : 'Archive session (stops it if running)';
  terminalArchiveBtn.title = kbdTitle(label, 'mod+e');
  terminalArchiveBtn.dataset.kbd = kbdLabel('mod+e');
  terminalArchiveBtn.setAttribute('aria-label', session.archived ? 'Unarchive session' : 'Archive session');
  terminalArchiveBtn.classList.toggle('archived', !!session.archived);
}


// --- Poll for active PTY sessions ---
// Adaptive cadence: poll fast (3s) only while PTYs are running; when idle, back
// off to 30s. Every renderer path that starts a session (launchNewSession,
// openSession, launchTerminalSession, onSessionDetected/Forked) calls
// pollActiveSessions() explicitly, which re-arms the fast cadence immediately.
// The 30s idle floor still catches sessions started outside the renderer
// (scheduler-spawned PTYs, other windows) within at most 30s.
const POLL_FAST_MS = 3000;
const POLL_IDLE_MS = 30000;
let pollTimer = null;

function scheduleActiveSessionsPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  const delay = activePtyIds.size > 0 ? POLL_FAST_MS : POLL_IDLE_MS;
  pollTimer = setTimeout(pollActiveSessions, delay);
}

async function pollActiveSessions() {
  try {
    const ids = await window.api.getActiveSessions();
    // A new session that just came alive is news. A resumed one keeps its
    // place until the agent does something.
    for (const id of ids) {
      if (activePtyIds.has(id)) continue;
      const pending = pendingSessions.get(id);
      if (pending && !pending.restored) sessionEventTimes.set(id, Date.now());
    }
    activePtyIds = new Set(ids);
    updateRunningIndicators();
    updateTerminalHeader();
  } catch {}
  scheduleActiveSessionsPoll();
}

function updateRunningIndicators() {
  document.querySelectorAll('.session-item').forEach(item => {
    const id = item.dataset.sessionId;
    const running = activePtyIds.has(id);
    item.classList.toggle('has-running-pty', running);
    if (!running) {
      // Unread and needs-you stay until the user looks; only busy needs a PTY.
      item.classList.remove('cli-busy');
      item.classList.toggle('needs-attention', attentionSessions.has(id));
      item.classList.toggle('response-ready', responseReadySessions.has(id));
      sessionBusyState.delete(id);
    }
    const dot = item.querySelector('.session-status-dot');
    if (dot) dot.classList.toggle('running', running);
  });
  // Update slug group running dots
  document.querySelectorAll('.slug-group').forEach(group => {
    const hasRunning = group.querySelector('.session-item.has-running-pty') !== null;
    const dot = group.querySelector('.slug-group-dot');
    if (dot) dot.classList.toggle('running', hasRunning);
  });
  if (typeof updateProjectStatusDots === 'function') updateProjectStatusDots();
  if (typeof onSessionStatusChanged === 'function') onSessionStatusChanged();
  // Update grid card dots and status text
  for (const [sid, card] of gridCards) {
    const running = activePtyIds.has(sid);
    const busy = sessionBusyState.get(sid) || false;
    const dot = card.querySelector('.grid-card-dot');
    if (dot) dot.className = 'grid-card-dot ' + (busy ? 'busy' : (running ? 'running' : 'stopped'));
    const footer = card.querySelector('.grid-card-footer');
    if (footer) footer.children[0].textContent = running ? 'Running' : 'Stopped';
    const stopBtn = card.querySelector('.grid-card-stop-btn');
    if (stopBtn) stopBtn.style.display = running ? '' : 'none';
  }
}

function updateTerminalHeader() {
  if (!activeSessionId) return;
  const running = activePtyIds.has(activeSessionId);
  terminalHeaderStatus.className = running ? 'running' : 'stopped';
  terminalHeaderStatus.textContent = running ? 'Running' : 'Stopped';
  terminalStopBtn.style.display = running ? '' : 'none';
  updateTerminalArchiveButton();
  updatePtyTitle();
}

const terminalHeaderPtyTitle = document.getElementById('terminal-header-pty-title');

function updatePtyTitle() {
  if (!activeSessionId || !terminalHeaderPtyTitle) return;
  const entry = openSessions.get(activeSessionId);
  const title = entry?.ptyTitle || '';
  terminalHeaderPtyTitle.textContent = title;
  terminalHeaderPtyTitle.style.display = title ? '' : 'none';
}

scheduleActiveSessionsPoll();

// Refresh sidebar timeago labels every 30s so "just now" ticks forward
setInterval(() => {
  for (const [sessionId, session] of sessionMap) {
    if (!session.modified) continue;
    const item = document.getElementById('si-' + sessionId);
    if (!item) continue;
    const timeEl = item.querySelector('.session-time');
    if (!timeEl) continue;
    const msgSuffix = session.messageCount ? ' \u00b7 ' + session.messageCount + ' msgs' : '';
    timeEl.textContent = formatDate(new Date(session.modified)) + msgSuffix;
  }
}, 30000);

// Shared session map so all caches reference the same objects
const sessionMap = new Map();
sessionsTabBadgeReady = true;

function dedup(projects) {
  for (const p of projects) {
    for (let i = 0; i < p.sessions.length; i++) {
      const s = p.sessions[i];
      if (sessionMap.has(s.sessionId)) {
        Object.assign(sessionMap.get(s.sessionId), s);
        p.sessions[i] = sessionMap.get(s.sessionId);
      } else {
        sessionMap.set(s.sessionId, s);
      }
    }
  }
}

/**
 * Raw terminals have no transcript/database row. Recreate their renderer rows
 * from localStorage before the sidebar/project panes render after a restart.
 */
function injectPersistedTerminalRows() {
  for (const saved of persistedTerminalSessions()) {
    if (pendingSessions.has(saved.sessionId)) continue;
    const session = sessionMap.get(saved.sessionId) || saved;
    Object.assign(session, saved);
    sessionMap.set(session.sessionId, session);
    const folder = encodeProjectPath(session.projectPath);
    pendingSessions.set(session.sessionId, {
      session,
      projectPath: session.projectPath,
      folder,
      restored: true,
    });
    for (const projList of [cachedProjects, cachedAllProjects]) {
      let proj = projList.find(p => p.projectPath === session.projectPath);
      if (!proj) {
        proj = { folder, projectPath: session.projectPath, sessions: [] };
        projList.unshift(proj);
      }
      if (!proj.sessions.some(item => item.sessionId === session.sessionId)) proj.sessions.unshift(session);
    }
    injectPendingIntoTree(session);
  }
}

/** Reopen every saved raw terminal as a fresh shell, initially hidden. */
async function restorePersistedTerminalProcesses() {
  const jobs = [];
  for (const saved of persistedTerminalSessions()) {
    if (openSessions.has(saved.sessionId)) continue;
    const session = sessionMap.get(saved.sessionId) || saved;
    jobs.push(openRawTerminalSession(session, { show: false }));
  }
  if (jobs.length) {
    await Promise.all(jobs);
    await pollActiveSessions();
  }
}

async function loadProjects({ resort = false, reason = 'project' } = {}) {
  const wasEmpty = cachedProjects.length === 0;
  if (wasEmpty) {
    loadingStatus.textContent = 'Loading\u2026';
    loadingStatus.className = 'active';
    loadingStatus.style.display = '';
  }
  const [defaultProjects, allProjects, tree, treeAll] = await Promise.all([
    window.api.getProjects(false),
    window.api.getProjects(true),
    window.api.getProjectTree(false).catch(() => ({ projects: [] })),
    window.api.getProjectTree(true).catch(() => ({ projects: [] })),
    // Scheduled tasks ride along: the folder clocks and session chips read them.
    typeof loadSchedules === 'function' ? loadSchedules() : null,
  ]);
  cachedProjects = defaultProjects;
  cachedAllProjects = allProjects;
  cachedProjectTree = tree || { projects: [] };
  cachedProjectTreeAll = treeAll || { projects: [] };
  loadingStatus.style.display = 'none';
  loadingStatus.className = '';
  dedup(cachedProjects);
  dedup(cachedAllProjects);
  dedupTree(cachedProjectTree);
  dedupTree(cachedProjectTreeAll);

  // Reconcile pending sessions: remove ones that now have real data, and the
  // ones no real data is ever coming for (isPendingAbandoned).
  let hasReinjected = false;
  for (const [sid, pending] of [...pendingSessions]) {
    const realExists = allProjects.some(p => p.sessions.some(s => s.sessionId === sid));
    if (realExists) {
      pendingSessions.delete(sid);
    } else if (isPendingAbandoned(pending, { running: activePtyIds.has(sid), onScreen: activeSessionId === sid })) {
      dismissSession(sid);
    } else {
      hasReinjected = true;
      // Still pending — re-inject into cached data
      for (const projList of [cachedProjects, cachedAllProjects]) {
        let proj = projList.find(p => p.projectPath === pending.projectPath);
        if (!proj) {
          // Project not in list (no other sessions) — create a synthetic entry
          proj = { folder: pending.folder, projectPath: pending.projectPath, sessions: [] };
          projList.unshift(proj);
        }
        if (!proj.sessions.some(s => s.sessionId === sid)) {
          proj.sessions.unshift(pending.session);
        }
      }
      injectPendingIntoTree(pending.session);
    }
  }

  // Track active plain terminals in pendingSessions/sessionMap (data now comes from backend)
  try {
    const activeTerminals = await window.api.getActiveTerminals();
    for (const { sessionId, projectPath, projectId } of activeTerminals) {
      if (pendingSessions.has(sessionId)) continue; // already tracked
      const folder = encodeProjectPath(projectPath);
      // Find the session object already injected by the backend
      let session;
      for (const proj of cachedAllProjects) {
        session = proj.sessions.find(s => s.sessionId === sessionId);
        if (session) break;
      }
      if (!session) continue;
      // An attached folder can sit outside the project's root, so cwd alone is
      // not enough to restore where this ephemeral terminal belongs.
      if (projectId) session.projectId = projectId;
      // Also adopts terminals that were already running when this persistence
      // feature was introduced; the next restart should retain them too.
      persistTerminalSession(session);
      pendingSessions.set(sessionId, { session, projectPath, folder });
      sessionMap.set(sessionId, session);
    }
  } catch {}

  // A full app exit kills raw PTYs, so the main-process active list is empty on
  // the next launch. Their durable descriptors still put them back in the same
  // project and starting folder.
  injectPersistedTerminalRows();

  // Project roots and attached folders get their tasks too, even with no
  // sessions of their own, so a project's task menu is complete.
  await hydrateProjectTasks([cachedProjects, cachedAllProjects], treeTaskPaths(cachedProjectTreeAll));
  await loadRepoInfo(cachedAllProjects.map(p => p.projectPath));
  await pollActiveSessions();
  refreshSidebar({ resort, reason });
}

// Which repo each folder is in, for the repo subtitle and the repository and
// customer groupings. Read once per folder; a folder's remote rarely changes.
async function loadRepoInfo(paths) {
  const missing = [...new Set(paths)].filter(p => p && !repoInfoByPath.has(p));
  if (!missing.length) return;
  try {
    const info = await window.api.getRepoInfo(missing);
    if (!info || info.error) return;
    for (const p of missing) repoInfoByPath.set(p, info[p] || null);
  } catch {}
}

// A session for chatting or asking something outside any repository. It runs
// in its own folder under the projects root, so it gets a "Chats" group and
// never touches a codebase.
async function launchChatSession() {
  const folder = await window.api.getChatFolder();
  if (!folder || folder.error) {
    alert(`Could not create the chat folder: ${folder?.error || 'unknown error'}`);
    return;
  }
  chatFolderPath = folder;
  const project = { folder: encodeProjectPath(folder), projectPath: folder, sessions: [] };
  const options = await resolveDefaultSessionOptions(project);
  // A worktree needs a git repository, which the chat folder is not.
  delete options.worktree;
  delete options.worktreeName;
  await launchWithDefaultCli(project, options);
}

// Claude unless it is switched off, then the first CLI that is on.
async function launchWithDefaultCli(project, options) {
  const harnesses = await window.api.getHarnesses().catch(() => []);
  const enabled = (harnesses || []).filter(h => h.enabled);
  if (!enabled.some(h => h.id === 'claude') && enabled.length) options.runtime = enabled[0].id;
  launchNewSession(project, options);
}

// One entry per repository the sidebar knows, most recently active first. A
// repo with worktrees starts in its main checkout, the shortest of its folders.
function repoLaunchTargets() {
  const byRepo = new Map();
  for (const project of cachedAllProjects) {
    const info = repoInfoByPath.get(project.projectPath);
    if (!info || isChatFolder(project.projectPath)) continue;
    const key = `${info.owner}/${info.name}`.toLowerCase();
    if (!byRepo.has(key)) byRepo.set(key, { info, folders: [], lastActivity: 0 });
    const entry = byRepo.get(key);
    entry.folders.push(project);
    entry.lastActivity = Math.max(entry.lastActivity, lastActivityOf(project.sessions));
  }
  return [...byRepo.values()]
    .map(e => ({ ...e, project: [...e.folders].sort((a, b) => a.projectPath.length - b.projectPath.length)[0] }))
    .sort((a, b) => b.lastActivity - a.lastActivity || a.info.name.localeCompare(b.info.name));
}

function setSidebarGroupMode(mode) {
  if (!isGroupMode(mode) || mode === sidebarGroupMode) return;
  sidebarGroupMode = mode;
  try { localStorage.setItem(GROUP_MODE_KEY, mode); } catch {}
  updateGroupModeButton();
  // Group keys differ per mode, so the old order means nothing here.
  sortedOrder = [];
  refreshSidebar({ resort: true, reason: 'sessions' });
}

function updateGroupModeButton() {
  const btn = document.getElementById('group-mode-btn');
  if (!btn) return;
  const label = SIDEBAR_GROUP_MODES.find(m => m.id === sidebarGroupMode)?.label || 'Folder';
  btn.title = `Group sessions by: ${label}. Click to change`;
  btn.setAttribute('aria-label', btn.title);
  btn.classList.toggle('active', sidebarGroupMode !== DEFAULT_GROUP_MODE);
}

// Sidebar rendering (slugId, folderId, buildSlugGroup, renderProjects,
// rebindSidebarEvents, buildSessionItem, startRename) → sidebar.js


async function launchNewSession(project, sessionOptions, { focus = true } = {}) {
  // A temporary id. Claude is told to use it (--session-id); codex cannot be,
  // so main watches for its transcript and sends session-detected with the real
  // one, which re-keys everything below.
  const sessionId = crypto.randomUUID();
  const projectPath = project.projectPath;
  const runtime = sessionOptions?.runtime || 'claude';
  const session = {
    sessionId,
    summary: 'New session',
    firstPrompt: '',
    projectPath,
    runtime,
    name: null,
    starred: 0,
    archived: 0,
    messageCount: 0,
    modified: new Date().toISOString(),
    created: new Date().toISOString(),
  };

  // Launched from a project: main files the session there when it spawns,
  // and the Projects tab shows it right away.
  const options = { ...(sessionOptions || {}) };
  if (project.projectId) {
    options.projectId = project.projectId;
    session.projectId = project.projectId;
  }
  // Started by a scheduled task: the row shows the chip from the first
  // moment, not only once the DB has the link (main records it on spawn).
  if (options.scheduleId) {
    session.scheduleId = options.scheduleId;
    session.scheduledAt = new Date().toISOString();
  }
  // Started without the user (the PR auto-fix monitor): under "Automatic" from the start.
  if (options.autoStart) session.autoStart = options.autoStart;

  // Track as pending (no .jsonl yet)
  const folder = encodeProjectPath(projectPath);
  pendingSessions.set(sessionId, { session, projectPath, folder });

  // Inject into cached project data so it appears in sidebar immediately
  sessionMap.set(sessionId, session);
  for (const projList of [cachedProjects, cachedAllProjects]) {
    let proj = projList.find(p => p.projectPath === projectPath);
    if (!proj) {
      proj = { folder, projectPath, sessions: [] };
      projList.unshift(proj);
    }
    proj.sessions.unshift(session);
  }
  injectPendingIntoTree(session);
  refreshSidebar();

  const entry = createTerminalEntry(session);

  // Open terminal in main process with session options
  const result = await window.api.openTerminal(sessionId, projectPath, true, Object.keys(options).length ? options : null);
  if (!result.ok) {
    entry.terminal.write(`\r\nError: ${result.error}\r\n`);
    entry.closed = true;
    return sessionId;
  }
  if (typeof setSessionMcpActive === 'function') setSessionMcpActive(sessionId, !!result.mcpActive);

  // A scheduled launch runs in the background: it shows up in the lists like
  // any session, but does not take over whatever the user is looking at.
  if (focus) showSession(sessionId);
  pollActiveSessions();
  // The caller can keep track of it, e.g. a PR panel that shows its terminal.
  return sessionId;
}

// Legacy alias
function openNewSession(project) {
  return launchNewSession(project);
}

async function showTerminalHeader(session) {
  const displayName = cleanDisplayName(session.name || session.aiTitle || session.summary);
  terminalHeaderName.textContent = displayName;
  terminalHeaderId.textContent = session.sessionId;
  terminalHeader.style.display = '';
  updateTerminalHeader();
  if (typeof renderSessionContextHeader === 'function') renderSessionContextHeader();

  // Show active shell profile
  try {
    const effective = await window.api.getEffectiveSettings(session.projectPath);
    const profileId = effective.shellProfile || 'auto';
    if (profileId === 'auto') {
      terminalHeaderShell.style.display = 'none';
    } else {
      const profiles = await window.api.getShellProfiles();
      const profile = profiles.find(p => p.id === profileId);
      terminalHeaderShell.textContent = profile ? profile.name : profileId;
      terminalHeaderShell.style.display = '';
    }
  } catch {
    terminalHeaderShell.style.display = 'none';
  }
}

// Terminal lifecycle (createTerminalEntry, destroySession, showSession, setupDragAndDrop) → terminal-manager.js

async function unarchiveSessionBeforeOpen(session) {
  if (!session.archived) return true;

  const displayName = cleanDisplayName(session.name || session.aiTitle || session.summary) || 'This session';
  if (!confirm(`“${displayName}” is archived.\n\nUnarchive it and open it?`)) return false;

  const result = await window.api.archiveSession(session.sessionId, 0);
  if (result?.error) {
    alert(result.error);
    return false;
  }
  session.archived = 0;
  await loadProjects();
  return true;
}

// `focus: false` resumes without showing it: a PR panel shows the terminal itself.
async function openSession(session, customOptions, { focus = true } = {}) {
  if (!await unarchiveSessionBeforeOpen(session)) return;

  const { sessionId, projectPath } = session;

  // If already open, handle closed-session cleanup or just show it
  if (openSessions.has(sessionId)) {
    const entry = openSessions.get(sessionId);
    if (entry.closed) {
      destroySession(sessionId, {
        forgetPersisted: session.type !== 'terminal',
        preserveHistory: true,
      });
      if (session.type === 'terminal') {
        await openRawTerminalSession(session);
        pollActiveSessions();
        return;
      }
    } else {
      if (focus) showSession(sessionId);
      return;
    }
  }

  if (session.type === 'terminal') {
    await openRawTerminalSession(session);
    pollActiveSessions();
    return;
  }

  // Create new terminal entry (hidden until showSession)
  const entry = createTerminalEntry(session);

  // Open terminal in main process
  const resumeOptions = { ...(customOptions || await resolveDefaultSessionOptions({ projectPath })) };
  // Which CLI to resume with. Main re-reads this from the cached row and only
  // trusts the hint for sessions it has never indexed.
  if (session.runtime) resumeOptions.runtime = session.runtime;
  const result = await window.api.openTerminal(sessionId, projectPath, false, resumeOptions);
  if (!result.ok) {
    entry.terminal.write(`\r\nError: ${result.error}\r\n`);
    entry.closed = true;
    return;
  }
  if (typeof setSessionMcpActive === 'function') setSessionMcpActive(sessionId, !!result.mcpActive);

  // Relaunching a session that had died clears the dead marker on its pending entry
  const pending = pendingSessions.get(sessionId);
  if (pending) pending.exited = false;

  if (focus) showSession(sessionId);
  pollActiveSessions();
}

// Handle window resize
window.addEventListener('resize', () => {
  if (gridViewActive) {
    for (const entry of openSessions.values()) {
      fitAndScroll(entry);
    }
    return;
  }
  if (activeSessionId && openSessions.has(activeSessionId)) {
    const entry = openSessions.get(activeSessionId);
    safeFit(entry);
  }
});

// --- Tab switching ---
document.querySelectorAll('.sidebar-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    const tabName = tab.dataset.tab;
    // The more button shares the tab styling but opens a menu instead.
    if (!tabName || tabName === activeTab) return;
    // Leaving the Projects tab takes its page, strip and pane with it.
    if (activeTab === 'sessions') setGridAsideForTab();
    if (activeTab === 'projects' && typeof leaveProjectViews === 'function') leaveProjectViews();
    if (activeTab === 'github' && typeof hideGithubView === 'function') hideGithubView();
    if (activeTab === 'todo' && typeof hideTodoView === 'function') hideTodoView();
    if (activeTab === 'helpscout' && typeof hideHelpscoutView === 'function') hideHelpscoutView();
    if (activeTab === 'grafana' && typeof hideGrafanaView === 'function') hideGrafanaView();
    activeTab = tabName;
    if (REMEMBERED_TABS.includes(tabName)) { try { localStorage.setItem(LAST_TAB_KEY, tabName); } catch {} }
    document.querySelectorAll('.sidebar-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
    updateMoreButton();

    // Clear search on tab switch
    searchInput.value = '';
    searchBar.classList.remove('has-query');
    searchMatchIds = null;
    searchMatchProjectPaths = null;

    // Hide all sidebar content areas
    sidebarContent.style.display = 'none';
    projectsContent.style.display = 'none';
    plansContent.style.display = 'none';
    statsContent.style.display = 'none';
    memoryContent.style.display = 'none';
    document.getElementById('github-content').style.display = 'none';
    document.getElementById('todo-content').style.display = 'none';
    document.getElementById('helpscout-content').style.display = 'none';
    document.getElementById('grafana-content').style.display = 'none';
    sessionFilters.style.display = 'none';
    searchBar.style.display = 'none';

    // Sessions and Projects share the main area: the grid, the active
    // terminal, or the placeholder.
    function restoreTerminalArea() {
      hideAllViewers();
      if (tabName === 'sessions' && !gridViewActive && !activeTaskView && gridViewWanted()) {
        showGridView();
      } else if (gridViewActive) {
        // Grid is still set up — just re-show it and refit
        placeholder.style.display = 'none';
        terminalHeader.style.display = 'none';
        gridViewer.style.display = 'block';
        for (const entry of openSessions.values()) {
          if (!entry.closed) fitAndScroll(entry);
        }
      } else if (activeSessionId && openSessions.has(activeSessionId)) {
        showSession(activeSessionId);
      } else {
        placeholder.style.display = '';
      }
    }

    if (tabName === 'sessions') {
      sessionFilters.style.display = '';
      searchBar.style.display = '';
      searchInput.placeholder = `Search sessions…  ${kbdLabel('mod+shift+f')}`;
      sidebarContent.style.display = '';
      restoreTerminalArea();
      // Catch up on changes that happened while on another tab
      if (projectsChangedWhileAway) {
        projectsChangedWhileAway = false;
        loadProjects();
      }
    } else if (tabName === 'projects') {
      searchBar.style.display = '';
      searchInput.placeholder = `Search projects…  ${kbdLabel('mod+shift+f')}`;
      projectsContent.style.display = '';
      if (projectsChangedWhileAway) {
        projectsChangedWhileAway = false;
        loadProjects().then(() => showProjectHome());
      } else {
        renderProjectList();
        showProjectHome();
      }
    } else if (tabName === 'github') {
      document.getElementById('github-content').style.display = '';
      showGithubView();
    } else if (tabName === 'todo') {
      document.getElementById('todo-content').style.display = '';
      showTodoView();
    } else if (tabName === 'helpscout') {
      document.getElementById('helpscout-content').style.display = '';
      showHelpscoutView();
    } else if (tabName === 'grafana') {
      document.getElementById('grafana-content').style.display = '';
      showGrafanaView();
    } else if (tabName === 'plans') {
      searchBar.style.display = '';
      searchInput.placeholder = `Search plans…  ${kbdLabel('mod+shift+f')}`;
      plansContent.style.display = '';
      loadPlans();
    } else if (tabName === 'stats') {
      statsContent.style.display = '';
      // Immediately show stats viewer in main area
      placeholder.style.display = 'none';
      terminalArea.style.display = 'none';
      planViewer.style.display = 'none';
      memoryViewer.style.display = 'none';
      settingsViewer.style.display = 'none';
      statsViewer.style.display = 'flex';
      loadStats();
    } else if (tabName === 'memory') {
      searchBar.style.display = '';
      searchInput.placeholder = `Search agent files…  ${kbdLabel('mod+shift+f')}`;
      memoryContent.style.display = '';
      loadMemories();
    }
    renderSidebarRail();
  });
});

// Plans & viewer helpers → plans-memory-view.js


// Grid view → grid-view.js
// Initialize grid observers now that DOM refs are ready
initGridObservers();

// JSONL viewer (renderJsonlText, formatDuration, makeCollapsible, renderJsonlEntry, showJsonlViewer) → jsonl-viewer.js

// Stats view (loadStats, buildUsageSection, buildDailyBarChart, buildHeatmap, calculateStreak, buildStatsSummary) → stats-view.js

// Memory viewer → plans-memory-view.js


// Dialogs (resolveDefaultSessionOptions, forkSession, showNewSessionPopover,
// showNewSessionDialog, showResumeSessionDialog, showAddProjectDialog, launchTerminalSession) → dialogs.js


// --- Sidebar toggle ---
{
  const sidebar = document.getElementById('sidebar');
  const collapseBtn = document.getElementById('sidebar-collapse-btn');
  const expandBtn = document.getElementById('sidebar-expand-btn');

  collapseBtn.addEventListener('click', () => { sidebar.classList.add('collapsed'); renderSidebarRail(); });
  expandBtn.addEventListener('click', () => sidebar.classList.remove('collapsed'));
}

// --- Sidebar resize ---
{
  const sidebar = document.getElementById('sidebar');
  const handle = document.getElementById('sidebar-resize-handle');
  let dragging = false;

  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    handle.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const width = Math.min(600, Math.max(200, e.clientX));
    sidebar.style.width = width + 'px';
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    // Refit active terminal
    if (!gridViewActive && activeSessionId && openSessions.has(activeSessionId)) {
      const entry = openSessions.get(activeSessionId);
      safeFit(entry);
    }
    // Save sidebar width to settings
    const width = parseInt(sidebar.style.width);
    if (width) {
      window.api.getSetting('global').then(g => {
        const global = g || {};
        global.sidebarWidth = width;
        window.api.setSetting('global', global);
      });
    }
  });
}

// --- Grid view toggle button (next to resort button in sidebar filters) ---
{
  const gridToggleBtn = document.createElement('button');
  gridToggleBtn.id = 'grid-toggle-btn';
  gridToggleBtn.title = kbdTitle('Session overview: all open sessions side by side', 'mod+shift+g');
  gridToggleBtn.dataset.kbd = kbdLabel('mod+shift+g');
  gridToggleBtn.innerHTML = '<svg width="14" height="14" stroke="currentColor" fill="none" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>';
  gridToggleBtn.addEventListener('click', toggleGridView);
  // Insert next to the resort button
  resortBtn.parentElement.insertBefore(gridToggleBtn, resortBtn);
  // After the grid's own is in place, and never able to stop the rest of this block.
  try { installUpNextButton(gridToggleBtn); } catch (err) { console.error('[up-next] no button', err); }

  // New session: a chat outside any repository, or a session in one of them.
  const newSessionBtn = document.createElement('button');
  newSessionBtn.id = 'new-session-btn';
  newSessionBtn.type = 'button';
  newSessionBtn.title = kbdTitle('New session: a chat, or a session in a repository', 'mod+a');
  newSessionBtn.dataset.kbd = kbdLabel('mod+a');
  newSessionBtn.setAttribute('aria-label', 'New session');
  newSessionBtn.setAttribute('aria-haspopup', 'dialog');
  newSessionBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';
  newSessionBtn.addEventListener('click', () => showProjectPickerDialog());
  resortBtn.parentElement.insertBefore(newSessionBtn, gridToggleBtn);

  // Group by: folder, repository, customer or status.
  const groupModeBtn = document.createElement('button');
  groupModeBtn.id = 'group-mode-btn';
  groupModeBtn.type = 'button';
  groupModeBtn.setAttribute('aria-haspopup', 'menu');
  groupModeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>';
  groupModeBtn.addEventListener('click', () => {
    const rect = groupModeBtn.getBoundingClientRect();
    showContextMenu([
      { head: 'Group sessions by' },
      ...SIDEBAR_GROUP_MODES.map(m => ({
        label: m.label,
        icon: m.id === sidebarGroupMode ? PICONS.check(14) : '',
        onClick: () => setSidebarGroupMode(m.id),
      })),
      { sep: true },
      { label: 'Edit customers\u2026', onClick: () => openSettingsViewer('global') },
    ], { x: rect.left, y: rect.bottom + 4 });
  });
  resortBtn.parentElement.insertBefore(groupModeBtn, gridToggleBtn);
  updateGroupModeButton();

  installSidebarKeyboard();

  // Global keyboard shortcuts (covers non-terminal focus)
  // When a terminal is focused, xterm's customKeyEventHandler fires first and sets
  // e._handled to prevent the document listener from double-firing the same action.
  document.addEventListener('keydown', (e) => {
    if (e._handled) return;
    // Cmd/Ctrl+Shift+G → toggle grid view
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.key === 'g' && mod && e.shiftKey && !e.altKey) {
      e.preventDefault();
      toggleGridView();
      return;
    }
    // Cmd/Ctrl+Shift+C → terminal or chat view of the session (chat-view.js)
    if (e.code === 'KeyC' && mod && e.shiftKey && !e.altKey) {
      e.preventDefault();
      toggleSessionViewMode();
      return;
    }
    // Cmd+A picker, Cmd+E archive, Cmd+N or N quick session
    if (handleSessionShortcut(e)) return;
    // Up next: Cmd+Shift+U, Cmd+J, Cmd+Shift+J, Cmd+Shift+P (up-next.js)
    if (handleUpNextKey(e)) return;
    if (typeof handleQuickSendKey === 'function' && handleQuickSendKey(e)) return;
    // Session navigation: Cmd+Shift+[/], Cmd+Arrow, only while a session is on screen or in
    // a tab whose list it steps through, and not in a text field, where Cmd+Arrow moves the cursor.
    if ((sessionsOnScreen() || splitStepApplies()) && !isEditableTarget(e.target)) handleSessionNavKey(e);
  });
}

/** Whether the main area shows a session or the grid, not another tab's screen. */
function sessionsOnScreen() {
  return terminalArea.style.display !== 'none' && !!terminalArea.offsetParent;
}

function isEditableTarget(el) {
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

// Warm up xterm.js renderer so first terminal open is fast
setTimeout(() => {
  const warmEl = document.createElement('div');
  warmEl.style.cssText = 'position:absolute;left:-9999px;width:400px;height:200px;';
  document.body.appendChild(warmEl);
  const warmTerm = new Terminal({ cols: 80, rows: 10 });
  const warmFit = new FitAddon.FitAddon();
  warmTerm.loadAddon(warmFit);
  warmTerm.open(warmEl);
  warmTerm.write(' ');
  requestAnimationFrame(() => {
    warmTerm.dispose();
    warmEl.remove();
  });
}, 100);


// --- Init: restore settings ---
(async () => {
  const global = await window.api.getSetting('global');
  if (global) {
    if (global.sidebarWidth) {
      document.getElementById('sidebar').style.width = global.sidebarWidth + 'px';
    }
    if (global.visibleSessionCount) {
      visibleSessionCount = global.visibleSessionCount;
    }
    if (global.sessionMaxAgeDays) {
      sessionMaxAgeDays = global.sessionMaxAgeDays;
    }
    if (Array.isArray(global.customers)) customerMapping = global.customers;
    if (global.terminalTheme && TERMINAL_THEMES[global.terminalTheme]) {
      currentThemeName = global.terminalTheme;
      TERMINAL_THEME = getTerminalTheme();
    }
    // Applied rather than just assigned: session restore can open terminals before
    // this async read resolves, and those need the stored font too.
    applyTerminalFont({
      fontFamily: global.terminalFontFamily,
      fontSize: global.terminalFontSize,
      lineHeight: global.terminalLineHeight,
    });
  }
  // Where New chat runs (main's get-chat-folder), known up front so earlier
  // chats land in "Chats" without creating the folder before it is used.
  const root = await window.api.getProjectsRoot().catch(() => null);
  if (typeof root === 'string' && root) {
    const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
    chatFolderPath = root.replace(/[\\/]+$/, '') + sep + 'Chats';
  }
  if (cachedAllProjects.length) refreshSidebar();
})();

loadProjects().then(async () => {
  // Open the tab the user was last working in.
  const lastTab = rememberedTab();
  if (lastTab !== activeTab) document.querySelector(`.sidebar-tab[data-tab="${lastTab}"]`)?.click();
  await restoreActiveTaskView();
  await restorePersistedTerminalProcesses();
  // Restore grid view preference before opening sessions so they enter grid mode
  if (!activeTaskView && activeTab === 'sessions' && gridViewWanted()) {
    showGridView();
  }
  // Restore the active session after a renderer reload or full app restart.
  // Raw terminals were reopened above but deliberately left hidden until this
  // point, so an already-open entry still needs showSession().
  if (activeSessionId) {
    const session = sessionMap.get(activeSessionId);
    // The GitHub, Todo and Help Scout tabs have no terminal in view: the
    // session comes back in the background instead of covering it.
    const focus = !['github', 'todo', 'helpscout', 'grafana'].includes(activeTab);
    if (session?.archived) {
      setActiveSession(null);
    } else if (session) {
      if (openSessions.has(activeSessionId)) { if (focus) showSession(activeSessionId); }
      else openSession(session, undefined, { focus });
    }
    else setActiveSession(null);
  }
  // switchboard://new launches (url-launch.js) — subscribe once the sidebar is
  // loaded so the injected pending session isn't overwritten by the first load.
  window.api.onLaunchSession(async ({ projectPath, prompt }) => {
    const project = { projectPath };
    const options = await resolveDefaultSessionOptions(project);
    launchNewSession(project, { ...options, initialPrompt: prompt || null });
  });
});

// Live-reload sidebar when filesystem changes are detected
let projectsChangedTimer = null;
// The strongest reason seen while the debounce window is open.
let projectsChangedReason = 'sessions';
let projectsChangedWhileAway = false;
window.api.onProjectsChanged((reason) => {
  // Debounce to avoid rapid re-renders during bulk changes
  if (projectsChangedTimer) clearTimeout(projectsChangedTimer);
  if (activeTab !== 'sessions' && activeTab !== 'projects') {
    projectsChangedWhileAway = true;
    return;
  }
  // A batch that mixes both is a project change: the wider refresh covers both.
  if (reason !== 'sessions') projectsChangedReason = 'project';
  projectsChangedTimer = setTimeout(() => {
    projectsChangedTimer = null;
    const only = projectsChangedReason;
    projectsChangedReason = 'sessions';
    loadProjects({ reason: only });
  }, 300);
});

// Sidebar footer: what the indexer is doing
let activityTimer = null;

window.api.onStatusUpdate((text, type) => {
  if (activityTimer) clearTimeout(activityTimer);
  statusBarActivity.textContent = text;
  statusBarActivity.className = type === 'done' ? 'status-done' : '';
  if (!text || type === 'done') {
    activityTimer = setTimeout(() => {
      statusBarActivity.textContent = '';
      statusBarActivity.className = '';
    }, type === 'done' ? 3000 : 0);
  }
});

// --- Auto-update status + toast ---
const statusBarUpdater = document.getElementById('sidebar-footer-updater');
let updaterStatusTimer = null;
function setUpdaterStatus(text, duration) {
  if (updaterStatusTimer) clearTimeout(updaterStatusTimer);
  statusBarUpdater.textContent = text;
  if (duration) {
    updaterStatusTimer = setTimeout(() => { statusBarUpdater.textContent = ''; }, duration);
  }
}
const updaterHandler = (type, data) => {
  switch (type) {
    case 'checking':
      setUpdaterStatus('Checking for updates…');
      break;
    case 'update-available':
      setUpdaterStatus(`Downloading v${data.version}…`);
      break;
    case 'update-not-available':
      setUpdaterStatus('Up to date', 3000);
      break;
    case 'download-progress':
      setUpdaterStatus(`Updating… ${Math.round(data.percent)}%`);
      break;
    case 'update-downloaded': {
      setUpdaterStatus(`v${data.version} ready — restart to update`);
      const dismissed = localStorage.getItem('update-dismissed');
      if (dismissed === data.version) return;
      const toast = document.getElementById('update-toast');
      const msg = document.getElementById('update-toast-msg');
      const notice = (data.releaseName && data.releaseName !== `v${data.version}` && data.releaseName !== data.version) ? `<span class="update-summary">${escapeHtml(data.releaseName)}</span>` : '';
      msg.innerHTML = `New Version Ready<br><span class="update-version">v${data.version}</span> (<a href="https://github.com/doctly/switchboard/releases" target="_blank" class="update-notes-link">release notes</a>)${notice}`;
      toast.classList.remove('hidden');
      document.getElementById('update-restart-btn').onclick = () => window.api.updaterInstall();
      document.getElementById('update-dismiss-btn').onclick = () => {
        toast.classList.add('hidden');
        localStorage.setItem('update-dismissed', data.version);
      };
      break;
    }
    case 'error':
      setUpdaterStatus('Update check failed', 5000);
      break;
  }
};
window.api.onUpdaterEvent(updaterHandler);

// --- Quota gauges in status bar ---
// One bar per limit window the usage API reports — a 5-hour session window, a
// weekly all-models window, and a weekly window per model. Which one bites
// first varies, and the 5-hour is usually the emptiest while resetting within
// the day, so showing a single window would read as "plenty left" while a
// weekly one is the one actually running out. Rows come from the API
// self-describing, so a newly launched model gets a bar without a code change.
const quotaGaugeEl = document.getElementById('sidebar-footer-quota');

// Full labels ("Week (all models)") are too long for the footer; the tooltip
// carries them in full.
function shortQuotaLabel(row) {
  // codex names its own windows by length, since it reports a duration in
  // seconds rather than a named bucket like Claude does.
  if (row.short) return row.short;
  if (row.kind === 'session') return '5h';
  if (row.kind === 'weekly_all') return 'Week';
  return row.model || 'Week';
}

function buildQuotaBar(row) {
  const wrap = document.createElement('span');
  wrap.className = 'quota-item';

  if (row.runtime) wrap.classList.add('quota-item-' + row.runtime);

  const label = document.createElement('span');
  label.className = 'quota-label';
  label.textContent = shortQuotaLabel(row);
  wrap.appendChild(label);

  const track = document.createElement('span');
  track.className = 'quota-track';
  const fill = document.createElement('span');
  const pct = row.percent;
  fill.className = 'quota-fill' + (pct >= 80 ? ' quota-high' : pct >= 60 ? ' quota-mid' : '');
  fill.style.width = Math.min(Math.max(pct, 1), 100) + '%';
  track.appendChild(fill);
  wrap.appendChild(track);

  const pctEl = document.createElement('span');
  pctEl.className = 'quota-pct';
  pctEl.textContent = pct + '%';
  wrap.appendChild(pctEl);

  const who = row.runtime === 'codex' ? 'Codex' : 'Claude';
  wrap.title = `${who}, ${row.label}: ${pct}%` + (row.reset ? `, resets ${row.reset}` : '');
  return wrap;
}

function quotaRowsFor(usage, runtime) {
  // Prefer the API's self-describing rows; fall back to the flat 5-hour keys.
  const rows = Array.isArray(usage?.limits) && usage.limits.length
    ? usage.limits
    : (usage?.session !== undefined
      ? [{ kind: 'session', label: 'Current session', percent: usage.session, reset: usage.sessionReset }]
      : []);
  // The 5-hour and the all-models weekly window; per-model weekly windows
  // would not fit the footer. Codex reports only its own two.
  return rows
    .filter(r => runtime !== 'claude' || r.kind === 'session' || r.kind === 'weekly_all')
    .map(r => ({ runtime, ...r }));
}

/**
 * One CLI's bars behind its logo.
 *
 * The logo goes on the group rather than each bar: with two CLIs on the bar a
 * label like "Week" is ambiguous, but repeating the mark per bar is noise.
 */
function buildQuotaGroup(runtime, rows) {
  const group = document.createElement('span');
  group.className = 'quota-group quota-group-' + runtime;

  const icon = document.createElement('span');
  icon.className = 'quota-runtime-icon';
  icon.innerHTML = runtime === 'codex' ? ICONS.codex(12) : ICONS.claude(12);
  icon.title = runtime === 'codex' ? 'Codex' : 'Claude';
  group.appendChild(icon);

  for (const row of rows) group.appendChild(buildQuotaBar(row));
  return group;
}

async function refreshQuotaGauge() {
  try {
    // Both CLIs, in parallel and independently: one being signed out or
    // switched off must not cost the other its bars.
    const [claudeUsage, codexUsage] = await Promise.all([
      window.api.getUsage().catch(() => ({})),
      window.api.getCodexUsage?.().catch(() => ({})) ?? {},
    ]);
    const groups = [];
    for (const [runtime, usage] of [['claude', claudeUsage], ['codex', codexUsage]]) {
      const rows = quotaRowsFor(usage, runtime);
      if (rows.length) groups.push(buildQuotaGroup(runtime, rows));
    }
    if (!groups.length) { quotaGaugeEl.style.display = 'none'; return; }

    quotaGaugeEl.replaceChildren(...groups);
    quotaGaugeEl.style.display = '';
  } catch {}
}
refreshQuotaGauge();
setInterval(refreshQuotaGauge, 5 * 60 * 1000);

// Switching a CLI on or off changes which bars belong on the gauge and which
// sessions belong in the sidebar. Both are otherwise only refreshed on a timer.
window.api.onHarnessesChanged?.(() => {
  refreshQuotaGauge();
  loadProjects({ resort: true });
});
quotaGaugeEl.addEventListener('click', () => {
  document.querySelector('.sidebar-tab[data-tab="stats"]')?.click();
});

// --- Initialize file panel (MCP bridge UI) ---
if (typeof initFilePanel === 'function') initFilePanel();
