// --- Quick sends ---
// A list of phrases sent to the session on screen with one click, whole, with
// no step to edit them first: "ok", "continue", "merge it". They sit in a bar
// under the terminal and in a row above Haiku's reply suggestions in the chat,
// and Alt+1 to Alt+9, then Alt+0, send the first ten. While Claude works the
// phrase is typed in like any message and queues. Each is a phrase and an
// optional label for its button. The list lives in localStorage.
// Depends on: chat-view.js (chatDeliver, chatSend, chatState, chatSession,
// chatCanShow, isChatMode), app.js (activeSessionId, activeTab).

(function (root) {
  const STORE_KEY = 'quickSends';
  const DEFAULTS = [{ phrase: 'ok' }, { phrase: 'continue' }];

  /** A clean list: one line each, never empty, never twice. */
  function normalizeQuickSends(list) {
    const seen = new Set();
    const out = [];
    for (const item of Array.isArray(list) ? list : []) {
      const phrase = String(item?.phrase ?? '').replace(/\s*\n\s*/g, ' ').trim();
      if (!phrase || seen.has(phrase)) continue;
      seen.add(phrase);
      const label = String(item?.label ?? '').replace(/\s+/g, ' ').trim();
      out.push(label ? { phrase, label } : { phrase });
    }
    return out;
  }

  /** The editor's text, a line each: "phrase", or "label | phrase". */
  function parseQuickSends(text) {
    return normalizeQuickSends(String(text || '').split('\n').map(line => {
      const bar = line.indexOf('|');
      return bar < 0 ? { phrase: line } : { label: line.slice(0, bar), phrase: line.slice(bar + 1) };
    }));
  }

  function formatQuickSends(list) {
    return normalizeQuickSends(list).map(q => (q.label ? `${q.label} | ${q.phrase}` : q.phrase)).join('\n');
  }

  /** What a button says: its label, or its phrase while it has none. */
  const quickSendText = (q) => q.label || q.phrase;

  /** Alt+1 to Alt+9 are the first nine quick sends, Alt+0 the tenth; anything else is none. */
  function quickSendKeyIndex(e) {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return undefined;
    const m = /^Digit([0-9])$/.exec(e.code || '');
    if (!m) return undefined;
    return (Number(m[1]) + 9) % 10;
  }

  const digitOf = (index) => (index + 1) % 10;

  const api = { normalizeQuickSends, parseQuickSends, formatQuickSends, quickSendText, quickSendKeyIndex, digitOf };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  Object.assign(root, api);

  let list = null;
  function quickSends() {
    if (list) return list;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      list = raw === null ? DEFAULTS.slice() : normalizeQuickSends(JSON.parse(raw));
    } catch { list = DEFAULTS.slice(); }
    return list;
  }
  root.getQuickSends = quickSends;

  function saveQuickSends(next) {
    list = normalizeQuickSends(next);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch {}
    syncQuickSendsBar();
    if (typeof isChatMode === 'function' && isChatMode() && typeof renderChatMain === 'function') renderChatMain();
  }

  /** The buttons, and the way to edit them; the same in the bar and in the chat. */
  /** extra: more buttons for the same row, before the edit pencil (the chat adds Haiku's suggestions). */
  function quickSendsHtml(extra = '') {
    const items = quickSends();
    return `<span class="qs-label" aria-hidden="true">Quick sends</span>
      ${items.map((q, i) => `<button type="button" class="qs-btn" data-qs="${i}" title="${escapeHtml(q.phrase)}"><span class="qs-text">${escapeHtml(quickSendText(q))}</span>${i < 10 ? `<kbd aria-hidden="true">⌥${digitOf(i)}</kbd>` : ''}</button>`).join('')}
      ${extra ? `<span class="qs-sep" aria-hidden="true"></span>${extra}` : ''}
      ${extra ? `<span class="qs-sep" aria-hidden="true"></span>${extra}` : ''}
      <button type="button" class="qs-edit" data-qs-edit="1" title="Edit the quick sends">${items.length ? '✎' : '+ Add a quick send'}</button>`;
  }
  root.quickSendsHtml = quickSendsHtml;

  /** The session a send goes to now, or null. */
  function targetSession() {
    if (typeof activeTab !== 'undefined' && activeTab !== 'sessions') return null;
    if (typeof gridViewActive !== 'undefined' && gridViewActive) return null;
    const id = isChatMode() ? chatState.selectedId : activeSessionId;
    const session = id && chatSession(id);
    return session && chatCanShow(session) ? session : null;
  }

  function sendQuickSend(index) {
    const q = quickSends()[index];
    const session = targetSession();
    if (!q || !session) return;
    if (isChatMode()) {
      const ta = sessionChatEl.querySelector('[data-composer="main"] textarea');
      if (ta) { ta.value = q.phrase; chatSend('main', ta); return; }
    }
    // Typed into a running session (a busy one queues it), or resumes an ended one with it.
    Promise.resolve(chatDeliver(session, q.phrase)).catch(() => {});
  }

  function editQuickSends() {
    const overlay = document.createElement('div');
    overlay.className = 'add-project-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'add-project-dialog ws-prompt';
    dialog.innerHTML = `
      <h3>Quick sends</h3>
      <label class="new-project-label">One per line, sent whole with one click</label>
      <textarea id="qs-edit-text" class="qs-edit-text" rows="8" spellcheck="false" placeholder="ok&#10;continue&#10;merge it&#10;PR | open a pull request for this"></textarea>
      <div class="add-project-hint" style="margin-top:8px;">A line is the phrase, or "label | phrase" to show a shorter text on its button. Alt+1 to Alt+0 send the first ten. A phrase starting with / is a slash command.</div>
      <div class="add-project-actions">
        <button class="add-project-cancel-btn" type="button">Cancel</button>
        <button class="add-project-add-btn" type="button">Save</button>
      </div>`;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    const ta = dialog.querySelector('#qs-edit-text');
    ta.value = formatQuickSends(quickSends());
    const finish = (save) => { overlay.remove(); document.removeEventListener('keydown', onKey, true); if (save) saveQuickSends(parseQuickSends(ta.value)); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(false); } };
    document.addEventListener('keydown', onKey, true);
    dialog.querySelector('.add-project-cancel-btn').onclick = () => finish(false);
    dialog.querySelector('.add-project-add-btn').onclick = () => finish(true);
    ta.focus();
  }

  // One listener for the bar and the chat row, which the chat redraws freely.
  document.addEventListener('click', (e) => {
    const send = e.target.closest?.('[data-qs]');
    if (send) { e.preventDefault(); sendQuickSend(Number(send.dataset.qs)); return; }
    if (e.target.closest?.('[data-qs-edit]')) { e.preventDefault(); editQuickSends(); }
  });

  /** Alt+digit from the terminal, the chat or the page. True when taken. */
  root.handleQuickSendKey = function (e) {
    const index = quickSendKeyIndex(e);
    if (index === undefined) return false;
    const t = e.target;
    // Not into the middle of some other text field.
    if (t?.closest && !t.closest('.xterm, #session-chat, #quick-sends-bar') && typeof isTypingTarget === 'function' && isTypingTarget(t)) return false;
    if (!targetSession()) return false;
    e.preventDefault();
    if (e.type === 'keydown' && !e.repeat) sendQuickSend(index);
    return true;
  };

  // The bar under the terminal.
  let barEl = null;
  function syncQuickSendsBar() {
    const area = document.getElementById('terminal-area');
    if (!area) return;
    if (!barEl) {
      barEl = document.createElement('div');
      barEl.id = 'quick-sends-bar';
      barEl.setAttribute('role', 'group');
      barEl.setAttribute('aria-label', 'Quick sends');
      // Under the terminal and the file panel beside it, not between them: #terminals sits in #terminal-split.
      const anchor = document.getElementById('terminal-split') || document.getElementById('terminals');
      anchor.parentElement.insertBefore(barEl, anchor.nextSibling);
    }
    const show = !!targetSession() && !isChatMode() && area.style.display !== 'none';
    const was = barEl.style.display !== 'none' && barEl.innerHTML !== '';
    if (show) barEl.innerHTML = quickSendsHtml();
    barEl.style.display = show ? 'flex' : 'none';
    area.classList.toggle('has-quick-sends', show);
    // The terminal gained or lost the bar's height: fit it again.
    if (show !== was && typeof activeSessionId !== 'undefined' && activeSessionId && typeof openSessions !== 'undefined') {
      requestAnimationFrame(() => {
        const entry = openSessions.get(activeSessionId);
        if (entry?.fitAddon && typeof safeFit === 'function') { try { safeFit(entry); } catch {} }
      });
    }
  }
  root.syncQuickSendsBar = syncQuickSendsBar;
})(typeof window !== 'undefined' ? window : globalThis);
