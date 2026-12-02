// --- Back and forward between places, with the mouse's side buttons ---
// Every place you look at (a session, a PR, a ticket, an alert, a project) is
// remembered in order, like a browser's history: the back button goes to the
// one before, forward returns. A place is noticed shortly after a click or a
// key, so whatever opened it (a crumb, a row, a link) needs no hook of its own.
// Depends on: session-context.js (sessionPlaceHere), app.js (activeTab,
// activeSessionId, showSession, openSession, openSessions, sessionMap, terminalArea),
// sidebar.js (isSessionRunning).

const NAV_HISTORY_MAX = 100;

/** The list of places and where you are in it; pure, for the tests. */
class NavHistory {
  constructor(max = NAV_HISTORY_MAX) { this.max = max; this.places = []; this.at = -1; }
  get current() { return this.places[this.at] || null; }
  /** You are somewhere: a new place drops the forward ones, the same place is kept once. */
  visit(place) {
    if (!place || place.key === this.current?.key) return false;
    // A bare tab is only the way in: the place picked in it takes its spot.
    if (this.current?.passing && this.current.tab === place.tab) { this.places[this.at] = place; this.places = this.places.slice(0, this.at + 1); return true; }
    this.places = this.places.slice(0, this.at + 1);
    this.places.push(place);
    if (this.places.length > this.max) this.places.shift();
    this.at = this.places.length - 1;
    return true;
  }
  /** Where going back or forward really landed, in place of the step's place, keeping the ones ahead. */
  settle(place) {
    if (place && this.current && place.key !== this.current.key) this.places[this.at] = place;
  }
  /** The place one step back (-1) or forward (1) that `usable` accepts, skipping the ones it does not; null at the end. */
  step(dir, usable = () => true) {
    for (let i = this.at + dir; i >= 0 && i < this.places.length; i += dir) {
      if (usable(this.places[i])) { this.at = i; return this.places[i]; }
    }
    return null;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { NavHistory };
} else {
  const navHistory = new NavHistory();
  let navRestoring = false;
  let navTimer = null;

  /** Where you are: a session on screen on its own, else the tab's own place, else the tab. */
  const navPlaceHere = () => {
    const sessionAlone = activeSessionId && terminalArea.style.display !== 'none' && !!terminalArea.offsetParent
      && !(typeof sessionSplitActive === 'function' && sessionSplitActive());
    if (sessionAlone) {
      const id = activeSessionId;
      const tab = activeTab;
      return {
        key: `session|${id}`, tab,
        // Only a session still running: going back never starts one again.
        // Not an archived one either: opening that asks first.
        usable: () => (isSessionRunning(id) || (openSessions.has(id) && !openSessions.get(id).closed)) && !sessionMap.get(id)?.archived,
        restore: () => {
          const tabBtn = document.querySelector(`.sidebar-tab[data-tab="${tab}"]`);
          if (tabBtn && activeTab !== tab) tabBtn.click();
          // A running session not attached in this window yet (after a reload) is attached, not started.
          if (openSessions.has(id)) showSession(id);
          else if (sessionMap.has(id)) openSession(sessionMap.get(id));
        },
      };
    }
    const place = typeof sessionPlaceHere === 'function' ? sessionPlaceHere() : null;
    if (place?.key) return place;
    const tab = activeTab;
    return { key: `tab|${tab}`, tab, passing: true, restore: () => document.querySelector(`.sidebar-tab[data-tab="${tab}"]`)?.click() };
  };

  const noteNavPlace = () => {
    if (navRestoring) return;
    try { navHistory.visit(navPlaceHere()); } catch {}
  };

  // After a click or key, once what it opened has drawn; and now and then for
  // what opens by itself (a notification, a session that starts).
  const noteSoon = () => { clearTimeout(navTimer); navTimer = setTimeout(noteNavPlace, 400); };
  document.addEventListener('click', noteSoon, true);
  document.addEventListener('keyup', noteSoon, true);
  setInterval(noteNavPlace, 2000);

  const navGo = (dir) => {
    noteNavPlace();
    const place = navHistory.step(dir, p => !p.usable || p.usable());
    if (!place) return;
    navRestoring = true;
    try { place.restore(); } catch (err) { console.error('[nav] could not go back', err); }
    // What the restore opened may draw a moment later: notice it only then, as the place it is.
    setTimeout(() => {
      navRestoring = false;
      try { navHistory.settle(navPlaceHere()); } catch {}
    }, 600);
  };

  // The mouse's back (3) and forward (4) buttons; mousedown is swallowed so nothing else reacts.
  window.addEventListener('mousedown', (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); }, true);
  window.addEventListener('mouseup', (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    e.stopPropagation();
    window.api.logNavInput?.(`${e.button === 3 ? 'back' : 'forward'} by mouse button ${e.button}`);
    navGo(e.button === 3 ? -1 : 1);
  }, true);

  // Cmd+[ and Cmd+] (Ctrl elsewhere), as a browser has them; what Logi Options+
  // sends for a mouse's back and forward. Not in an editor, where they indent.
  window.addEventListener('keydown', (e) => {
    const mod = navigator.platform.startsWith('Mac') ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.shiftKey || e.altKey || (e.code !== 'BracketLeft' && e.code !== 'BracketRight')) return;
    if (e.target?.closest?.('.cm-editor')) return;
    e.preventDefault();
    e.stopPropagation();
    window.api.logNavInput?.(`${e.code === 'BracketLeft' ? 'back' : 'forward'} by keys`);
    navGo(e.code === 'BracketLeft' ? -1 : 1);
  }, true);

  // A swipe or a mouse button that main hears (Electron's swipe and app-command).
  window.api.onNavStep?.((dir) => navGo(dir < 0 ? -1 : 1));

  window.navBack = () => navGo(-1);
  window.navForward = () => navGo(1);
  window.navHistory = navHistory;
}
