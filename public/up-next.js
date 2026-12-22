// --- Up next: a stack of the sessions that need you ---
// A view mode of the Sessions tab, next to the grid. One session at a time is up, in the usual
// terminal or chat view, under a bar with the stack: the sessions that asked something and, with the
// Unread filter on (off by default), those that finished a turn you have not read. The session that
// is up stays up until you move on. Cmd+J moves on, Cmd+Shift+J goes back; with nothing waiting a
// calm screen says so. Park puts a session aside, optionally for a while, and it stays out of the
// stack and out of Needs you until it is unparked or its snooze ends.
// The stack and its order are up-next-model.js's.
// Depends on: up-next-model.js, app.js (sessionMap, openSessions, attentionSessions,
// responseReadySessions, sessionBusyState, sessionEventTime, activeSessionId, activeTab,
// terminalArea, markUnread, bumpSessionEvent, openSession), terminal-manager.js (showSession),
// sidebar.js (isSessionRunning, onSessionStatusChanged), projects-view.js (sessionTitle,
// showContextMenu), grid-view.js (gridViewActive, toggleGridView), kbd-hints.js.

const UP_NEXT_KEY = 'upNextActive';
const UP_NEXT_UNREAD_KEY = 'upNextUnread';
const PARKED_KEY = 'parkedSessions';
const UP_NEXT_EDGES = 2; // the other sessions that peek out under the card; the footer counts them all

let upNextActive = localStorage.getItem(UP_NEXT_KEY) === '1';
let upNextIncludeUnread = localStorage.getItem(UP_NEXT_UNREAD_KEY) === '1'; // off until asked for
let upNextCurrent = null;
const upNextHistory = []; // sessions moved on from, newest last
let upNextBarEl = null;
let upNextCalmEl = null;
let upNextFootEl = null;
let upNextHidHeader = false; // the terminal's header is hidden for Up next
let upNextSidebarApplied = false; // the sidebar is folded away for Up next
let upNextSidebarRestore = false; // and was open before

// --- Parked ---

/** Parked sessions: id → end of the snooze in ms, or null for until unparked. */
const parkedSessions = (() => {
  try { return new Map(Object.entries(JSON.parse(localStorage.getItem(PARKED_KEY) || '{}'))); } catch { return new Map(); }
})();

function saveParked() {
  try { localStorage.setItem(PARKED_KEY, JSON.stringify(Object.fromEntries(parkedSessions))); } catch {}
}

function isParked(id) {
  return parkedSessions.has(id);
}

/** Put a session aside: kind is 'hour', 'three-hours', 'tomorrow' or anything else for until unparked. */
function parkSession(id, kind = 'forever') {
  if (!id || !sessionMap.has(id)) return;
  parkedSessions.set(id, snoozeEnd(kind));
  saveParked();
  if (id === upNextCurrent) upNextMoveOn({ remember: false });
  onSessionStatusChanged();
  renderUpNext();
}

/** Take a session out of Parked. When its snooze ended it also counts as unread, so it is among the ones that need you again. */
function unparkSession(id, { expired = false } = {}) {
  if (!parkedSessions.delete(id)) return;
  saveParked();
  if (expired && sessionMap.has(id)) { bumpSessionEvent(id); markUnread(id); }
  onSessionStatusChanged();
  upNextSync();
}

function releaseParked() {
  const { back, gone } = parkedToRelease(parkedSessions, new Set(sessionMap.keys()));
  for (const id of gone) parkedSessions.delete(id);
  if (gone.length) saveParked();
  for (const id of back) unparkSession(id, { expired: true });
}

setInterval(releaseParked, 30000);

// --- The stack ---

function upNextOn() {
  return upNextActive && !gridViewActive;
}

