// Which app the Help Scout tab works on: Help Scout (helpscout.js), or
// Support Desk (support-desk.js), MoveLab's own inbox that replaces it. Both
// return the same shapes, so the tab (public/helpscout-view.js) and its IPC
// channels stay as they are; each call asks for the backend anew, so switching
// in Settings needs no restart.

const BACKEND_SETTING = 'supportBackend';
const BACKENDS = ['helpscout', 'support-desk'];

/** The saved choice, Help Scout unless Support Desk was picked. */
const backendName = (saved) => (saved === 'support-desk' ? 'support-desk' : 'helpscout');

/** Run a call for the renderer; errors become { error } like the rest of IPC. */
function asResult(promise) {
  return Promise.resolve(promise).then(v => ({ ok: true, ...v })).catch(err => ({ error: err.message || String(err) }));
}

/**
 * The tab's IPC handlers by channel. `backend()` is the module to use now,
 * `attachmentDir()` where a ticket's files go for its sessions, `openPath`
 * opens a file in its app (Electron's shell.openPath: '' or an error).
 */
function helpscoutHandlers({ backend, attachmentDir, openPath }) {
  // A call that throws before returning a promise still answers { error }.
  const call = (fn) => asResult(Promise.resolve().then(fn));
  const optional = (method) => {
    const b = backend();
    if (typeof b[method] !== 'function') throw new Error(`${b.APP || 'Help Scout'} cannot do this from Switchboard.`);
    return b[method].bind(b);
  };
  return {
    'helpscout-inbox': () => call(() => backend().getInbox()),
    'helpscout-conversation': (_e, id) => call(() => backend().getConversation(id)),
    'helpscout-statuses': (_e, ids) => call(() => backend().getStatuses(Array.isArray(ids) ? ids : [])),
    'helpscout-save-draft': (_e, id, spec) => call(() => backend().saveDraft(id, spec || {})),
    'helpscout-send-reply': (_e, id, spec) => call(() => backend().sendReply(id, spec || {})),
    'helpscout-add-note': (_e, id, text, triage) => call(() => backend().addNote(id, String(text || ''), triage || {})),
    'helpscout-assign': (_e, id, assigneeId) => call(() => backend().assign(id, assigneeId || null)),
    'helpscout-set-status': (_e, id, status) => call(() => backend().setStatus(id, String(status || ''))),
    'helpscout-attachment': (_e, convId, attId) => call(() => backend().getAttachment(convId, attId)),
    'helpscout-open-attachment': (_e, convId, attId, name) => call(async () => {
      const { file } = await backend().openAttachment(convId, attId, String(name || ''));
      const err = await openPath(file);
      if (err) throw new Error(err);
      return {};
    }),
    'helpscout-draft-prompt': (_e, id, extra) => call(() => backend().getDraftPrompt(id, String(extra || ''), attachmentDir())),
    'helpscout-session-attachments': (_e, id) => call(() => backend().getSessionAttachments(id, attachmentDir())),
    'helpscout-set-suggestion': (_e, sid, status) => call(() => backend().setSuggestionStatus(sid, String(status || ''))),
    // Support Desk only (its FEATURES); Help Scout answers that it cannot.
    'helpscout-set-customer': (_e, id, spec) => call(() => optional('setCustomer')(id, spec || {})),
    'helpscout-save-forward-draft': (_e, id, spec) => call(() => optional('saveForwardDraft')(id, spec || {})),
    'helpscout-discard-draft': (_e, id, kind) => call(() => optional('discardDraft')(id, String(kind || ''))),
    'helpscout-forward': (_e, id, spec) => call(() => optional('forward')(id, spec || {})),
    'helpscout-addresses': (_e, q, purpose) => call(() => optional('suggestAddresses')(String(q || ''), String(purpose || ''))),
    'helpscout-message-html': (_e, messageId) => call(() => optional('getMessageHtml')(messageId)),
    'helpscout-set-tags': (_e, id, tags) => call(() => optional('setTags')(id, Array.isArray(tags) ? tags : [])),
    'helpscout-search': (_e, q) => call(() => optional('search')(String(q || ''))),
  };
}

/** What the backend modules must both export for the handlers above. */
const BACKEND_METHODS = [
  'getInbox', 'getConversation', 'getStatuses', 'saveDraft', 'sendReply', 'addNote', 'assign', 'setStatus',
  'getAttachment', 'openAttachment', 'getDraftPrompt', 'getSessionAttachments', 'setSuggestionStatus', 'splitDraftReply',
];

module.exports = { BACKEND_SETTING, BACKENDS, BACKEND_METHODS, backendName, asResult, helpscoutHandlers };
