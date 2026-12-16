// --- Session Grid Overview ---
// No reparenting out of #terminals: each terminal container is wrapped in an
// in-place card (header/footer), the cards sit in group sections inside
// #terminals, and #terminals switches to the grid layout.
//
// Depends on globals from app.js: openSessions, activeSessionId, sessionMap, activePtyIds,
// sortedOrder, sidebarContent, terminalsEl, gridViewActive, gridViewer, gridViewerCount,
// placeholder, terminalHeader, planViewer, statsViewer, memoryViewer, settingsViewer,
// jsonlViewer, terminalArea, cachedProjects, isMac, customerMapping, repoInfoByPath
// Depends on: cleanDisplayName, formatDate (utils.js), fitAndScroll, showSession (terminal-manager.js),
// statusOfSession, isChatFolder, repoNameFor (sidebar.js), grid-layout.js, session-groups.js

let gridCards = new Map(); // sessionId → card wrapper element
let gridFocusedSessionId = null;

// The grid's own "Group by" and layout, kept apart from the sidebar's.
const GRID_GROUP_MODE_KEY = 'gridGroupMode';
const GRID_LAYOUT_KEY = 'gridLayout';
let gridGroupMode = (() => {
  try { const v = localStorage.getItem(GRID_GROUP_MODE_KEY); return isGridGroupMode(v) ? v : DEFAULT_GRID_GROUP_MODE; } catch { return DEFAULT_GRID_GROUP_MODE; }
})();
let gridLayoutMode = (() => {
  try { const v = localStorage.getItem(GRID_LAYOUT_KEY); return isGridLayout(v) ? v : DEFAULT_GRID_LAYOUT; } catch { return DEFAULT_GRID_LAYOUT; }
})();
let gridRenderedGroups = new Map(); // sessionId → group key it is shown under

function wrapInGridCard(sessionId, { render = true } = {}) {
  const entry = openSessions.get(sessionId);
  const session = sessionMap.get(sessionId) || (entry && entry.session);
  if (!session || !entry) return;

  const displayName = cleanDisplayName(session.name || session.aiTitle || session.summary) || sessionId;
  const shortProject = shortProjectPath(session.projectPath);

  // Create card wrapper
  const card = document.createElement('div');
  card.className = 'grid-card';
  card.dataset.sessionId = sessionId;

  // Header
  const header = document.createElement('div');
  header.className = 'grid-card-header';
  const dot = document.createElement('span');
  dot.className = 'grid-card-dot';
  header.appendChild(dot);
  const name = document.createElement('span');
  name.className = 'grid-card-name';
  name.textContent = displayName;
  header.appendChild(name);
  const project = document.createElement('span');
  project.className = 'grid-card-project';
  project.textContent = shortProject;
  header.appendChild(project);

  const stopBtn = document.createElement('button');
  stopBtn.className = 'grid-card-stop-btn';
  stopBtn.title = 'Stop session';
  stopBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor"><rect x="2" y="2" width="8" height="8" rx="1"/></svg>';
  stopBtn.style.display = activePtyIds.has(sessionId) ? '' : 'none';
  stopBtn.onclick = (e) => {
    e.stopPropagation();
    stopSessionNow(sessionId);
  };
  header.appendChild(stopBtn);

  // Footer
  const footer = document.createElement('div');
  footer.className = 'grid-card-footer';
  const statusSpan = document.createElement('span');
  const timeSpan = document.createElement('span');
  timeSpan.textContent = formatDate(new Date(session.modified));
  footer.appendChild(statusSpan);
  footer.appendChild(timeSpan);

  // Build the card DOM
  card.appendChild(header);
  entry.element.classList.add('visible', 'grid-mode');
  card.appendChild(entry.element);
  card.appendChild(footer);
  terminalsEl.appendChild(card);

  // Click header or footer to focus
  header.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    focusGridCard(sessionId);
  });
  // Double-click header to switch to full terminal view
  header.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    gridFocusedSessionId = sessionId;
    toggleGridView();
  });
  footer.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    focusGridCard(sessionId);
  });

  // Clicking/focusing the terminal area also selects the card
  entry.element.addEventListener('focusin', () => {
    if (gridViewActive && gridFocusedSessionId !== sessionId) {
      focusGridCard(sessionId);
    }
  });

  gridCards.set(sessionId, card);
  // Set initial status from the single source of truth
  updateRunningIndicators();
  if (gridViewActive && render) renderGridGroups();
}