function upNextIds() {
  return upNextQueue({
    known: new Set(sessionMap.keys()),
    attention: attentionSessions,
    unread: responseReadySessions,
    parked: new Set([...parkedSessions.keys(), ...(typeof endingSessionIds === 'function' ? endingSessionIds() : [])]),
    current: upNextCurrent,
    includeUnread: upNextIncludeUnread,
    waitingSince: (id) => { const s = sessionMap.get(id); return s ? sessionEventTime(s) : 0; },
  });
}

/** Bring a session up: in the terminal or chat view, as when its row is clicked. */
function upNextBring(id) {
  const session = sessionMap.get(id);
  if (!session) return;
  upNextCurrent = id;
  const entry = openSessions.get(id);
  if (entry && !entry.closed) showSession(id);
  else openSession(session);
  renderUpNext();
}

/** Move on to the next session in the stack, or to the calm screen when there is none. */
function upNextMoveOn({ remember = true } = {}) {
  const current = upNextCurrent;
  if (remember && current) upNextHistory.push(current);
  const next = upNextAfter(upNextIds(), current);
  if (next) upNextBring(next);
  else { upNextCurrent = null; renderUpNext(); }
}

function upNextGoBack() {
  while (upNextHistory.length) {
    const id = upNextHistory.pop();
    if (id !== upNextCurrent && sessionMap.has(id) && !isParked(id)) { upNextBring(id); return; }
  }
}

/** The user opened a session some other way (the list, Go to): that one is up now. */
function upNextOnActive(id) {
  if (!upNextOn() || !id || id === upNextCurrent || !sessionMap.has(id)) return;
  if (upNextCurrent) upNextHistory.push(upNextCurrent);
  upNextCurrent = id;
  renderUpNext();
}

/** Called when a status changed: drop a current session that is gone or parked, bring one up when none is. */
function upNextSync() {
  if (!upNextOn()) { renderUpNext(); return; }
  if (upNextCurrent && (!sessionMap.has(upNextCurrent) || isParked(upNextCurrent))) upNextCurrent = null;
  if (activeTab === 'sessions' && !upNextCurrent) {
    const first = upNextIds()[0];
    if (first) { upNextBring(first); return; }
  }
  renderUpNext();
}

function onUpNextStatusChanged() {
  if (upNextActive) upNextSync();
}

function toggleUpNext() {
  if (!upNextActive && activeTab !== 'sessions') {
    localStorage.setItem(UP_NEXT_KEY, '1');
    upNextActive = true;
    document.querySelector('.sidebar-tab[data-tab="sessions"]')?.click();
    return;
  }
  upNextActive = !upNextActive;
  localStorage.setItem(UP_NEXT_KEY, upNextActive ? '1' : '0');
  if (upNextActive) {
    if (gridViewActive) toggleGridView();
    upNextCurrent = activeSessionId && sessionMap.has(activeSessionId) && !isParked(activeSessionId) ? activeSessionId : null;
    upNextHistory.length = 0;
  }
  upNextSync();
}

// --- Drawing ---

