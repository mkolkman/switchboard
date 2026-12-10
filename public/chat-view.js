// --- Chat tab: sessions as conversations, with threads ---
// The sidebar lists the sessions as conversations; the main area shows one as
// a chat (chat-model.js turns the transcript into messages). Typing sends the
// message to the session's terminal, resuming it first when it is not
// running. A thread branches off one of Claude's replies: a session of its own
// that starts from the conversation up to that reply (main: chat-thread.js),
// shown in a pane on the right like a Slack thread.
// Depends on: app.js (activeTab, cachedProjects, activePtyIds, sessionBusyState,
// openSessions, openSession, pollActiveSessions), projects-view.js
// (sessionTitle, PICONS), session-groups.js (folderBaseName), session-context.js
// (openSessionInSessionsTab), dialogs.js (resolveDefaultSessionOptions),
// jsonl-viewer.js (renderJsonlText), plans-memory-view.js (hideAllViewers),
// utils.js (escapeHtml, formatDate), chat-model.js.

const chatContent = document.getElementById('chat-content');
const chatViewer = document.getElementById('chat-viewer');
const CHAT_REFRESH_MS = 1500;
const CHAT_LIST_LIMIT = 150;
const CHAT_SELECTED_KEY = 'chatSelectedSession';

const chatState = {
  selectedId: (() => { try { return localStorage.getItem(CHAT_SELECTED_KEY); } catch { return null; } })(),
  filter: '',
  transcripts: new Map(), // sessionId → { stamp, entries, messages }
  thread: null,           // { parentId, anchor, sessionId|null }
  draft: null,            // { projectPath }: a new conversation not started yet
  sending: new Set(),     // sessionIds with a message on its way
  timer: null,
  listTimer: null,
};