function unwrapGridCards() {
  for (const [sid, card] of gridCards) {
    const entry = openSessions.get(sid);
    if (entry) {
      entry.element.classList.remove('grid-mode', 'visible');
      // Move the terminal container back to the top of #terminals
      terminalsEl.appendChild(entry.element);
    }
    card.remove();
  }
  gridCards.clear();
  gridRenderedGroups.clear();
  terminalsEl.querySelectorAll('.grid-group').forEach(el => el.remove());
}

// Which group a session is shown under in the grid, as { key, label }.
function gridGroupOf(sessionId) {
  const entry = openSessions.get(sessionId);
  const session = sessionMap.get(sessionId) || (entry && entry.session) || { sessionId };
  const p = session.projectPath || '';
  switch (gridGroupMode) {
    case 'none':
      return { key: 'all', label: '' };
    case 'status': {
      const status = statusOfSession(session);
      return { key: status, label: STATUS_GROUPS.find(s => s.id === status)?.label || status };
    }
    case 'repo': {
      if (isChatFolder(p)) return { key: 'chats', label: 'Chats' };
      const info = repoInfoByPath.get(p);
      return info
        ? { key: `r:${info.owner}/${info.name}`.toLowerCase(), label: info.name }
        : { key: 'd:' + p, label: p ? folderBaseName(p) : 'Other' };
    }
    case 'customer': {
      if (isChatFolder(p)) return { key: 'chats', label: 'Chats' };
      const name = customerFor([repoNameFor(p), folderBaseName(p)], customerMapping);
      return { key: 'c:' + name.toLowerCase(), label: name };
    }
    default:
      return { key: 'f:' + p, label: p ? shortProjectPath(p) : 'Other' };
  }
}

// The cards in sidebar order; cards the sidebar does not show go last.
function gridSessionOrder() {
  const ids = [];
  for (const item of sidebarContent.querySelectorAll('.session-item[data-session-id]')) {
    const sid = item.dataset.sessionId;
    if (gridCards.has(sid) && !ids.includes(sid)) ids.push(sid);
  }
  for (const sid of gridCards.keys()) if (!ids.includes(sid)) ids.push(sid);
  return ids;
}

// Put every card in its group section, in order. Moving a card's DOM blurs a
// terminal inside it, so focus goes back to where it was.
function renderGridGroups() {
  if (!gridViewActive) return;
  const focusedCard = document.activeElement && document.activeElement.closest?.('.grid-card');
  const fixedOrder = gridGroupMode === 'status' ? STATUS_GROUPS.map(s => s.id) : null;
  const groups = bucketGridSessions(gridSessionOrder(), gridGroupOf, fixedOrder);

  const old = [...terminalsEl.querySelectorAll('.grid-group')];
  gridRenderedGroups = new Map();
  for (const group of groups) {
    const section = document.createElement('section');
    section.className = 'grid-group';
    section.dataset.groupKey = group.key;
    if (gridGroupMode !== 'none') {
      const heading = document.createElement('div');
      heading.className = 'grid-project-heading';
      heading.textContent = group.label;
      const count = document.createElement('span');
      count.className = 'grid-group-count';
      count.textContent = String(group.ids.length);
      heading.appendChild(count);
      section.appendChild(heading);
    }
    const body = document.createElement('div');
    body.className = 'grid-group-body';
    for (const sid of group.ids) {
      body.appendChild(gridCards.get(sid));
      gridRenderedGroups.set(sid, group.key);
    }
    section.appendChild(body);
    terminalsEl.appendChild(section);
  }
  old.forEach(el => el.remove());
  layoutGridGroups();

  if (focusedCard) {
    const entry = openSessions.get(focusedCard.dataset.sessionId);
    if (entry) entry.terminal.focus();
  }
}

// Size each group so its cards fill the visible grid: a lone session takes
// all of it, two split it, and past the minimum card size the grid scrolls.
function layoutGridGroups() {
  // Hidden (another view in front): measuring now would size every card at
  // the minimum. The resize observer calls back once the grid shows again.
  if (!gridViewActive || !terminalsEl.clientWidth) return;
  const style = getComputedStyle(terminalsEl);
  const height = terminalsEl.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const gap = parseFloat(style.rowGap) || 14;
  for (const section of terminalsEl.querySelectorAll('.grid-group')) {
    const body = section.querySelector('.grid-group-body');
    const heading = section.querySelector('.grid-project-heading');
    const count = body.children.length;
    const available = height - (heading ? heading.offsetHeight + gap : 0);
    const { cols, cardWidth, cardHeight } = gridGroupSize({ count, width: body.clientWidth, height: available, layout: gridLayoutMode, gap });
    body.style.gridTemplateColumns = cardWidth ? `repeat(${cols}, ${cardWidth}px)` : `repeat(${cols}, minmax(0, 1fr))`;
    body.style.gridAutoRows = `${cardHeight}px`;
    body.classList.toggle('grid-group-body--scroll-x', !!cardWidth);
  }
  for (const sid of gridCards.keys()) {
    const entry = openSessions.get(sid);
    if (entry) fitAndScroll(entry);
  }
}

