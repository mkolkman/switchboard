// --- Automatic sessions stop and archive themselves when done ---
// A session started without the user (PR auto-fix, a scheduled task: the
// sidebar's "Automatic" section) is done once its turn has ended and it has
// stayed idle for a while, without asking for the user. Then it is stopped and
// archived, so it neither keeps a process running nor clutters the list. A
// session the user opened on screen became theirs and is left alone, as is
// one that needs them.
// Depends on: app.js (sessionMap, sessionBusyState, attentionSessions,
// activeSessionId), projects-view.js
// (toggleArchiveSession), sidebar.js (isAutoStartedSession).

(function (root) {
  const AUTO_DONE_AFTER_MS = 2 * 60 * 1000;

  /** Whether an automatic session is done and can be stopped and archived. */
  function autoSessionDone({ session, busy, needsYou, adopted, idleSince, now }) {
    if (!session || session.archived || !(session.autoStart || session.scheduleId)) return false;
    // Whether its process still runs doesn't matter: archiving stops it if so.
  if (busy || needsYou || adopted) return false;
    return Number.isFinite(idleSince) && now - idleSince >= AUTO_DONE_AFTER_MS;
  }

  const api = { autoSessionDone, AUTO_DONE_AFTER_MS };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  Object.assign(root, api);

  const idleSince = new Map(); // sessionId → when its last turn ended
  const timers = new Map();
  const adopted = new Set();   // opened on screen by the user: theirs now

  function check(id) {
    timers.delete(id);
    const session = sessionMap.get(id);
    const done = autoSessionDone({
      session,
      busy: sessionBusyState.get(id) === true,
      needsYou: attentionSessions.has(id),
      adopted: adopted.has(id) || id === activeSessionId,
      idleSince: idleSince.get(id),
      now: Date.now(),
    });
    if (!done) return;
    idleSince.delete(id);
    // toggleArchiveSession stops a running session before archiving it.
    toggleArchiveSession(session).catch?.(() => {});
  }

  /** Called on every busy/idle change of a session (app.js setActivity). */
  root.noteAutoSessionActivity = function (id, active) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (active) { idleSince.delete(id); return; }
    const session = sessionMap.get(id);
    if (!session || !(session.autoStart || session.scheduleId)) return;
    idleSince.set(id, Date.now());
    timers.set(id, setTimeout(() => check(id), AUTO_DONE_AFTER_MS + 1000));
  };

  /** Called when a session is shown: the user took it over. */
  root.noteSessionAdopted = function (id) {
    if (id) adopted.add(id);
  };
})(typeof window !== 'undefined' ? window : globalThis);