const chatAttr = (v) => escapeHtml(String(v ?? '')).replace(/"/g, '&quot;');

function chatAllSessions() {
  const out = [];
  for (const p of (typeof cachedProjects !== 'undefined' ? cachedProjects : [])) {
    for (const s of p.sessions || []) if (s.type !== 'terminal') out.push(s);
  }
  return out;
}

function chatSession(id) {
  return id ? chatAllSessions().find(s => s.sessionId === id) || null : null;
}

const chatIsRunning = (id) => typeof activePtyIds !== 'undefined' && activePtyIds.has(id);
const chatIsBusy = (id) => typeof sessionBusyState !== 'undefined' && sessionBusyState.get(id) === true;

// --- Loading transcripts ---

/** Read the transcripts that changed since last time; true when any did. */
async function chatRefreshTranscripts(ids) {
  ids = [...new Set(ids.filter(Boolean))];
  if (!ids.length) return false;
  let stamps = {};
  try { stamps = await window.api.chatTranscriptStamps(ids); } catch {}
  let changed = false;
  await Promise.all(ids.map(async (id) => {
    const have = chatState.transcripts.get(id);
    if (have && have.stamp === stamps[id]) return;
    let result;
    try { result = await window.api.readSessionJsonl(id); } catch (err) { result = { error: err.message }; }
    const entries = result.entries || [];
    chatState.transcripts.set(id, { stamp: stamps[id], entries, messages: chatMessages(entries), error: result.error || null });
    changed = true;
  }));
  return changed;
}

function chatThreadsOf(parentId) {
  return threadsByAnchor(chatAllSessions(), parentId);
}

/** The thread's own messages: what was said after it branched off. */
function chatThreadMessages(thread) {
  const t = chatState.transcripts.get(thread.sessionId);
  if (!t) return null;
  const own = threadOwnEntries(t.entries, thread.threadAt || thread.anchor);
  return chatMessages(own);
}

// --- Sidebar: the conversations ---

function renderChatList() {
  if (!chatContent) return;
  const all = chatAllSessions();
  const threadCounts = new Map();
  for (const s of all) if (s.threadParent) threadCounts.set(s.threadParent, (threadCounts.get(s.threadParent) || 0) + 1);
  const q = chatState.filter.trim().toLowerCase();
  const list = all
    .filter(s => !s.threadParent)
    .filter(s => !q || `${sessionTitle(s)} ${folderBaseName(s.projectPath)}`.toLowerCase().includes(q))
    .sort((a, b) => String(b.modified).localeCompare(String(a.modified)))
    .slice(0, CHAT_LIST_LIMIT);
  const rows = list.map(s => {
    const id = s.sessionId;
    const state = chatIsBusy(id) ? 'busy' : chatIsRunning(id) ? 'live' : '';
    const threads = threadCounts.get(id);
    return `<div class="chat-row${id === chatState.selectedId ? ' selected' : ''}" data-chat-id="${chatAttr(id)}" title="${chatAttr(sessionTitle(s))}">
      <span class="chat-dot ${state}"></span>
      <span class="chat-row-main"><span class="chat-row-title">${escapeHtml(sessionTitle(s))}</span>
        <span class="chat-row-sub">${escapeHtml(folderBaseName(s.projectPath))}${threads ? ` · ${threads} thread${threads > 1 ? 's' : ''}` : ''}</span></span>
      <span class="chat-row-time">${s.modified ? escapeHtml(formatDate(new Date(s.modified))) : ''}</span>
      <button type="button" class="chat-row-archive" data-chat-archive="${chatAttr(id)}" title="Archive: stops the session and takes it out of the list">${PICONS.archive(12)}</button>
    </div>`;
  }).join('');
  const focused = document.activeElement?.id === 'chat-filter';
  chatContent.innerHTML = `
    <div class="ghv-head"><span class="ghv-head-title">Chat</span><span class="ws-flex"></span>
      <button type="button" class="ws-ghost ws-ghost--sm" id="chat-new" title="New conversation: starts a new session">${PICONS.plus(12)}</button></div>
    <input id="chat-filter" class="chat-filter" type="search" placeholder="Filter conversations…" value="${chatAttr(chatState.filter)}">
    <div class="chat-rows">${rows || '<div class="ghv-empty">No conversations.</div>'}</div>`;
  const filter = chatContent.querySelector('#chat-filter');
  filter.oninput = () => { chatState.filter = filter.value; renderChatList(); };
  if (focused) { filter.focus(); filter.setSelectionRange(filter.value.length, filter.value.length); }
  chatContent.querySelector('#chat-new').onclick = () => startChatDraft();
  chatContent.querySelectorAll('.chat-row').forEach(row => {
    row.onclick = () => selectChatConversation(row.dataset.chatId);
  });
  chatContent.querySelectorAll('[data-chat-archive]').forEach(b => {
    b.onclick = (e) => { e.stopPropagation(); chatArchive(b.dataset.chatArchive); };
  });
}

async function selectChatConversation(id) {
  chatState.selectedId = id;
  chatState.thread = null;
  chatState.draft = null;
  try { localStorage.setItem(CHAT_SELECTED_KEY, id); } catch {}
  renderChatList();
  renderChatMain({ scrollToEnd: true });
  await chatRefreshOpen();
  renderChatMain({ scrollToEnd: true });
}

// --- Main area: one conversation and its thread pane ---

function chatAvatar(role) {
  return role === 'user'
    ? '<span class="chat-avatar chat-avatar--you">Y</span>'
    : '<span class="chat-avatar chat-avatar--claude">C</span>';
}

function chatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function chatPartsHtml(parts) {
  return parts.map(p => {
    if (p.kind === 'text') return `<div class="chat-text jsonl-text">${renderJsonlText(p.text)}</div>`;
    const items = p.tools.map(t => `<div class="chat-tool"><span class="chat-tool-name">${escapeHtml(t.name)}</span> <span class="chat-tool-sum">${escapeHtml(t.summary)}</span></div>`).join('');
    return `<details class="chat-tools"><summary>${escapeHtml(toolsLabel(p.tools))}</summary>${items}</details>`;
  }).join('');
}

/**
 * One message. In the main conversation Claude's replies get the thread
 * actions; `threads` maps a reply's anchor to the threads started from it.
 */
function chatMessageHtml(m, { threads = null, inThread = false } = {}) {
  const name = m.role === 'user' ? 'You' : 'Claude';
  const body = m.role === 'user'
    ? `<div class="chat-text chat-text--user">${escapeHtml(m.text)}</div>`
    : chatPartsHtml(m.parts);
  let threadLine = '';
  let actions = '';
  if (!inThread && m.role === 'claude') {
    const list = threads?.get(m.anchor) || [];
    const t = list[list.length - 1];
    if (t) {
      const msgs = chatThreadMessages({ sessionId: t.sessionId, threadAt: t.threadAt });
      const n = msgs ? msgs.length : 0;
      const lastMsg = msgs && msgs[msgs.length - 1];
      const lastAt = (lastMsg && (lastMsg.lastAt || lastMsg.at)) || t.modified || t.created;
      const state = chatIsBusy(t.sessionId) ? ' · <span class="chat-working">working…</span>' : '';
      threadLine = `<button type="button" class="chat-thread-link" data-thread-open="${chatAttr(t.sessionId)}" data-anchor="${chatAttr(m.anchor)}">
        ${n} repl${n === 1 ? 'y' : 'ies'}<span class="chat-thread-when"> · last ${escapeHtml(formatDate(new Date(lastAt)))}</span>${state}</button>`;
    }
    actions = `<div class="chat-actions">
      <button type="button" class="ws-ghost ws-ghost--sm" data-thread-anchor="${chatAttr(m.anchor)}" title="${t ? 'Open the thread' : 'Reply in thread: a side conversation that starts from here, in a session of its own'}">${PICONS.messages(13)}</button>
    </div>`;
  }
  return `<div class="chat-msg chat-msg--${m.role}${m.role === 'claude' && chatState.thread?.anchor === m.anchor && !inThread ? ' chat-msg--threaded' : ''}">
    ${chatAvatar(m.role)}
    <div class="chat-msg-main">
      <div class="chat-msg-head"><span class="chat-msg-name chat-msg-name--${m.role}">${name}</span><span class="chat-msg-time">${escapeHtml(chatTime(m.at))}</span></div>
      ${body}${threadLine}
    </div>${actions}
  </div>`;
}

function chatComposerHtml(key, placeholder) {
  return `<div class="chat-composer" data-composer="${key}">
    <textarea rows="1" placeholder="${chatAttr(placeholder)}"></textarea>
    <button type="button" class="chat-send" title="Send (Enter). Shift+Enter for a new line.">Send</button>
  </div>`;
}

function chatWorkingHtml(id) {
  if (chatState.sending.has(id)) return '<div class="chat-typing">Sending…</div>';
  return chatIsBusy(id) ? '<div class="chat-typing"><span class="chat-typing-dots"><i></i><i></i><i></i></span>Claude is working</div>' : '';
}

/** Keep what the user typed and where they scrolled across a re-render. */
function chatSnapshot() {
  const snap = { drafts: {}, scroll: {} };
  chatViewer.querySelectorAll('.chat-composer').forEach(c => { snap.drafts[c.dataset.composer] = c.querySelector('textarea').value; });
  const focused = document.activeElement?.closest?.('.chat-composer')?.dataset.composer || null;
  snap.focused = focused;
  chatViewer.querySelectorAll('[data-scroll]').forEach(el => {
    snap.scroll[el.dataset.scroll] = { top: el.scrollTop, atEnd: el.scrollHeight - el.scrollTop - el.clientHeight < 40 };
  });
  return snap;
}

function renderChatMain({ scrollToEnd = false } = {}) {
  if (!chatViewer || activeTab !== 'chat') return;
  const snap = chatSnapshot();
  if (chatState.draft) { renderChatDraft(snap); return; }
  const session = chatSession(chatState.selectedId);
  if (!session) {
    chatViewer.innerHTML = '<div class="chat-empty">Pick a conversation on the left.</div>';
    return;
  }
  const id = session.sessionId;
  const t = chatState.transcripts.get(id);
  const threads = chatThreadsOf(id);
  const messages = t ? t.messages.map(m => chatMessageHtml(m, { threads })).join('') : '';
  const body = !t ? '<div class="chat-empty">Loading…</div>'
    : t.error ? `<div class="chat-empty">${escapeHtml(t.error)}</div>`
    : messages || '<div class="chat-empty">No messages yet.</div>';
  const state = chatIsBusy(id) ? 'busy' : chatIsRunning(id) ? 'live' : '';

  chatViewer.innerHTML = `
    <div class="chat-pane chat-pane--main">
      <div class="chat-head">
        <span class="chat-dot ${state}"></span>
        <div class="chat-head-main"><div class="chat-head-title">${escapeHtml(sessionTitle(session))}</div>
          <div class="chat-head-sub">${escapeHtml(folderBaseName(session.projectPath))}${state === 'busy' ? ' · working' : state === 'live' ? ' · running' : ''}</div></div>
        ${chatSessionButtons(id)}
        <button type="button" class="ws-ghost ws-ghost--sm" data-open-session="${chatAttr(id)}" title="Open the session screen">${PICONS.terminal(13)} Open session</button>
      </div>
      <div class="chat-body" data-scroll="main">${body}${chatWorkingHtml(id)}</div>
      ${chatComposerHtml('main', `Message ${sessionTitle(session)}`)}
    </div>
    ${chatThreadPaneHtml(session)}`;

  chatBind(session);
  // Put back drafts, focus and scroll.
  chatViewer.querySelectorAll('.chat-composer').forEach(c => {
    const v = snap.drafts[c.dataset.composer];
    const ta = c.querySelector('textarea');
    if (v) { ta.value = v; chatAutosize(ta); }
    if (snap.focused === c.dataset.composer) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  });
  chatViewer.querySelectorAll('[data-scroll]').forEach(el => {
    const was = snap.scroll[el.dataset.scroll];
    if (scrollToEnd || !was || was.atEnd) el.scrollTop = el.scrollHeight;
    else el.scrollTop = was.top;
  });
}

// --- A new conversation ---

/** Folders to start in: where you worked lately, most recent first. */
function chatRecentFolders() {
  const seen = new Set();
  return chatAllSessions()
    .filter(s => s.projectPath)
    .sort((a, b) => String(b.modified).localeCompare(String(a.modified)))
    .map(s => s.projectPath)
    .filter(p => !seen.has(p) && seen.add(p))
    .slice(0, 30);
}

function startChatDraft() {
  const current = chatSession(chatState.selectedId);
  const projectPath = current?.projectPath || chatRecentFolders()[0] || '';
  chatState.draft = { projectPath };
  chatState.thread = null;
  chatState.selectedId = null;
  renderChatList();
  renderChatMain();
  chatViewer.querySelector('[data-composer="main"] textarea')?.focus();
}

function renderChatDraft(snap) {
  const d = chatState.draft;
  const folders = chatRecentFolders();
  if (d.projectPath && !folders.includes(d.projectPath)) folders.unshift(d.projectPath);
  const options = folders.map(p => `<option value="${chatAttr(p)}"${p === d.projectPath ? ' selected' : ''}>${escapeHtml(folderBaseName(p))}: ${escapeHtml(p)}</option>`).join('');
  chatViewer.innerHTML = `
    <div class="chat-pane chat-pane--main">
      <div class="chat-head">
        <div class="chat-head-main"><div class="chat-head-title">New conversation</div>
          <div class="chat-head-sub">Your first message starts a new session in this folder, with your default session settings.</div></div>
        <button type="button" class="ws-ghost ws-ghost--sm" data-draft-cancel title="Cancel">${PICONS.x(11)}</button>
      </div>
      <div class="chat-body chat-draft">
        <label class="chat-draft-label">Folder</label>
        <div class="chat-draft-row">
          <select class="chat-draft-folder">${options || '<option value="">Pick a folder…</option>'}</select>
          <button type="button" class="ws-ghost ws-ghost--sm" data-draft-browse>Other folder…</button>
        </div>
      </div>
      ${chatComposerHtml('main', 'Message to start the conversation…')}
    </div>`;
  const select = chatViewer.querySelector('.chat-draft-folder');
  select.onchange = () => { d.projectPath = select.value; };
  chatViewer.querySelector('[data-draft-browse]').onclick = async () => {
    const picked = await window.api.browseFolder();
    if (picked) { d.projectPath = picked; renderChatMain(); }
  };
  chatViewer.querySelector('[data-draft-cancel]').onclick = () => {
    chatState.draft = null;
    chatState.selectedId = (() => { try { return localStorage.getItem(CHAT_SELECTED_KEY); } catch { return null; } })();
    renderChatList();
    renderChatMain({ scrollToEnd: true });
  };
  chatBind(null);
  const ta = chatViewer.querySelector('[data-composer="main"] textarea');
  if (snap.drafts.main) { ta.value = snap.drafts.main; chatAutosize(ta); }
  if (snap.focused === 'main') ta.focus();
}

/** The first message of a new conversation: a new session with it as its first prompt. */
async function chatStartConversation(ta, text) {
  const projectPath = chatState.draft?.projectPath;
  if (!projectPath) { alertChat('Pick a folder first'); return; }
  ta.disabled = true;
  const project = { projectPath };
  const options = { ...(await resolveDefaultSessionOptions(project)), initialPrompt: text };
  const id = await launchNewSession(project, options, { focus: false });
  ta.value = '';
  chatState.draft = null;
  if (id) {
    chatState.sending.add(id);
    await selectChatConversation(id);
  }
}

function chatThreadPaneHtml(parent) {
  const th = chatState.thread;
  if (!th || th.parentId !== parent.sessionId) return '';
  const parentMsgs = chatState.transcripts.get(parent.sessionId)?.messages || [];
  const root = parentMsgs.find(m => m.role === 'claude' && m.anchor === th.anchor);
  const rootHtml = root ? chatMessageHtml(root, { inThread: true }) : '';
  let body;
  if (!th.sessionId) {
    body = '<div class="chat-thread-hint">Start a side conversation about this reply. It runs in a session of its own that knows the conversation up to here; the main conversation is not touched.</div>';
  } else {
    const msgs = chatThreadMessages({ sessionId: th.sessionId, threadAt: th.anchor });
    body = msgs === null ? '<div class="chat-empty">Loading…</div>'
      : msgs.map(m => chatMessageHtml(m, { inThread: true })).join('') || '<div class="chat-empty">No replies yet.</div>';
    body += chatWorkingHtml(th.sessionId);
  }
  return `<div class="chat-pane chat-pane--thread">
    <div class="chat-head">
      <div class="chat-head-main"><div class="chat-head-title">Thread</div>
        <div class="chat-head-sub">${escapeHtml(sessionTitle(parent))}</div></div>
      ${th.sessionId ? chatSessionButtons(th.sessionId) : ''}
      ${th.sessionId ? `<button type="button" class="ws-ghost ws-ghost--sm" data-open-session="${chatAttr(th.sessionId)}" title="Open the thread's session screen">${PICONS.terminal(13)} Open session</button>` : ''}
      <button type="button" class="ws-ghost ws-ghost--sm" data-thread-close title="Close the thread">${PICONS.x(11)}</button>
    </div>
    <div class="chat-body" data-scroll="thread">
      <div class="chat-thread-root">${rootHtml}</div>
      <div class="chat-thread-sep">${th.sessionId ? 'Replies' : 'New thread'}</div>
      ${body}
    </div>
    ${chatComposerHtml('thread', th.sessionId ? 'Reply…' : 'Start the thread…')}
  </div>`;
}

function chatAutosize(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 200) + 'px';
}