// Status grouping moves cards when a session's state changes. Coalesced, and
// only a session that changed group re-renders.
let gridRegroupTimer = null;
function onGridStatusChanged() {
  if (!gridViewActive || gridGroupMode !== 'status' || gridRegroupTimer) return;
  gridRegroupTimer = setTimeout(() => {
    gridRegroupTimer = null;
    for (const [sid, key] of gridRenderedGroups) {
      if (gridCards.has(sid) && gridGroupOf(sid).key !== key) { renderGridGroups(); return; }
    }
  }, 300);
}

function setGridGroupMode(mode) {
  if (!isGridGroupMode(mode) || mode === gridGroupMode) return;
  gridGroupMode = mode;
  try { localStorage.setItem(GRID_GROUP_MODE_KEY, mode); } catch {}
  updateGridControls();
  renderGridGroups();
}

function setGridLayout(layout) {
  if (!isGridLayout(layout) || layout === gridLayoutMode) return;
  gridLayoutMode = layout;
  try { localStorage.setItem(GRID_LAYOUT_KEY, layout); } catch {}
  updateGridControls();
  layoutGridGroups();
}

const GRID_LAYOUT_ICONS = {
  auto: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  columns: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M12 3v18"/>',
  rows: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 12h18"/>',
};

// The "Group by" and layout controls in the grid header, built once.
function initGridControls() {
  const header = document.getElementById('grid-viewer-header');
  if (!header || document.getElementById('grid-controls')) return;
  const controls = document.createElement('div');
  controls.id = 'grid-controls';

  const groupBtn = document.createElement('button');
  groupBtn.id = 'grid-group-btn';
  groupBtn.type = 'button';
  groupBtn.setAttribute('aria-haspopup', 'menu');
  groupBtn.addEventListener('click', () => {
    const rect = groupBtn.getBoundingClientRect();
    showContextMenu([
      { head: 'Group sessions by' },
      ...GRID_GROUP_MODES.map(m => ({
        label: m.label,
        icon: m.id === gridGroupMode ? PICONS.check(14) : '',
        onClick: () => setGridGroupMode(m.id),
      })),
    ], { x: rect.left, y: rect.bottom + 4 });
  });
  controls.appendChild(groupBtn);

  const layouts = document.createElement('div');
  layouts.className = 'grid-layout-toggle';
  layouts.setAttribute('role', 'group');
  layouts.setAttribute('aria-label', 'Layout');
  for (const l of GRID_LAYOUTS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.layout = l.id;
    btn.title = `${l.label}: ${l.title.toLowerCase()}`;
    btn.setAttribute('aria-label', l.label);
    btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GRID_LAYOUT_ICONS[l.id]}</svg>`;
    btn.addEventListener('click', () => setGridLayout(l.id));
    layouts.appendChild(btn);
  }
  controls.appendChild(layouts);
  header.insertBefore(controls, gridViewerCount);
  updateGridControls();
}

function updateGridControls() {
  const groupBtn = document.getElementById('grid-group-btn');
  if (groupBtn) {
    const label = GRID_GROUP_MODES.find(m => m.id === gridGroupMode)?.label || 'Folder';
    groupBtn.textContent = `Group: ${label}`;
    groupBtn.title = `Group sessions by: ${label}. Click to change`;
  }
  document.querySelectorAll('.grid-layout-toggle button').forEach(btn => {
    const on = btn.dataset.layout === gridLayoutMode;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function focusGridCard(sessionId) {
  gridFocusedSessionId = sessionId;
  setActiveSession(sessionId);
  clearNotifications(sessionId);
  // Update sidebar active highlight
  document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));
  const sidebarItem = document.querySelector(`.session-item[data-session-id="${sessionId}"]`);
  if (sidebarItem) sidebarItem.classList.add('active');
  // Update visual focus
  document.querySelectorAll('.grid-card').forEach(c => c.classList.remove('focused'));
  const card = gridCards.get(sessionId);
  if (card) {
    card.classList.add('focused');
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }
  const entry = openSessions.get(sessionId);
  if (entry) entry.terminal.focus();
}

function showGridView() {
  gridViewActive = true;
  if (typeof syncSessionChatView === 'function') syncSessionChatView();
  localStorage.setItem('gridViewActive', '1');
  placeholder.style.display = 'none';
  terminalHeader.style.display = 'none';

  // Hide other viewers but keep terminal-area visible
  planViewer.style.display = 'none';
  statsViewer.style.display = 'none';
  memoryViewer.style.display = 'none';
  settingsViewer.style.display = 'none';
  jsonlViewer.style.display = 'none';
  if (typeof jsonlSearch !== 'undefined') jsonlSearch?.close(false);
  terminalArea.style.display = '';

  // Switch #terminals to grid layout
  terminalsEl.classList.add('grid-layout');

  // Hide all terminals first, then wrap a card for every open session
  document.querySelectorAll('.terminal-container').forEach(el => el.classList.remove('visible'));
  for (const [sid, entry] of openSessions) {
    if (!entry.closed && !gridCards.has(sid)) wrapInGridCard(sid, { render: false });
  }
  initGridControls();
  renderGridGroups();
  const sessionIds = gridSessionOrder();

  // Show grid header bar with session count
  gridViewer.style.display = 'block';
  gridViewerCount.textContent = sessionIds.length + ' session' + (sessionIds.length !== 1 ? 's' : '');

  const btn = document.getElementById('grid-toggle-btn');
  if (btn) btn.classList.add('active');

  // Focus active or first (deferred so fitAndScroll's rAF runs first)
  requestAnimationFrame(() => {
    const toFocus = activeSessionId && sessionIds.includes(activeSessionId) ? activeSessionId : sessionIds[0];
    if (toFocus) focusGridCard(toFocus);
  });
}

// A card that goes away leaves its group short, or empty.
function removeGridCard(sessionId) {
  const card = gridCards.get(sessionId);
  if (!card) return;
  card.remove();
  gridCards.delete(sessionId);
  gridRenderedGroups.delete(sessionId);
  if (gridViewActive) renderGridGroups();
}

// initGridObservers is called from app.js after DOM refs are ready
function initGridObservers() {
  let frame = 0;
  new ResizeObserver(() => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; layoutGridGroups(); });
  }).observe(terminalsEl);
}

function hideGridView({ remember = true } = {}) {
  gridViewActive = false;
  if (typeof syncSessionChatView === 'function') queueMicrotask(syncSessionChatView);
  if (remember) localStorage.setItem('gridViewActive', '0');
  unwrapGridCards();
  terminalsEl.classList.remove('grid-layout');
  gridViewer.style.display = 'none';
  const btn = document.getElementById('grid-toggle-btn');
  if (btn) btn.classList.remove('active');
}

// The grid belongs to the Sessions tab. Other tabs (Projects shows a session
// in its own layout) set it aside and the Sessions tab brings it back.
function gridViewWanted() {
  return localStorage.getItem('gridViewActive') === '1';
}

function setGridAsideForTab() {
  if (gridViewActive) hideGridView({ remember: false });
}

function toggleGridView() {
  if (!gridViewActive && activeTab !== 'sessions') {
    localStorage.setItem('gridViewActive', '1');
    document.querySelector('.sidebar-tab[data-tab="sessions"]')?.click();
    return;
  }
  if (gridViewActive) {
    const restoreId = gridFocusedSessionId || activeSessionId;
    hideGridView();
    gridFocusedSessionId = null;
    if (restoreId && openSessions.has(restoreId)) {
      showSession(restoreId);
    } else {
      placeholder.style.display = '';
    }
  } else {
    terminalHeader.style.display = 'none';
    showGridView();
  }
}

// --- Session navigation (Cmd+Shift+[/], Cmd+Arrow) ---

// The session rows in the order the user sees them. In the Projects tab that
// is the project's own list; following the Sessions sidebar from there jumped
// between projects in an order nobody could see.
function sessionNavRows() {
  if (activeTab === 'projects' && !gridViewActive) {
    const list = projectsUi.working ? projectPanes : projectViewer;
    return list.querySelectorAll('.pane-session[data-session-id], .tcard-session[data-session-id]');
  }
  return sidebarContent.querySelectorAll('.session-item[data-session-id]');
}

// Returns ordered list of open (non-closed) session IDs matching the visible list.
function getOrderedOpenSessionIds() {
  // In the grid, the order the cards are in on screen.
  if (gridViewActive) return [...terminalsEl.querySelectorAll('.grid-card')].map(c => c.dataset.sessionId);
  const ids = [];
  for (const item of sessionNavRows()) {
    const sid = item.dataset.sessionId;
    const entry = openSessions.get(sid);
    if (entry && !entry.closed && !ids.includes(sid)) ids.push(sid);
  }
  return ids;
}

function navigateSession(direction) {
  const ids = getOrderedOpenSessionIds();
  const current = gridViewActive ? gridFocusedSessionId : activeSessionId;
  const idx = ids.indexOf(current);
  let next;
  if (idx === -1) {
    next = ids[0];
  } else {
    next = ids[(idx + direction + ids.length) % ids.length];
  }
  if (ids.length === 0 || !next) return;
  if (gridViewActive) {
    focusGridCard(next);
  } else {
    showSession(next);
  }
}

// Navigate the grid in 2D by visual position using bounding rects.
// Project headings break the simple index math, so we use actual screen positions.
function navigateGrid(direction) {
  if (!gridViewActive) return;
  const cards = [...terminalsEl.querySelectorAll('.grid-card')];
  if (cards.length === 0) return;
  const currentCard = gridCards.get(gridFocusedSessionId || activeSessionId);
  if (!currentCard || !cards.includes(currentCard)) {
    for (const [sid, card] of gridCards) {
      if (card === cards[0]) { focusGridCard(sid); return; }
    }
    return;
  }
  const cur = currentCard.getBoundingClientRect();
  const curCx = cur.left + cur.width / 2;
  const curCy = cur.top + cur.height / 2;
  let best = null;
  let bestDist = Infinity;
  for (const card of cards) {
    if (card === currentCard) continue;
    const r = card.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    // Filter by direction
    const dx = cx - curCx;
    const dy = cy - curCy;
    let valid = false;
    switch (direction) {
      case 'left':  valid = dx < -10; break;
      case 'right': valid = dx > 10; break;
      case 'up':    valid = dy < -10; break;
      case 'down':  valid = dy > 10; break;
    }
    if (!valid) continue;
    // For left/right prefer same row (small dy), for up/down prefer same column (small dx)
    let dist;
    if (direction === 'left' || direction === 'right') {
      dist = Math.abs(dy) * 3 + Math.abs(dx);
    } else {
      dist = Math.abs(dx) * 3 + Math.abs(dy);
    }
    if (dist < bestDist) {
      bestDist = dist;
      best = card;
    }
  }
  if (!best) return;
  for (const [sid, card] of gridCards) {
    if (card === best) { focusGridCard(sid); return; }
  }
}

// Cmd+Left/Right (Ctrl+Left/Right off the Mac) moves the cursor to the line
// start or end, or by word, in text fields, editors and terminals.
function isLineJumpKey(e) {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  return mod && !e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight');
}

// Text fields and editors (CodeMirror is contenteditable) keep Cmd+Arrow for
// moving the cursor, so session navigation leaves those keys to them.
function isTextEditingTarget(el) {
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

// Returns true if the key combo is a session nav shortcut (used by xterm to block without acting)
function isSessionNavKey(e) {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod || e.altKey) return false;
  if (e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) return true;
  if (!e.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return true;
  return false;
}

// In a tab with a session beside its page, the page's own list (session-context.js); else the sessions.
function stepOrNavigate(dir) {
  if (typeof stepSplitEntity === 'function' && stepSplitEntity(dir)) return;
  navigateSession(dir);
}

function handleSessionNavKey(e) {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod || e.altKey) return false;

  // Cmd+Shift+[ or Cmd+Shift+] — prev/next session
  // On macOS, Shift changes e.key to { / }, so check code for reliable matching
  if (e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
    e.preventDefault();
    if (e.type === 'keydown') stepOrNavigate(e.code === 'BracketLeft' ? -1 : 1);
    return true;
  }

  // Cmd+Arrow — in grid view: 2D grid navigation; in single view: left/right cycle sessions
  if (!e.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    if (e.type === 'keydown') {
      if (gridViewActive) {
        const dirMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
        navigateGrid(dirMap[e.key]);
      } else {
        const dir = (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1;
        stepOrNavigate(dir);
      }
    }
    return true;
  }

  return false;
}
