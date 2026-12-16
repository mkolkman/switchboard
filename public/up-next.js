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
const UP_NEXT_CHIPS = 6;

let upNextActive = localStorage.getItem(UP_NEXT_KEY) === '1';
let upNextIncludeUnread = localStorage.getItem(UP_NEXT_UNREAD_KEY) === '1'; // off until asked for
let upNextCurrent = null;
const upNextHistory = []; // sessions moved on from, newest last
let upNextBarEl = null;
let upNextCalmEl = null;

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
    parked: new Set(parkedSessions.keys()),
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
  upNextCalmEl = document.createElement('div');
  upNextCalmEl.id = 'up-next-calm';
  terminalArea.prepend(upNextBarEl);
  terminalArea.appendChild(upNextCalmEl);
  const act = (e) => {
    const el = e.target.closest('[data-un]');
    if (!el) return;
    const what = el.dataset.un;
    if (what === 'next') upNextMoveOn();
    else if (what === 'prev') upNextGoBack();
    else if (what === 'chip' || what === 'open') { const id = el.dataset.id; if (id !== upNextCurrent && upNextCurrent) upNextHistory.push(upNextCurrent); upNextBring(id); }
    else if (what === 'park') showParkMenu(el);
    else if (what === 'parked') showParkedMenu(el);
    else if (what === 'unread') setUpNextUnread(!upNextIncludeUnread);
    else if (what === 'exit') toggleUpNext();
  };
  upNextBarEl.addEventListener('click', act);
  upNextCalmEl.addEventListener('click', act);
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

function renderUpNext() {
  if (!upNextBarEl && !upNextActive) return;
  ensureUpNextDom();
  const on = upNextOn() && activeTab === 'sessions';
  terminalArea.classList.toggle('up-next-on', on);
  const btn = document.getElementById('up-next-toggle-btn');
  if (btn) btn.classList.toggle('active', upNextActive && !gridViewActive);
  if (!on) { upNextBarEl.style.display = 'none'; upNextCalmEl.style.display = 'none'; return; }
  // With no session open the Sessions tab shows its placeholder or another viewer and hides the
  // terminal area, which holds the bar and the calm screen: bring it back, as the grid does.
  if (!upNextCurrent) {
    for (const viewer of [planViewer, statsViewer, memoryViewer, settingsViewer, jsonlViewer]) viewer.style.display = 'none';
    placeholder.style.display = 'none';
    terminalHeader.style.display = 'none';
  }
  terminalArea.style.display = '';

  const ids = upNextIds();
  const pos = upNextCurrent ? ids.indexOf(upNextCurrent) + 1 : 0;
  const chips = ids.slice(0, UP_NEXT_CHIPS).map(id => {
    const asked = attentionSessions.has(id);
    return `<button type="button" class="un-chip${id === upNextCurrent ? ' current' : ''}" data-un="chip" data-id="${escapeHtml(id)}" title="${escapeHtml(sessionTitle(sessionMap.get(id)))}"><span class="un-dot${asked ? ' asked' : ''}"></span>${escapeHtml(upNextShortTitle(id))}</button>`;
  }).join('');
  const more = ids.length > UP_NEXT_CHIPS ? `<span class="un-more">+${ids.length - UP_NEXT_CHIPS}</span>` : '';
  const parked = parkedSessions.size;
  upNextBarEl.style.display = 'flex';
  upNextBarEl.innerHTML = `
    <span class="un-label">Up next</span>
    <span class="un-pos">${ids.length ? `${pos || '–'} of ${ids.length}` : 'nothing waits'}</span>
    <span class="un-chips">${chips}${more}</span>
    <span class="un-flex"></span>
    <button type="button" class="un-btn${upNextIncludeUnread ? ' on' : ''}" data-un="unread" aria-pressed="${upNextIncludeUnread}" title="Also show sessions that finished a turn you have not read">Unread</button>
    ${parked ? `<button type="button" class="un-btn" data-un="parked" title="Sessions you put aside">Parked ${parked}</button>` : ''}
    ${upNextCurrent ? `<button type="button" class="un-btn" data-un="park" title="${escapeHtml(kbdTitle('Put this session aside', 'mod+shift+p'))}">Park ▾</button>` : ''}
    <button type="button" class="un-btn" data-un="prev" title="${escapeHtml(kbdTitle('Back to the previous one', 'mod+shift+j'))}" ${kbdAttrs('mod+shift+j')}>‹</button>
    <button type="button" class="un-btn un-next" data-un="next" title="${escapeHtml(kbdTitle('Next in the stack', 'mod+j'))}" ${kbdAttrs('mod+j')}>Next ›</button>
    <button type="button" class="un-btn" data-un="exit" title="${escapeHtml(kbdTitle('Leave Up next', 'mod+shift+u'))}" ${kbdAttrs('mod+shift+u')}>✕</button>`;

  upNextCalmEl.style.display = upNextCurrent ? 'none' : 'flex';
  if (!upNextCurrent) upNextCalmEl.innerHTML = upNextCalmHtml();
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
