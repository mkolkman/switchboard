// --- App-wide keyboard shortcuts, with an overview and a Go to box ---
// Cmd+K opens Go to (sessions, pull requests and issues, support tickets),
// Cmd+/ the overview of every shortcut, Cmd+1..9 switch tabs, Shift+Cmd+F
// focuses the tab's filter, Cmd+I the message box, Shift+Cmd+[ and ] step
// through the tab's list, Shift+Cmd+T replies in a thread in the chat view.
// Older shortcuts live where they always did (app.js, sidebar-keyboard.js,
// grid-view.js, nav-history.js); SHORTCUTS lists them all for the overview.
// Hints: the overview, a Shortcuts button in the sidebar footer, tooltips, and
// the badges kbd-hints.js shows while Cmd is held.
// Depends on: kbd-hints.js (kbdLabel, kbdHtml, kbdTitle), utils.js (escapeHtml,
// fuzzyMatch), app.js (activeTab, cachedProjects, openSession, sidebarTabLayout,
// searchInput), github-view.js (githubViewAllItems, githubItemKey,
// openGithubViewItem, githubViewState, loadGithubView), helpscout-view.js
// (helpscoutViewState, openHelpscoutConversation), chat-view.js
// (isChatMode, focusChatComposer, replyInThreadToLatest), projects-view.js
// (sessionTitle), session-groups.js (folderBaseName).