function ensureUpNextDom() {
  if (upNextBarEl) return;
  upNextBarEl = document.createElement('div');
  upNextBarEl.id = 'up-next-bar';
  upNextFootEl = document.createElement('div');
  upNextFootEl.id = 'up-next-foot';
  upNextCalmEl = document.createElement('div');
  upNextCalmEl.id = 'up-next-calm';
  terminalArea.prepend(upNextBarEl);
  terminalArea.appendChild(upNextFootEl);
  terminalArea.appendChild(upNextCalmEl);
  const act = (e) => {
    const el = e.target.closest('[data-un]');
    if (!el) return;
    const what = el.dataset.un;
    if (what === 'next') upNextMoveOn();
    else if (what === 'edge' || what === 'open') { const id = el.dataset.id; if (id !== upNextCurrent && upNextCurrent) upNextHistory.push(upNextCurrent); upNextBring(id); }
    else if (what === 'park') showParkMenu(el);
    else if (what === 'parked') showParkedMenu(el);
    else if (what === 'unread') setUpNextUnread(!upNextIncludeUnread);
    else if (what === 'view') toggleSessionViewMode();
    else if (what === 'end') { if (upNextCurrent) endSession(upNextCurrent); }
    else if (what === 'away') upNextMoveOn();
    else if (what === 'notes') { if (upNextCurrent) { if (upNextNotesOpen.has(upNextCurrent)) upNextNotesOpen.delete(upNextCurrent); else upNextNotesOpen.add(upNextCurrent); renderUpNext(); } }
    else if (what === 'exit') toggleUpNext();
  };
  for (const el of [upNextBarEl, upNextFootEl, upNextCalmEl]) el.addEventListener('click', act);
  // The card's frame, its header and the edges under it change the room the terminal has, and nothing
  // else refits it: follow the terminals' box so the last rows do not fall below the frame.
  const box = document.getElementById('terminals');
  if (box && typeof ResizeObserver === 'function') {
    let frame = 0;
    new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const entry = activeSessionId && !gridViewActive ? openSessions.get(activeSessionId) : null;
        if (entry && entry.fitAddon && typeof safeFit === 'function') { try { safeFit(entry); } catch {} }
      });
    }).observe(box);
  }
}

function setUpNextUnread(on) {
  upNextIncludeUnread = on;
  localStorage.setItem(UP_NEXT_UNREAD_KEY, on ? '1' : '0');
  upNextSync();
}

function upNextShortTitle(id) {
  const s = sessionMap.get(id);
  const t = s ? sessionTitle(s) : id;
  return t.length > 28 ? `${t.slice(0, 27)}…` : t;
}

/** A session's state in words, as its edge and card header say it. */
function upNextStatusLabel(id) {
  if (attentionSessions.has(id)) return 'asks you';
  if (responseReadySessions.has(id)) return 'done, unread';
  if (sessionBusyState.get(id) === true) return 'working';
  return isSessionRunning(id) ? 'waiting for your prompt' : 'ended';
}

/** The notes a session's card carries (card-notes.js), from what the page already knows of its PRs and worktree. */
function sessionCardNotes(id) {
  const session = sessionMap.get(id);
  if (!session || typeof cardNotes !== 'function') return [];
  const prs = typeof sessionContexts === 'function' && typeof sessionCtxPr === 'function'
    ? sessionContexts(id).filter(c => c.kind === 'pr').map(c => ({ label: c.label, pr: sessionCtxPr(c.key) })) : [];
  let worktree = null;
  const project = typeof projectForSession === 'function' ? projectForSession(session)?.project : null;
  const folder = project && (project.folders || []).find(f => f.mode === 'worktree' && session.projectPath && String(session.projectPath).startsWith(f.path));
  if (folder && typeof folderGit === 'function') worktree = folderGit(project, folder);
  return cardNotes({ prs, worktree, session: { running: isSessionRunning(id), messageCount: session.messageCount } });
}

/** Sessions whose notes are open in full; folded to "N notes" otherwise, so the header stays one line. */
const upNextNotesOpen = new Set();

function upNextNotesToggleOnly(id) {
  const notes = sessionCardNotes(id);
  if (!notes.length) return '';
  const open = upNextNotesOpen.has(id);
  return ` <button type="button" class="un-notes-toggle" data-un="notes" aria-expanded="${open}" title="Why this session cannot go on as usual">${escapeHtml(cardNotesCount(notes))} ${open ? '\u25b4' : '\u25be'}</button>`;
}

function upNextNotesListOnly(id) {
  if (!upNextNotesOpen.has(id)) return '';
  const notes = sessionCardNotes(id);
  return notes.length ? `<ul class="un-notes">${notes.map(n => `<li class="un-note un-note--${n.kind}">${escapeHtml(n.text)}</li>`).join('')}</ul>` : '';
}

/** The folder a session works in, for the line under its title. */
function upNextWhere(session) {
  const dir = String(session.projectPath || '').split('/').filter(Boolean).slice(-2).join('/');
  return dir || '';
}