function chatBind(session) {
  chatViewer.querySelectorAll('[data-open-session]').forEach(b => {
    b.onclick = () => openChatSessionScreen(b.dataset.openSession);
  });
  if (!session) {
    // The new-conversation draft has only its composer.
    chatViewer.querySelectorAll('.chat-composer').forEach(c => {
      const ta = c.querySelector('textarea');
      const send = () => { const text = ta.value.trim(); if (text) chatStartConversation(ta, text).catch(err => { ta.disabled = false; alertChat(err.message || String(err)); }); };
      ta.oninput = () => chatAutosize(ta);
      ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
      c.querySelector('.chat-send').onclick = send;
    });
    return;
  }
  chatViewer.querySelectorAll('[data-chat-stop]').forEach(b => {
    b.onclick = () => chatStop(b.dataset.chatStop);
  });
  chatViewer.querySelectorAll('[data-chat-archive]').forEach(b => {
    b.onclick = () => chatArchive(b.dataset.chatArchive);
  });
  chatViewer.querySelectorAll('[data-thread-anchor]').forEach(b => {
    b.onclick = () => openChatThread(session.sessionId, b.dataset.threadAnchor);
  });
  chatViewer.querySelectorAll('[data-thread-open]').forEach(b => {
    b.onclick = () => openChatThread(session.sessionId, b.dataset.anchor, b.dataset.threadOpen);
  });
  const close = chatViewer.querySelector('[data-thread-close]');
  if (close) close.onclick = () => { chatState.thread = null; renderChatMain(); };
  chatViewer.querySelectorAll('.chat-composer').forEach(c => {
    const ta = c.querySelector('textarea');
    const send = () => chatSend(c.dataset.composer, ta);
    ta.oninput = () => chatAutosize(ta);
    ta.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    };
    c.querySelector('.chat-send').onclick = send;
  });
}