(function (root) {
  /** Every shortcut, by where it applies, for the overview (Cmd+/). */
  const SHORTCUTS = [
    { group: 'Everywhere', items: [
      ['mod+k', 'Go to a session, pull request, issue or ticket'],
      ['mod+slash', 'Show these shortcuts'],
      ['mod+1 / mod+9', 'Switch to the first … ninth tab in the bar'],
      ['mod+shift+f', 'Focus the filter or search of this tab'],
      ['mod+i', 'Focus the message box: chat, support reply, or the terminal'],
      ['mod+shift+[ / mod+shift+]', 'Previous or next session, pull request or ticket in the list'],
      ['mod+[ / mod+]', 'Back or forward to where you were'],
      ['mod+n', 'New quick session in the folder set in Settings; without one, pick a folder or a chat'],
      ['mod+a', 'New session: pick a folder or a chat'],
    ] },
    { group: 'Sessions', items: [
      ['mod+shift+c', 'Show the session as terminal or chat'],
      ['mod+e', 'Archive the open session'],
      ['mod+l', 'Move into the session list (arrows or J/K, Enter, E archive, R rename)'],
      ['mod+up / mod+down', 'Previous or next session'],
      ['mod+shift+g', 'Grid of all running sessions'],
      ['mod+shift+u', 'Up next: a stack of the sessions that need you'],
      ['mod+j / mod+shift+j', 'Up next: the next session in the stack, or back'],
      ['mod+shift+p', 'Park the session: put it aside until you unpark it'],
      ['alt+1', 'Send the first quick send to the session (Alt+2 to Alt+0: the next ones)'],
      ['mod+shift+e', 'Archive the session: stop and archive it, with 8 seconds to Undo'],
      ['mod+f', 'Search in the terminal'],
    ] },
    { group: 'Chat view', items: [
      ['enter', 'Send the message'],
      ['shift+enter', 'New line'],
      ['mod+shift+t', 'Reply in a thread on Claude\'s latest reply'],
      ['esc', 'Close the thread'],
    ] },
    { group: 'GitHub', items: [
      ['mod+shift+x', 'Close the open issue as completed, or reopen it'],
    ] },
    { group: 'Hints', items: [
      ['mod', 'Hold ⌘ for a moment to see the shortcut on buttons and tabs'],
    ] },
  ];

  /**
   * Go to matches for a query over { kind, title, sub, number, ... } items:
   * "#123" or a bare number matches that number, other text every word in the
   * title or subtitle (fuzzy on the title as a fallback). Best first, at most `limit`.
   */
  function goToMatches(items, query, { limit = 40, fuzzy = null } = {}) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return items.slice(0, limit);
    const num = q.match(/^#?(\d+)$/);
    const words = q.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const it of items) {
      const hay = `${it.title || ''} ${it.sub || ''} ${it.number ? '#' + it.number : ''}`.toLowerCase();
      let score = null;
      if (num) {
        if (String(it.number || '') === num[1]) score = 1000;
        else if (hay.includes(num[1])) score = 10;
      } else if (words.every(w => hay.includes(w))) {
        score = 100 + (String(it.title || '').toLowerCase().startsWith(words[0]) ? 50 : 0);
      } else if (fuzzy) {
        const m = fuzzy(q, it.title || '');
        if (m) score = Math.min(90, m.score);
      }
      if (score !== null) scored.push({ it, score });
    }
    scored.sort((a, b) => b.score - a.score || (b.it.when || 0) - (a.it.when || 0));
    return scored.slice(0, limit).map(s => s.it);
  }

  const api = { SHORTCUTS, goToMatches };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  Object.assign(root, api);

  const isMac = /Mac/i.test(navigator.platform || '');
  const modDown = (e) => (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
  const inEditor = (el) => !!el?.closest?.('.cm-editor');

  // --- Overview (Cmd+/) ---

  function showShortcutsOverview() {
    if (document.querySelector('.sc-overlay')) { closeOverlay(); return; }
    const overlay = document.createElement('div');
    overlay.className = 'sc-overlay';
    overlay.innerHTML = `<div class="sc-panel" role="dialog" aria-label="Keyboard shortcuts">
      <div class="sc-head"><span>Keyboard shortcuts</span><span class="ws-flex"></span>${kbdHtml('esc', 'kbd--quiet')}</div>
      <div class="sc-cols">${SHORTCUTS.map(g => `<div class="sc-group"><div class="sc-group-h">${escapeHtml(g.group)}</div>
        ${g.items.map(([combo, what]) => `<div class="sc-row"><span class="sc-keys">${combo === 'mod' ? kbdHtml('mod') : combo.split(' / ').map(c => kbdHtml(c)).join('<span class="sc-or">/</span>')}</span><span class="sc-what">${escapeHtml(what)}</span></div>`).join('')}
      </div>`).join('')}</div>
    </div>`;
    overlay.onclick = (e) => { if (e.target === overlay) closeOverlay(); };
    document.body.appendChild(overlay);
  }

  function closeOverlay() {
    document.querySelectorAll('.sc-overlay').forEach(o => o.remove());
  }

  // --- Go to (Cmd+K) ---

  function goToItems() {
    const out = [];
    const projects = typeof cachedProjects !== 'undefined' ? cachedProjects : [];
    for (const p of projects) for (const s of p.sessions || []) {
      if (s.archived) continue;
      out.push({ kind: 'Session', title: sessionTitle(s), sub: folderBaseName(s.projectPath), when: Date.parse(s.modified) || 0,
        go: () => openGoToSession(s) });
    }
    if (typeof githubViewAllItems === 'function') {
      for (const item of githubViewAllItems()) {
        const isPr = (item.pullRequests || []).length > 0;
        out.push({ kind: isPr ? 'PR' : 'Issue', title: item.title, sub: item.repo, number: item.number, when: Date.parse(item.updatedAt) || 0,
          go: () => { switchTab('github'); openGithubViewItem(githubItemKey(item), null); } });
      }
    }
    const convs = typeof helpscoutViewState !== 'undefined' ? helpscoutViewState.inbox?.conversations || [] : [];
    for (const c of convs) {
      out.push({ kind: 'Ticket', title: c.subject, sub: c.customer?.name || c.customer?.email || '', number: c.number, when: Date.parse(c.updatedAt || c.userUpdatedAt) || 0,
        go: () => { switchTab('helpscout'); openHelpscoutConversation(c.id); } });
    }
    return out;
  }

  async function openGoToSession(session) {
    switchTab('sessions');
    await openSession(session);
  }

  function showGoTo() {
    if (document.querySelector('.sc-overlay')) closeOverlay();
    // The lists of other tabs fill in once read; start that now when it never was.
    if (typeof githubViewState !== 'undefined' && !githubViewState.fetchedAt && !githubViewState.loading && typeof loadGithubView === 'function') {
      loadGithubView({ quiet: true })?.then?.(() => paint());
    }
    const overlay = document.createElement('div');
    overlay.className = 'sc-overlay sc-overlay--goto';
    overlay.innerHTML = `<div class="sc-panel sc-goto" role="dialog" aria-label="Go to">
      <input type="text" class="sc-goto-input" placeholder="Go to a session, PR, issue or ticket: words or #number" spellcheck="false">
      <div class="sc-goto-list"></div>
      <div class="sc-goto-foot">${kbdHtml('up')} ${kbdHtml('down')} move · ${kbdHtml('enter')} open · ${kbdHtml('esc')} close</div>
    </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('.sc-goto-input');
    const list = overlay.querySelector('.sc-goto-list');
    let matches = [];
    let at = 0;
    function paint() {
      matches = goToMatches(goToItems(), input.value, { fuzzy: typeof fuzzyMatch === 'function' ? fuzzyMatch : null });
      at = Math.min(at, Math.max(0, matches.length - 1));
      list.innerHTML = matches.map((m, i) => `<div class="sc-goto-row${i === at ? ' on' : ''}" data-i="${i}">
        <span class="sc-kind sc-kind--${m.kind.toLowerCase()}">${m.kind}</span>
        <span class="sc-goto-title">${m.number ? `<span class="sc-num">#${m.number}</span> ` : ''}${escapeHtml(m.title || '')}</span>
        <span class="sc-goto-sub">${escapeHtml(m.sub || '')}</span></div>`).join('') || '<div class="sc-goto-empty">Nothing found.</div>';
      list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
      list.querySelectorAll('.sc-goto-row').forEach(r => { r.onclick = () => choose(Number(r.dataset.i)); });
    }
    function choose(i) {
      const m = matches[i];
      overlay.remove();
      if (m) m.go();
    }
    input.oninput = () => { at = 0; paint(); };
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, Math.min(matches.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); paint(); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(at); }
      else if (e.key === 'Escape') { e.preventDefault(); overlay.remove(); }
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    paint();
    input.focus();
  }

  // --- Tabs, filters, message boxes, lists ---

  function shownTabs() {
    return [...document.querySelectorAll('#sidebar-tabs .sidebar-tab[data-tab]')].filter(b => b.style.display !== 'none');
  }

  function switchTab(name) {
    const btn = document.querySelector(`.sidebar-tab[data-tab="${name}"]`);
    if (btn && activeTab !== name) btn.click();
  }

  function focusFilter() {
    const field = {
      github: '#ghv-search',
      helpscout: '#hsv-search',
    }[activeTab];
    const el = field ? document.querySelector(field) : (searchInput.offsetParent ? searchInput : null);
    if (!el) return false;
    el.focus();
    el.select?.();
    return true;
  }

  function focusMessageBox() {
    if (activeTab === 'helpscout') {
      const ta = document.getElementById('hsv-compose');
      if (ta) { ta.focus(); return true; }
    }
    if (typeof isChatMode === 'function' && isChatMode() && document.getElementById('session-chat')?.offsetParent) return focusChatComposer('main');
    const entry = activeSessionId && openSessions.get(activeSessionId);
    if (entry && !entry.closed && entry.element.offsetParent) { entry.terminal.focus(); return true; }
    return false;
  }

  /** Previous or next row of the GitHub or Support list. */
  function stepTabList(dir) {
    const container = document.getElementById(activeTab === 'github' ? 'github-content' : 'helpscout-content');
    if (!container) return false;
    const rows = [...container.querySelectorAll('.ghv-row')].filter(r => r.offsetParent);
    if (!rows.length) return false;
    const at = rows.findIndex(r => r.classList.contains('selected'));
    const next = rows[at === -1 ? 0 : Math.max(0, Math.min(rows.length - 1, at + dir))];
    next.click();
    next.scrollIntoView({ block: 'nearest' });
    return true;
  }

  // --- The keys ---

  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !modDown(e) || e.altKey) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); e._handled = true; };
    const code = e.code;
    if (!e.shiftKey && code === 'KeyK') { stop(); showGoTo(); return; }
    if (!e.shiftKey && code === 'Slash' && !inEditor(e.target)) { stop(); showShortcutsOverview(); return; }
    if (!e.shiftKey && /^Digit[1-9]$/.test(code)) {
      const tab = shownTabs()[Number(code.slice(5)) - 1];
      if (tab) { stop(); tab.click(); }
      return;
    }
    if (e.shiftKey && code === 'KeyF') { if (focusFilter()) stop(); return; }
    if (!e.shiftKey && code === 'KeyI' && !inEditor(e.target)) { if (focusMessageBox()) stop(); return; }
    if (e.shiftKey && code === 'KeyX' && typeof activeTab !== 'undefined' && activeTab === 'github' && typeof setGithubPanelIssueState === 'function') {
      stop(); setGithubPanelIssueState(GITHUB_VIEW_PROJECT, 'toggle'); return;
    }
    if (e.shiftKey && code === 'KeyT' && typeof isChatMode === 'function' && isChatMode() && document.getElementById('session-chat')?.offsetParent) {
      stop(); replyInThreadToLatest(); return;
    }
    if (e.shiftKey && (code === 'BracketLeft' || code === 'BracketRight') && (activeTab === 'github' || activeTab === 'helpscout')) {
      if (stepTabList(code === 'BracketLeft' ? -1 : 1)) stop();
    }
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.querySelector('.sc-overlay:not(.sc-overlay--goto)')) { e.preventDefault(); closeOverlay(); }
  }, true);

  // --- Hints ---

  /** ⌘1…⌘9 on the tab buttons, for their tooltips and the held-⌘ badges. */
  function paintTabHints() {
    shownTabs().forEach((btn, i) => {
      if (i > 8) return;
      const combo = `mod+${i + 1}`;
      btn.setAttribute('data-kbd', kbdLabel(combo));
      const base = btn.dataset.baseTitle || btn.title;
      btn.dataset.baseTitle = base;
      btn.title = kbdTitle(base, combo);
    });
  }

  function installFooterButton() {
    const footer = document.getElementById('sidebar-footer-status');
    if (!footer || document.getElementById('sc-footer-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'sc-footer-btn';
    btn.title = kbdTitle('Keyboard shortcuts', 'mod+slash');
    btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg>${kbdHtml('mod+slash', 'kbd--quiet')}`;
    btn.onclick = showShortcutsOverview;
    footer.appendChild(btn);
  }

  root.showShortcutsOverview = showShortcutsOverview;
  root.showGoTo = showGoTo;
  root.paintTabHints = paintTabHints;
  window.addEventListener('DOMContentLoaded', () => { installFooterButton(); paintTabHints(); });
  if (document.readyState !== 'loading') { installFooterButton(); paintTabHints(); }
})(typeof window !== 'undefined' ? window : globalThis);
