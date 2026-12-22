// --- Sessions that end themselves ---
// A Claude session can call the end_session tool (preview-mcp.js) when its
// work is done; sessions Switchboard started on its own (auto-fix, schedules)
// are told to. The call comes mid-turn, so the session is stopped and archived
// once that turn ends: its final report is written by then.
// Depends on: app.js (sessionMap, sessionBusyState), projects-view.js
// (toggleArchiveSession).

(function (root) {
  /** Whether a session that asked to end can be stopped now. */
  function readyToEnd({ requested, busy, archived }) {
    return !!requested && !busy && !archived;
  }

  const api = { readyToEnd };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  Object.assign(root, api);

  const requested = new Set(); // sessions that called end_session this turn

  function endIfReady(id) {
    const session = sessionMap.get(id);
    if (!readyToEnd({ requested: requested.has(id), busy: sessionBusyState.get(id) === true, archived: session?.archived })) return;
    requested.delete(id);
    if (!session) return;
    // toggleArchiveSession stops a running session before archiving it.
    // The same wait and Undo as any other End (session-end.js).
    if (typeof endSession === 'function') endSession(id);
    else Promise.resolve(toggleArchiveSession(session)).catch(() => {});
  }

  window.api.onSessionEndRequested?.((id) => {
    requested.add(id);
    // The tool call runs inside a turn; when that turn already ended, end now.
    if (sessionBusyState.get(id) !== true) endIfReady(id);
  });

  /** Called on every busy/idle change of a session (app.js setActivity). */
  root.noteAutoSessionActivity = function (id, active) {
    if (!active) endIfReady(id);
  };
})(typeof window !== 'undefined' ? window : globalThis);