async function openChatThread(parentId, anchor, threadId = null) {
  if (!threadId) {
    const list = chatThreadsOf(parentId).get(anchor) || [];
    threadId = list.length ? list[list.length - 1].sessionId : null;
  }
  chatState.thread = { parentId, anchor, sessionId: threadId };
  renderChatMain();
  if (threadId) {
    await chatRefreshTranscripts([threadId]);
    renderChatMain();
  }
  chatViewer.querySelector('[data-composer="thread"] textarea')?.focus();
}

/** The session full screen, in the Sessions tab. */
async function openChatSessionScreen(id) {
  const session = chatSession(id) || (typeof cachedAllProjects !== 'undefined'
    ? cachedAllProjects.flatMap(p => p.sessions || []).find(s => s.sessionId === id) : null);
  if (!session) return;
  const tab = document.querySelector('.sidebar-tab[data-tab="sessions"]');
  if (tab && activeTab !== 'sessions') tab.click();
  await openSession(session);
  if (typeof openSessionInSessionsTab === 'function') openSessionInSessionsTab(id);
}

// --- Close and archive ---

/** Close (stop, only while it runs) and Archive, for a conversation or a thread. */
function chatSessionButtons(id) {
  const stop = chatIsRunning(id)
    ? `<button type="button" class="ws-ghost ws-ghost--sm" data-chat-stop="${chatAttr(id)}" title="Close: stop the running session. The conversation stays; your next message resumes it.">${PICONS.x(11)} Close</button>`
    : '';
  return stop + `<button type="button" class="ws-ghost ws-ghost--sm" data-chat-archive="${chatAttr(id)}" title="Archive: stop the session and take it out of the list">${PICONS.archive(12)} Archive</button>`;
}