/** Hide the sidebar's list while Up next is on, and bring it back after; the rail stays for the tabs. */
function upNextFoldSidebar(on) {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar || on === upNextSidebarApplied) return;
  upNextSidebarApplied = on;
  if (on) {
    upNextSidebarRestore = !sidebar.classList.contains('collapsed');
    if (upNextSidebarRestore) { sidebar.classList.add('collapsed'); if (typeof renderSidebarRail === 'function') renderSidebarRail(); }
  } else if (upNextSidebarRestore) {
    sidebar.classList.remove('collapsed');
    upNextSidebarRestore = false;
  }
}

function renderUpNext() {
  if (!upNextBarEl && !upNextActive) return;
  ensureUpNextDom();
  const on = upNextOn() && activeTab === 'sessions';
  terminalArea.classList.toggle('up-next-on', on);
  const btn = document.getElementById('up-next-toggle-btn');
  if (btn) btn.classList.toggle('active', upNextActive && !gridViewActive);
  upNextFoldSidebar(on);
  if (!on) {
    for (const el of [upNextBarEl, upNextFootEl, upNextCalmEl]) el.style.display = 'none';
    // Up next hid the terminal's own header (the card's header replaces it): give it back.
    if (upNextHidHeader) { upNextHidHeader = false; if (activeSessionId && !gridViewActive && terminalArea.style.display !== 'none') terminalHeader.style.display = ''; }
    return;
  }
  // With no session open the Sessions tab shows its placeholder or another viewer and hides the
  // terminal area, which holds the card and the calm screen: bring it back, as the grid does.
  if (!upNextCurrent) {
    for (const viewer of [planViewer, statsViewer, memoryViewer, settingsViewer, jsonlViewer]) viewer.style.display = 'none';
    placeholder.style.display = 'none';
  }
  upNextHidHeader = true;
  terminalHeader.style.display = 'none'; // the card's own header says what it said
  terminalArea.style.display = '';

  const ids = upNextIds();
  const others = ids.filter(id => id !== upNextCurrent);
  const parked = parkedSessions.size;
  const session = upNextCurrent && sessionMap.get(upNextCurrent);

  // The card's header: title, where it works, its state, and what can be done with it.
  upNextBarEl.style.display = 'flex';
  upNextBarEl.innerHTML = `
    <div class="un-main">
      <div class="un-title">${session ? escapeHtml(sessionTitle(session)) : 'Up next'}</div>
      <div class="un-where">${session ? escapeHtml(upNextWhere(session)) : 'Sessions that need you'}${session ? upNextNotesToggleOnly(upNextCurrent) : ''}</div>
      ${session ? upNextNotesListOnly(upNextCurrent) : ''}
    </div>
    ${session ? `<span class="un-pill un-pill--${attentionSessions.has(upNextCurrent) ? 'asked' : sessionBusyState.get(upNextCurrent) === true ? 'working' : 'plain'}">${escapeHtml(upNextStatusLabel(upNextCurrent))}</span>` : ''}
    <span class="un-flex"></span>
    ${session && chatCanShow(session) ? `<button type="button" class="un-btn" id="up-next-view-btn" data-un="view"></button>` : ''}
    <button type="button" class="un-btn${upNextIncludeUnread ? ' on' : ''}" data-un="unread" aria-pressed="${upNextIncludeUnread}" title="Also show sessions that finished a turn you have not read">Unread</button>
    ${parked ? `<button type="button" class="un-btn" data-un="parked" title="Sessions you put aside">Parked ${parked}</button>` : ''}
    ${session ? `<button type="button" class="un-btn" data-un="park" title="${escapeHtml(kbdTitle('Put this session aside', 'mod+shift+p'))}">Park ▾</button>` : ''}
    ${session ? `<button type="button" class="un-btn" data-un="end" title="${escapeHtml(kbdTitle('End this session: stop and archive it, with Undo', 'mod+shift+e'))}">End</button>` : ''}
    ${session ? `<button type="button" class="un-icon" data-un="away" aria-label="Put away" title="Put away: on to the next one">×</button>` : ''}
    <button type="button" class="un-btn" data-un="exit" title="${escapeHtml(kbdTitle('Leave Up next', 'mod+shift+u'))}" ${kbdAttrs('mod+shift+u')}>Leave</button>`;

  // Under the card: the next sessions peek out as edges, and the footer counts them all.
  if (!upNextCurrent) { upNextFootEl.style.display = 'none'; }
  else {
    const edges = others.slice(0, UP_NEXT_EDGES).map((id, i) => `<li class="un-edge un-edge-${i}"><button type="button" class="un-edge-btn" data-un="edge" data-id="${escapeHtml(id)}"><span class="un-dot${attentionSessions.has(id) ? ' asked' : ''}"></span><b class="un-edge-title">${escapeHtml(sessionTitle(sessionMap.get(id)))}</b><span class="un-edge-status">${escapeHtml(upNextStatusLabel(id))}</span></button></li>`).join('');
    const done = others.filter(id => !attentionSessions.has(id)).length;
    const waiting = others.length - done;
    const count = [waiting ? `${waiting} more waiting` : '', done ? `${done} done` : ''].filter(Boolean).join(' · ');
    upNextFootEl.style.display = 'block';
    upNextFootEl.innerHTML = `${edges ? `<ul class="un-edges" aria-label="Also up next">${edges}</ul>` : ''}
      <div class="un-foot-row">${others.length
        ? `<span class="un-muted">${count}</span><button type="button" class="un-btn un-next" data-un="next" title="${escapeHtml(kbdTitle('Next in the stack', 'mod+j'))}" ${kbdAttrs('mod+j')}>Next <kbd>${kbdLabel('mod+j')}</kbd></button>`
        : '<span class="un-muted">Nothing else needs you</span>'}</div>`;
  }

  upNextCalmEl.style.display = upNextCurrent ? 'none' : 'flex';
  if (!upNextCurrent) upNextCalmEl.innerHTML = upNextCalmHtml();
  upNextPaintViewButton();
  if (typeof syncQuickSendsBar === 'function') syncQuickSendsBar();
}

