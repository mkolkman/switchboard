// Card notes: the lines on a session's card that say why it can't go on as
// usual. Pure rules here; sessionCardNotes() reads the page's state.

(function (root) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  /**
   * prs: [{ label, pr }] with pr as getPrSummaries shapes it (state, isDraft,
   * mergeable, mergeState, queueFailed). worktree: { behind } or null.
   * session: { running, messageCount }. Returns [{ kind, text }].
   */
  function cardNotes({ prs = [], worktree = null, session = null } = {}) {
    const notes = [];
    for (const { label, pr } of prs) {
      if (!pr || pr.state !== 'OPEN') continue;
      if (pr.queueFailed) notes.push({ kind: 'not-merging', text: `${label} is not merging: the merge queue failed it` });
      else if (pr.mergeable === 'CONFLICTING') notes.push({ kind: 'not-merging', text: `${label} is not merging: it conflicts with its base branch` });
      else if (pr.mergeState === 'BEHIND') notes.push({ kind: 'behind-base', text: `${label} is behind its base branch` });
    }
    if (worktree && worktree.behind > 0) {
      notes.push({ kind: 'worktree-behind', text: `Its worktree is ${plural(worktree.behind, 'commit')} behind its upstream` });
    }
    if (session && !session.running && !session.messageCount) {
      notes.push({ kind: 'not-resumable', text: 'Not resumable: it never wrote a transcript, so opening it starts a new session' });
    }
    return notes;
  }

  /** The count a folded card shows: "2 notes", "1 note", '' for none. */
  function cardNotesCount(notes) {
    return notes.length ? plural(notes.length, 'note') : '';
  }

  const api = { cardNotes, cardNotesCount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