async function chatStop(id) {
  await window.api.stopSession(id);
  if (typeof pollActiveSessions === 'function') await pollActiveSessions();
  renderChatList();
  renderChatMain();
}

async function chatArchive(id) {
  const session = chatSession(id);
  if (!session) return;
  // Archiving a conversation leaves its threads alone: they are sessions of their own.
  await toggleArchiveSession(session);
  if (chatState.thread?.sessionId === id) chatState.thread = null;
  if (chatState.selectedId === id) {
    chatState.selectedId = null;
    chatState.thread = null;
    try { localStorage.removeItem(CHAT_SELECTED_KEY); } catch {}
  }
  setTimeout(() => { renderChatList(); renderChatMain(); }, 300);
}

// --- Sending ---

/** Text into a running session's prompt, as a paste, then Enter. */
function chatTypeInto(id, text) {
  window.api.sendInput(id, '\x1b[200~' + text.replace(/\x1b/g, '') + '\x1b[201~');
  setTimeout(() => window.api.sendInput(id, '\r'), 150);
}

/**
 * Deliver a message to a session: typed into it when it runs, otherwise it is
 * resumed with the message as its next prompt.
 */
async function chatDeliver(session, text) {
  const id = session.sessionId;
  // Normally cleared when the transcript moves; never left hanging.
  setTimeout(() => { if (chatState.sending.delete(id)) renderChatMain(); }, 30000);
  if (chatIsRunning(id)) {
    // Running in the daemon but without a terminal here (after a restart): attach first.
    if (!openSessions.has(id) || openSessions.get(id).closed) {
      await openSession(session, undefined, { focus: false });
      await new Promise(r => setTimeout(r, 400));
    }
    chatTypeInto(id, text);
    return;
  }
  const options = { ...(await resolveDefaultSessionOptions({ projectPath: session.projectPath })), resumePrompt: text };
  await openSession(session, options, { focus: false });
}