/** The card header's Chat/Terminal switch says what a click shows next, as the terminal header's does. */
function upNextPaintViewButton() {
  const btn = document.getElementById('up-next-view-btn');
  if (!btn) return;
  const chat = isChatMode();
  btn.innerHTML = chat ? `${PICONS.terminal(12)}<span>Terminal</span>` : `${PICONS.messages(12)}<span>Chat</span>`;
  btn.title = kbdTitle(chat ? 'Show the session as its terminal' : 'Show the session as a chat conversation', 'mod+shift+c');
}

/** Nothing waits: how many sessions live and what they do, and what the filters leave out. */
function upNextCalmHtml() {
  const live = [...sessionMap.values()].filter(s => isSessionRunning(s.sessionId) && !isParked(s.sessionId));
  const working = live.filter(s => sessionBusyState.get(s.sessionId) === true);
  const hiddenUnread = upNextIncludeUnread ? 0 : [...responseReadySessions].filter(id => sessionMap.has(id) && !isParked(id) && !attentionSessions.has(id)).length;
  const rows = live.map(s => {
    const busy = sessionBusyState.get(s.sessionId) === true;
    return `<button type="button" class="un-live" data-un="open" data-id="${escapeHtml(s.sessionId)}"><span class="un-dot${busy ? ' working' : ''}"></span><span class="un-live-title">${escapeHtml(sessionTitle(s))}</span><span class="un-live-state">${busy ? 'working' : 'idle'}</span></button>`;
  }).join('');
  return `<div class="un-calm-inner">
    <div class="un-calm-h">${live.length ? 'Nothing needs you' : 'No sessions'}</div>
    <div class="un-calm-sub">${live.length ? `${live.length} session${live.length === 1 ? '' : 's'} live${working.length ? `, ${working.length} working` : ''}` : 'Start one with Cmd+N'}</div>
    ${hiddenUnread ? `<button type="button" class="un-btn" data-un="unread">${hiddenUnread} unread, show them</button>` : ''}
    ${rows ? `<div class="un-live-list">${rows}</div>` : ''}
  </div>`;
}

