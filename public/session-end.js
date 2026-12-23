// --- End a session, with Undo ---
// Ending a session (stop it and archive it, as end_session does) waits 8 seconds
// behind a toast, "Archived <title> · Undo". Nothing has happened to the session
// until the time is up, so Undo only has to cancel the wait. Up next drops the
// card at once (the session counts as put aside while it waits) and Undo brings
// it back on top. Depends on: app.js (sessionMap), projects-view.js
// (toggleArchiveSession), up-next.js (optional: upNextOn, upNextBring, upNextMoveOn).

(function (root) {
  const END_HOLD_MS = 8000;

  /**
   * The wait itself, apart from the page: `begin` starts it, `undo` cancels it,
   * and `finish` runs when it runs out. `onChange` hears about every change.
   */
  function createEndHold({ hold = END_HOLD_MS, setTimer = setTimeout, clearTimer = clearTimeout, finish, onChange = () => {} } = {}) {
    const timers = new Map();
    return {
      begin(id) {
        if (timers.has(id)) return false;
        timers.set(id, setTimer(() => { timers.delete(id); try { finish(id); } finally { onChange(id, 'done'); } }, hold));
        onChange(id, 'begin');
        return true;
      },
      undo(id) {
        if (!timers.has(id)) return false;
        clearTimer(timers.get(id));
        timers.delete(id);
        onChange(id, 'undo');
        return true;
      },
      pending: (id) => timers.has(id),
      ids: () => new Set(timers.keys()),
    };
  }

  const api = { createEndHold, END_HOLD_MS };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  Object.assign(root, { createEndHold, END_HOLD_MS });

  let toastsEl = null;
  const toasts = new Map(); // session id → its toast element

  function toastHost() {
    if (toastsEl) return toastsEl;
    toastsEl = document.createElement('div');
    toastsEl.id = 'end-toasts';
    document.body.appendChild(toastsEl);
    return toastsEl;
  }

  function showEndToast(id) {
    const session = sessionMap.get(id);
    const el = document.createElement('div');
    el.className = 'end-toast';
    el.innerHTML = `<span class="end-toast-t">Archived <b>${escapeHtml(session ? sessionTitle(session) : 'session')}</b></span><button type="button" class="end-toast-undo">Undo</button>`;
    el.querySelector('button').onclick = () => undoEndSession(id);
    toastHost().appendChild(el);
    toasts.set(id, el);
  }

  function dropEndToast(id) {
    toasts.get(id)?.remove();
    toasts.delete(id);
  }

  const hold = createEndHold({
    finish: (id) => {
      const session = sessionMap.get(id);
      // toggleArchiveSession stops a running session before archiving it.
      if (session && !session.archived) Promise.resolve(toggleArchiveSession(session)).catch(() => {});
    },
    onChange: (id, what) => {
      if (what === 'begin') showEndToast(id);
      else dropEndToast(id);
      if (typeof onUpNextEnding === 'function') onUpNextEnding(id, what);
    },
  });

  /** End a session: gone from Up next now, stopped and archived after the wait unless it is undone. */
  root.endSession = function (id) {
    const session = sessionMap.get(id);
    if (!session || session.archived) return false;
    return hold.begin(id);
  };
  root.undoEndSession = (id) => hold.undo(id);
  /** The sessions waiting to end, so a list can leave them out. */
  root.endingSessionIds = () => hold.ids();
})(typeof window !== 'undefined' ? window : globalThis);