async function chatSend(key, ta) {
  const text = ta.value.trim();
  if (!text) return;
  const parent = chatSession(chatState.selectedId);
  if (!parent) return;
  try {
    if (key === 'main') {
      ta.value = '';
      chatState.sending.add(parent.sessionId);
      renderChatMain({ scrollToEnd: true });
      await chatDeliver(parent, text);
      return;
    }
    const th = chatState.thread;
    if (!th) return;
    if (th.sessionId) {
      const session = chatSession(th.sessionId) || { sessionId: th.sessionId, projectPath: parent.projectPath, runtime: 'claude' };
      ta.value = '';
      chatState.sending.add(th.sessionId);
      renderChatMain({ scrollToEnd: true });
      await chatDeliver(session, text);
      return;
    }
    // A new thread: copy the conversation up to the reply, then resume it with the message.
    ta.disabled = true;
    const result = await window.api.chatStartThread(parent.sessionId, th.anchor);
    if (!result?.ok) { ta.disabled = false; alertChat(result?.error || 'Could not start the thread'); return; }
    ta.value = '';
    th.sessionId = result.sessionId;
    chatState.sending.add(result.sessionId);
    await window.api.renameSession(result.sessionId, 'Thread: ' + text.replace(/\s+/g, ' ').slice(0, 60));
    const session = { sessionId: result.sessionId, projectPath: parent.projectPath, runtime: 'claude', name: null, archived: 0 };
    renderChatMain({ scrollToEnd: true });
    await chatDeliver(session, text);
    if (typeof loadProjects === 'function') loadProjects();
  } catch (err) {
    alertChat(err.message || String(err));
  } finally {
    if (typeof pollActiveSessions === 'function') pollActiveSessions();
  }
}