// --- Park menus ---

function showParkMenu(anchor) {
  const id = upNextCurrent || activeSessionId;
  if (!id) return;
  showContextMenu([
    { head: 'Park this session' },
    { label: 'Until I unpark it', onClick: () => parkSession(id, 'forever') },
    { label: 'For an hour', onClick: () => parkSession(id, 'hour') },
    { label: 'For three hours', onClick: () => parkSession(id, 'three-hours') },
    { label: 'Until tomorrow 09:00', onClick: () => parkSession(id, 'tomorrow') },
  ], { anchor });
}

function showParkedMenu(anchor) {
  const rows = [...parkedSessions].filter(([id]) => sessionMap.has(id)).map(([id, until]) => ({
    label: sessionTitle(sessionMap.get(id)),
    hint: `${parkedLabel(until)} · Unpark`,
    onClick: () => unparkSession(id),
  }));
  showContextMenu([{ head: 'Parked' }, ...(rows.length ? rows : [{ label: 'Nothing is parked', muted: true }])], { anchor });
}

// --- Keys ---

/** Cmd+Shift+U enters or leaves Up next, Cmd+J moves on, Cmd+Shift+J goes back, Cmd+Shift+P parks. True when it was one of them. */
function handleUpNextKey(e) {
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return false;
  if (e.shiftKey && e.code === 'KeyU') { e.preventDefault(); if (e.type === 'keydown') toggleUpNext(); return true; }
  if (e.shiftKey && e.code === 'KeyP' && activeTab === 'sessions') {
    e.preventDefault();
    if (e.type === 'keydown' && activeSessionId) parkSession(upNextCurrent || activeSessionId, 'forever');
    return true;
  }
  if (e.shiftKey && e.code === 'KeyE' && activeTab === 'sessions') {
    e.preventDefault();
    if (e.type === 'keydown') { const id = (upNextOn() && upNextCurrent) || activeSessionId; if (id) endSession(id); }
    return true;
  }
  if (e.code === 'KeyJ' && upNextOn() && activeTab === 'sessions') {
    e.preventDefault();
    if (e.type === 'keydown') { if (e.shiftKey) upNextGoBack(); else upNextMoveOn(); }
    return true;
  }
  return false;
}

/** The mode button, beside the grid's in the sidebar header. */
function installUpNextButton(gridButton) {
  if (!gridButton?.parentElement) return;
  const btn = document.createElement('button');
  btn.id = 'up-next-toggle-btn';
  btn.title = kbdTitle('Up next: a stack of the sessions that need you', 'mod+shift+u');
  btn.dataset.kbd = kbdLabel('mod+shift+u');
  btn.setAttribute('aria-label', 'Up next');
  btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="6" rx="1.5"/><path d="M6 13h12M8 17h8"/></svg>';
  btn.addEventListener('click', toggleUpNext);
  gridButton.parentElement.insertBefore(btn, gridButton);
  if (upNextActive) setTimeout(upNextSync, 0);
}

/** A session began or stopped waiting to end: the card goes at once, and an undone one comes back on top. */
function onUpNextEnding(id, what) {
  if (!upNextOn()) return;
  if (what === 'begin') {
    if (id === upNextCurrent) upNextMoveOn({ remember: false });
    else renderUpNext();
  } else if (what === 'undo') {
    if (upNextCurrent && upNextCurrent !== id) upNextHistory.push(upNextCurrent);
    upNextBring(id);
  } else renderUpNext();
}