function alertChat(message) {
  const bar = document.createElement('div');
  bar.className = 'chat-error';
  bar.textContent = message;
  chatViewer.appendChild(bar);
  setTimeout(() => bar.remove(), 6000);
}

// --- Refresh ---

async function chatRefreshOpen() {
  const id = chatState.selectedId;
  if (!id) return false;
  const ids = [id, ...[...chatThreadsOf(id).values()].flat().map(s => s.sessionId)];
  if (chatState.thread?.sessionId) ids.push(chatState.thread.sessionId);
  const changed = await chatRefreshTranscripts(ids);
  // A message counts as arrived once its session wrote something new.
  if (changed) for (const sid of ids) chatState.sending.delete(sid);
  return changed;
}

let chatLastStates = '';
async function chatTick() {
  if (activeTab !== 'chat') return;
  const changed = await chatRefreshOpen();
  // Busy and running come from elsewhere; re-render when they change too.
  const id = chatState.selectedId;
  const ids = [id, chatState.thread?.sessionId].filter(Boolean);
  const states = ids.map(i => `${chatIsBusy(i)}${chatIsRunning(i)}`).join();
  if (changed || states !== chatLastStates) {
    chatLastStates = states;
    renderChatMain();
  }
}

function showChatView() {
  hideAllViewers();
  placeholder.style.display = 'none';
  terminalArea.style.display = 'none';
  chatViewer.style.display = 'flex';
  renderChatList();
  renderChatMain({ scrollToEnd: true });
  chatRefreshOpen().then(() => renderChatMain({ scrollToEnd: true }));
  clearInterval(chatState.timer);
  chatState.timer = setInterval(chatTick, CHAT_REFRESH_MS);
  clearInterval(chatState.listTimer);
  chatState.listTimer = setInterval(() => { if (activeTab === 'chat') renderChatList(); }, 5000);
}

function hideChatView() {
  if (chatViewer) chatViewer.style.display = 'none';
  clearInterval(chatState.timer);
  clearInterval(chatState.listTimer);
  chatState.timer = chatState.listTimer = null;
}
