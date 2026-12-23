// --- Chat view: a session shown as a conversation, with threads ---
// One of the two ways the Sessions tab shows a session: the terminal, or this
// chat (the Terminal/Chat switch in the session header; one choice for every
// session, remembered). chat-model.js turns the transcript into messages.
// Typing sends the message to the session's terminal, resuming it first when
// it is not running. A thread branches off one of Claude's replies: a session
// of its own that starts from the conversation up to that reply (main:
// chat-thread.js), shown in a pane on the right like a Slack thread. Opening a
// thread's session shows its parent with the thread open.
// Depends on: app.js (cachedAllProjects, activePtyIds, sessionBusyState,
// openSessions, openSession, pollActiveSessions, activeSessionId, sessionMap,
// gridViewActive, terminalArea), terminal-manager.js (showSession,
// fitAndScroll), projects-view.js (sessionTitle, PICONS, toggleArchiveSession),
// dialogs.js (resolveDefaultSessionOptions), jsonl-viewer.js (renderJsonlText),
// utils.js (escapeHtml, formatDate), kbd-hints.js (kbdTitle, kbdAttrs),
// chat-model.js.

const sessionChatEl = document.getElementById('session-chat');
const CHAT_REFRESH_MS = 1500;
const SESSION_VIEW_KEY = 'sessionViewMode';

const chatState = {
  mode: (() => { try { return localStorage.getItem(SESSION_VIEW_KEY) === 'chat' ? 'chat' : 'terminal'; } catch { return 'terminal'; } })(),
  selectedId: null,        // the conversation on screen (a thread's parent when a thread is opened)
  transcripts: new Map(),  // sessionId → { stamp, entries, messages, error }
  thread: null,            // { parentId, anchor, sessionId|null }
  sending: new Set(),      // sessionIds with a message on its way
  timer: null,
};

const chatAttr = (v) => escapeHtml(String(v ?? '')).replace(/"/g, '&quot;');

function chatAllSessions() {
  const out = [];
  const lists = typeof cachedAllProjects !== 'undefined' ? cachedAllProjects : [];
  for (const p of lists) for (const s of p.sessions || []) if (s.type !== 'terminal') out.push(s);
  return out;
}

function chatSession(id) {
  if (!id) return null;
  return (typeof sessionMap !== 'undefined' && sessionMap.get(id)) || chatAllSessions().find(s => s.sessionId === id) || null;
}

const chatIsRunning = (id) => typeof activePtyIds !== 'undefined' && activePtyIds.has(id);
const chatIsBusy = (id) => typeof sessionBusyState !== 'undefined' && sessionBusyState.get(id) === true;

/** Plain terminals have no conversation; they always show as a terminal. */
const chatCanShow = (session) => !!session && session.type !== 'terminal';

// --- The Terminal/Chat switch ---

function isChatMode() {
  return chatState.mode === 'chat';
}

function setSessionViewMode(mode) {
  chatState.mode = mode === 'chat' ? 'chat' : 'terminal';
  try { localStorage.setItem(SESSION_VIEW_KEY, chatState.mode); } catch {}
  syncSessionChatView();
  if (chatState.mode === 'terminal' && activeSessionId && openSessions.has(activeSessionId)) {
    const entry = openSessions.get(activeSessionId);
    fitAndScroll(entry);
    entry.terminal.focus();
  }
}

function toggleSessionViewMode() {
  setSessionViewMode(isChatMode() ? 'terminal' : 'chat');
}

function paintViewModeButton() {
  const btn = document.getElementById('terminal-view-mode-btn');
  if (!btn) return;
  const chat = isChatMode();
  btn.innerHTML = chat ? `${PICONS.terminal(12)}<span>Terminal</span>` : `${PICONS.messages(12)}<span>Chat</span>`;
  btn.title = kbdTitle(chat ? 'Show the session as its terminal' : 'Show the session as a chat conversation', 'mod+shift+c');
  btn.setAttribute('data-kbd', kbdLabel('mod+shift+c'));
  if (typeof upNextPaintViewButton === 'function') upNextPaintViewButton();
}

/**
 * Show or hide the chat for the session on screen. Called when a session is
 * shown, when the switch flips and when the grid comes or goes.
 */
function syncSessionChatView() {
  paintViewModeButton();
  if (typeof syncQuickSendsBar === 'function') queueMicrotask(syncQuickSendsBar);
  const session = chatSession(activeSessionId);
  const show = isChatMode() && !gridViewActive && chatCanShow(session)
    && terminalArea.style.display !== 'none';
  terminalArea.classList.toggle('chat-mode', show);
  if (!show) {
    sessionChatEl.style.display = 'none';
    stopChatTimer();
    return;
  }
  sessionChatEl.style.display = 'flex';
  // A thread opens as its parent with the thread beside it.
  if (session.threadParent && chatSession(session.threadParent)) {
    if (chatState.selectedId !== session.threadParent || chatState.thread?.sessionId !== session.sessionId) {
      chatState.selectedId = session.threadParent;
      chatState.thread = { parentId: session.threadParent, anchor: session.threadAt, sessionId: session.sessionId };
    }
  } else if (chatState.selectedId !== session.sessionId) {
    chatState.selectedId = session.sessionId;
    chatState.thread = null;
  }
  renderChatMain({ scrollToEnd: true });
  chatRefreshOpen().then(() => renderChatMain({ scrollToEnd: true }));
  startChatTimer();
  // Typing goes to the message box, not the hidden terminal.
  requestAnimationFrame(() => {
    if (!isChatMode()) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.closest?.('.xterm')) focusChatComposer();
  });
}

function focusChatComposer(which = 'main') {
  const ta = sessionChatEl.querySelector(`[data-composer="${which}"] textarea`) || sessionChatEl.querySelector('.chat-composer textarea');
  if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  return !!ta;
}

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
    // A session that has not written its transcript yet just has no messages.
    const error = result.error && !/not found/i.test(result.error) ? result.error : null;
    chatState.transcripts.set(id, { stamp: stamps[id], entries, messages: chatMessages(entries), error });
    changed = true;
  }));
  return changed;
}

function chatThreadsOf(parentId) {
  // An archived thread is out of the conversation.
  return threadsByAnchor(chatAllSessions().filter(s => !s.archived), parentId);
}

/** The thread's own messages: what was said after it branched off. */
function chatThreadMessages(thread) {
  const t = chatState.transcripts.get(thread.sessionId);
  if (!t) return null;
  return chatMessages(threadOwnEntries(t.entries, thread.threadAt || thread.anchor));
}

// --- Drawing ---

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

// Folds the user opened, by key, so a re-render keeps them open.
const chatOpenFolds = new Set();

function chatFoldAttrs(key) {
  return `data-fold-key="${chatAttr(key)}"${chatOpenFolds.has(key) ? ' open' : ''}`;
}

function chatToolsHtml(tools, key) {
  const items = tools.map(t => `<div class="chat-tool"><span class="chat-tool-name">${escapeHtml(t.name)}</span> <span class="chat-tool-sum">${escapeHtml(t.summary)}</span></div>`).join('');
  return `<details class="chat-tools" ${chatFoldAttrs(key)}><summary>${escapeHtml(toolsLabel(tools))}</summary>${items}</details>`;
}

// --- Questions (AskUserQuestion) ---

const chatLiveQuestions = new Map();  // question id → session waiting on it
const chatQuestionParts = new Map();  // question id → its part, for the click handlers
const chatQuestionDrafts = new Map(); // question id → [{ picks, other }] per question
const chatQuestionSent = new Set();

/** The question a running session waits on: its last reply's, unanswered. */
function chatLiveQuestion(id) {
  const last = chatState.transcripts.get(id)?.messages?.at(-1);
  if (!last || last.role !== 'claude' || last.closed || !chatIsRunning(id)) return null;
  const q = [...last.parts].reverse().find(p => p.kind === 'question');
  return q && !q.answer && !q.skipped ? q : null;
}

function chatQuestionDraft(p) {
  if (!chatQuestionDrafts.has(p.id)) chatQuestionDrafts.set(p.id, p.questions.map(() => ({ picks: [], other: '' })));
  return chatQuestionDrafts.get(p.id);
}

/** One question with nothing else to pick: a click answers it right away. */
const chatQuestionInstant = (p) => p.questions.length === 1 && !p.questions[0].multiSelect;

function chatQuestionHtml(p) {
  chatQuestionParts.set(p.id, p);
  const sent = chatQuestionSent.has(p.id);
  const live = chatLiveQuestions.has(p.id) && !sent;
  const answers = chatQuestionDraft(p);
  const picked = new Set(String(p.answer || '').split(' · '));
  const qs = p.questions.map((q, qi) => {
    const a = answers[qi];
    const opts = q.options.map((o, oi) => {
      const on = live || sent ? a.picks.includes(oi) : picked.has(o.label);
      const mark = q.multiSelect ? `<span class="chat-q-check">${on ? '✓' : ''}</span>` : `<span class="chat-q-num">${oi + 1}</span>`;
      const inner = `${mark}<span class="chat-q-body"><span class="chat-q-label">${escapeHtml(o.label)}</span>${o.description ? `<span class="chat-q-desc">${escapeHtml(o.description)}</span>` : ''}</span>`;
      return live
        ? `<button type="button" class="chat-q-opt is-live${on ? ' is-on' : ''}" data-q-opt="${qi}:${oi}">${inner}</button>`
        : `<div class="chat-q-opt${on ? ' is-on' : ''}">${inner}</div>`;
    }).join('');
    const other = live
      ? `<label class="chat-q-opt chat-q-opt--other${a.other.trim() ? ' is-on' : ''}"><span class="chat-q-num">${q.options.length + 1}</span><input type="text" data-q-other="${qi}" value="${chatAttr(a.other)}" placeholder="Type something else…"></label>`
      : '';
    return `<div class="chat-q">
      ${q.header ? `<span class="chat-q-chip">${escapeHtml(q.header)}</span>` : ''}
      <div class="chat-q-text">${escapeHtml(q.question)}${q.multiSelect ? ' <span class="chat-q-multi">pick one or more</span>' : ''}</div>
      <div class="chat-q-opts">${opts}${other}</div>
    </div>`;
  }).join('');
  let foot;
  if (p.answer) foot = `<div class="chat-q-answer"><span>You answered</span> ${escapeHtml(p.answer)}</div>`;
  else if (p.skipped) foot = '<div class="chat-q-answer chat-q-answer--skipped">Not answered: you wrote a message instead.</div>';
  else if (sent) foot = '<div class="chat-q-answer chat-q-answer--open">Sending your answer…</div>';
  else if (!live) foot = '<div class="chat-q-answer chat-q-answer--skipped">Not answered: the session is not running.</div>';
  else if (chatQuestionInstant(p)) foot = '<div class="chat-q-hint">Click an answer, or type your own and press Enter.</div>';
  else {
    const ready = questionAnswered(p.questions, answers);
    foot = `<div class="chat-q-foot"><button type="button" class="chat-q-send" data-q-send ${ready ? '' : 'disabled'}>Send answer${p.questions.length > 1 ? 's' : ''}</button></div>`;
  }
  return `<div class="chat-question" data-question="${chatAttr(p.id)}"><div class="chat-q-h">Question for you</div>${qs}${foot}</div>`;
}

// --- Permission prompts ---
// "Do you want to proceed?" with Yes / Yes, and don't ask again / No. Claude Code shows it in the
// terminal only, so it is not in the transcript: it is read off the terminal's screen, and an
// answer is the number key the menu itself takes.

const chatPermSent = new Map(); // session id → the prompt answered, until the screen moves on

/** The permission menu a running session shows on its terminal now, or null. */
function chatTerminalPrompt(id) {
  if (!id || !chatIsRunning(id)) return null;
  const term = openSessions.get(id)?.terminal;
  const buf = term?.buffer?.active;
  if (!buf) return null;
  const lines = [];
  for (let y = Math.max(0, buf.length - 60); y < buf.length; y++) lines.push(buf.getLine(y)?.translateToString(true) || '');
  const p = parsePermissionPrompt(lines);
  if (!p) { chatPermSent.delete(id); return null; }
  return { ...p, key: `${p.title}|${p.question}|${p.context}` };
}

function chatPermissionHtml(id) {
  const p = chatTerminalPrompt(id);
  if (!p) return '';
  const sent = chatPermSent.get(id) === p.key;
  const opts = p.options.map(o => {
    const inner = `<span class="chat-q-num">${o.n}</span><span class="chat-q-body"><span class="chat-q-label">${escapeHtml(o.label)}</span></span>`;
    return sent ? `<div class="chat-q-opt${p.selected === o.n ? ' is-on' : ''}">${inner}</div>`
      : `<button type="button" class="chat-q-opt is-live${p.selected === o.n ? ' is-on' : ''}" data-perm-opt="${chatAttr(id)}:${o.n}" data-perm-key="${chatAttr(p.key)}">${inner}</button>`;
  }).join('');
  return `<div class="chat-question chat-question--perm">
    <div class="chat-q-h">Claude asks permission${p.title ? ` · ${escapeHtml(p.title)}` : ''}</div>
    ${p.context ? `<pre class="chat-perm-ctx">${escapeHtml(p.context)}</pre>` : ''}
    <div class="chat-q"><div class="chat-q-text">${escapeHtml(p.question)}</div><div class="chat-q-opts">${opts}</div></div>
    ${sent ? '<div class="chat-q-answer chat-q-answer--open">Sending your answer…</div>' : ''}
  </div>`;
}

function chatBindPermissions() {
  sessionChatEl.querySelectorAll('[data-perm-opt]').forEach(btn => {
    btn.onclick = async () => {
      const [sid, n] = btn.dataset.permOpt.split(':');
      chatPermSent.set(sid, btn.dataset.permKey);
      renderChatMain();
      window.api.sendInput(sid, n);
      // The menu leaves the screen once Claude has the answer; allow a retry if it never does.
      setTimeout(() => { if (chatPermSent.get(sid) === btn.dataset.permKey) { chatPermSent.delete(sid); renderChatMain(); } }, 15000);
    };
  });
}

/** Answers the question in the session's terminal menu, key by key. */
async function chatAnswerQuestion(p) {
  const sid = chatLiveQuestions.get(p.id);
  const answers = chatQuestionDraft(p);
  if (!sid || chatQuestionSent.has(p.id) || !questionAnswered(p.questions, answers)) return;
  chatQuestionSent.add(p.id);
  renderChatMain();
  const session = chatSession(sid);
  // Running in the daemon but without a terminal here (after a restart): attach first.
  if (session && (!openSessions.has(sid) || openSessions.get(sid).closed)) {
    await openSession(session, undefined, { focus: false });
    await new Promise(r => setTimeout(r, 400));
  }
  for (const keys of questionKeys(p.questions, answers)) {
    window.api.sendInput(sid, keys);
    await new Promise(r => setTimeout(r, 250));
  }
  // The transcript shows the answer once Claude has it; allow a retry if it never does.
  setTimeout(() => { if (chatQuestionSent.delete(p.id)) renderChatMain(); }, 20000);
}

function chatBindQuestions() {
  sessionChatEl.querySelectorAll('[data-q-opt]').forEach(btn => {
    btn.onclick = () => {
      const p = chatQuestionParts.get(btn.closest('[data-question]').dataset.question);
      if (!p) return;
      const [qi, oi] = btn.dataset.qOpt.split(':').map(Number);
      const a = chatQuestionDraft(p)[qi];
      if (p.questions[qi].multiSelect) a.picks = a.picks.includes(oi) ? a.picks.filter(x => x !== oi) : [...a.picks, oi];
      else { a.picks = [oi]; a.other = ''; }
      if (chatQuestionInstant(p)) chatAnswerQuestion(p);
      else renderChatMain();
    };
  });
  sessionChatEl.querySelectorAll('[data-q-other]').forEach(input => {
    const box = input.closest('[data-question]');
    const p = chatQuestionParts.get(box.dataset.question);
    if (!p) return;
    const qi = Number(input.dataset.qOther);
    input.oninput = () => {
      const a = chatQuestionDraft(p)[qi];
      a.other = input.value;
      // A single-select question has one answer: typed text replaces the pick.
      if (!p.questions[qi].multiSelect && input.value.trim() && a.picks.length) {
        a.picks = [];
        box.querySelectorAll(`[data-q-opt^="${qi}:"]`).forEach(b => b.classList.remove('is-on'));
      }
      input.closest('.chat-q-opt').classList.toggle('is-on', !!input.value.trim());
      const send = box.querySelector('[data-q-send]');
      if (send) send.disabled = !questionAnswered(p.questions, chatQuestionDraft(p));
    };
    input.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      chatAnswerQuestion(p);
    };
  });
  sessionChatEl.querySelectorAll('[data-q-send]').forEach(btn => {
    btn.onclick = () => { const p = chatQuestionParts.get(btn.closest('[data-question]').dataset.question); if (p) chatAnswerQuestion(p); };
  });
}

/**
 * A reply: questions to the user and the turn's last message show, the steps
 * in between fold into one line each (chat-model.js replyLayout).
 */
function chatPartsHtml(parts, msgKey = '', closed = false) {
  return replyLayout(parts, { closed }).map((block, i) => {
    if (block.kind === 'part') {
      const p = block.part;
      if (p.kind === 'question') return chatQuestionHtml(p);
      if (p.kind === 'text') return `<div class="chat-text jsonl-text">${renderJsonlText(p.text)}</div>`;
      return chatToolsHtml(p.tools, `${msgKey}:${i}`);
    }
    // Only tool calls: the familiar one-line fold, nothing nested.
    if (!block.texts && block.parts.length === 1) return chatToolsHtml(block.parts[0].tools, `${msgKey}:${i}`);
    const inner = block.parts.map((p, j) => p.kind === 'text'
      ? `<div class="chat-text chat-text--step jsonl-text">${renderJsonlText(p.text)}</div>`
      : chatToolsHtml(p.tools, `${msgKey}:${i}:${j}`)).join('');
    return `<details class="chat-steps" ${chatFoldAttrs(`${msgKey}:${i}`)}><summary>${escapeHtml(foldLabel(block))}</summary><div class="chat-steps-body">${inner}</div></details>`;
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
    : chatPartsHtml(m.parts, m.uuid, m.closed);
  let threadLine = '';
  let threadBtn = '';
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
    threadBtn = `<button type="button" class="chat-thread-btn" data-thread-anchor="${chatAttr(m.anchor)}" title="${t ? 'Open the thread' : 'Reply in thread: a side conversation that starts from here, in a session of its own'}">${PICONS.messages(12)}<span>${t ? 'Open thread' : 'Reply in thread'}</span></button>`;
  }
  // The message as written (Claude's replies as markdown), for the copy button.
  const source = m.role === 'user' ? m.text : (m.parts || []).filter(p => p.kind === 'text').map(p => p.text).join('\n\n');
  const copyBtn = source ? `<button type="button" class="chat-thread-btn chat-copy-msg" data-copy-msg="${chatAttr(source)}" title="Copy this message${m.role === 'claude' ? ' as markdown' : ''}"><span>Copy</span></button>` : '';
  const actions = `<span class="chat-head-btns">${copyBtn}${threadBtn}</span>`;
  const threaded = m.role === 'claude' && !inThread && chatState.thread?.anchor === m.anchor;
  return `<div class="chat-msg chat-msg--${m.role}${threaded ? ' chat-msg--threaded' : ''}">
    ${chatAvatar(m.role)}
    <div class="chat-msg-main">
      <div class="chat-msg-head"><span class="chat-msg-name chat-msg-name--${m.role}">${name}</span><span class="chat-msg-time">${escapeHtml(chatTime(m.at))}</span>${actions}</div>
      ${body}${threadLine}
    </div>
  </div>`;
}

function chatComposerHtml(key, placeholder) {
  return `<div class="chat-composer" data-composer="${key}">
    <textarea rows="3" placeholder="${chatAttr(placeholder)}"></textarea>
    <button type="button" class="chat-send" title="${chatAttr(kbdTitle('Send. Shift+Enter for a new line.', 'enter'))}">Send</button>
  </div>`;
}

// --- Reply suggestions: Haiku's quick answers to Claude's last reply (chat-suggest.js), in the quick sends row ---

const chatSuggestions = new Map(); // key -> string[] | null (asked, not back yet)

/** What to ask about: Claude's finished, unanswered last reply in this conversation. */
function chatSuggestInput(id) {
  if (chatIsBusy(id) || chatState.sending.has(id)) return null;
  const msgs = chatState.transcripts.get(id)?.messages || [];
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== 'claude' || last.closed) return null;
  // A question waiting for an answer in the terminal has its own options.
  if (last.parts.some(p => p.kind === 'question' && !p.answer && !p.skipped)) return null;
  const texts = last.parts.filter(p => p.kind === 'text');
  const finals = texts.filter(p => p.final);
  if (!finals.length) return null;
  const reply = finals.map(p => p.text).join('\n\n');
  const prev = [...msgs].reverse().find(m => m.role === 'user');
  return { key: `${id}:${last.anchor}:${reply.length}`, reply, prompt: prev?.text || '' };
}

function chatSuggestHtml(id) {
  const input = chatSuggestInput(id);
  if (!input) return '';
  if (!chatSuggestions.has(input.key)) {
    chatSuggestions.set(input.key, null);
    window.api.suggestChatReplies?.(input.key, { reply: input.reply, prompt: input.prompt }).then(res => {
      chatSuggestions.set(input.key, res?.suggestions || []);
      if (res?.suggestions?.length && chatState.selectedId === id) renderChatMain();
    }).catch(() => chatSuggestions.set(input.key, []));
    return '';
  }
  const list = chatSuggestions.get(input.key);
  if (!list?.length) return '';
  return list.map(t => `<button type="button" class="chat-suggest-btn" data-suggest="${chatAttr(t)}" title="Send this reply">${escapeHtml(t)}</button>`).join('');
}

function chatWorkingHtml(id) {
  if (chatState.sending.has(id)) return '<div class="chat-typing">Sending…</div>';
  return chatIsBusy(id) ? '<div class="chat-typing"><span class="chat-typing-dots"><i></i><i></i><i></i></span>Claude is working</div>' : '';
}

/** Keep what the user typed and where they scrolled across a re-render. */
function chatSnapshot() {
  const snap = { drafts: {}, scroll: {} };
  sessionChatEl.querySelectorAll('.chat-composer').forEach(c => { snap.drafts[c.dataset.composer] = c.querySelector('textarea').value; });
  snap.focused = document.activeElement?.closest?.('#session-chat .chat-composer')?.dataset.composer || null;
  const other = document.activeElement?.closest?.('#session-chat [data-q-other]');
  if (other) snap.other = { q: other.closest('[data-question]').dataset.question, qi: other.dataset.qOther, pos: other.selectionStart };
  sessionChatEl.querySelectorAll('[data-scroll]').forEach(el => {
    snap.scroll[el.dataset.scroll] = { top: el.scrollTop, atEnd: el.scrollHeight - el.scrollTop - el.clientHeight < 40 };
  });
  return snap;
}

function renderChatMain({ scrollToEnd = false } = {}) {
  if (!sessionChatEl || sessionChatEl.style.display === 'none') return;
  const snap = chatSnapshot();
  const session = chatSession(chatState.selectedId);
  if (!session) {
    sessionChatEl.innerHTML = '<div class="chat-empty">This session has no conversation to show.</div>';
    return;
  }
  const id = session.sessionId;
  const t = chatState.transcripts.get(id);
  const threads = chatThreadsOf(id);
  chatLiveQuestions.clear();
  for (const sid of [id, chatState.thread?.sessionId].filter(Boolean)) {
    const q = chatLiveQuestion(sid);
    if (q) chatLiveQuestions.set(q.id, sid);
  }
  const messages = t ? t.messages.map(m => chatMessageHtml(m, { threads })).join('') : '';
  const body = !t ? '<div class="chat-empty">Loading…</div>'
    : t.error ? `<div class="chat-empty">${escapeHtml(t.error)}</div>`
    : messages || '<div class="chat-empty">No messages yet. Write the first one below.</div>';

  sessionChatEl.innerHTML = `
    <div class="chat-pane chat-pane--main">
      <div class="chat-body" data-scroll="main">${body}${chatPermissionHtml(id)}${chatWorkingHtml(id)}</div>
      ${t && !t.error ? `<div class="qs-row">${typeof quickSendsHtml === 'function' ? quickSendsHtml(chatSuggestHtml(id)) : chatSuggestHtml(id)}</div>` : ''}
      ${chatComposerHtml('main', `Message ${sessionTitle(session)}`)}
    </div>
    ${chatThreadPaneHtml(session)}`;

  chatBind(session);
  chatBindQuestions();
  chatBindPermissions();
  if (snap.other) {
    const el = [...sessionChatEl.querySelectorAll('[data-q-other]')].find(i => i.dataset.qOther === snap.other.qi && i.closest('[data-question]').dataset.question === snap.other.q);
    if (el) { el.focus(); el.setSelectionRange(snap.other.pos, snap.other.pos); }
  }
  sessionChatEl.querySelectorAll('.chat-composer').forEach(c => {
    const v = snap.drafts[c.dataset.composer];
    const ta = c.querySelector('textarea');
    if (v) { ta.value = v; chatAutosize(ta); }
    if (snap.focused === c.dataset.composer) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  });
  sessionChatEl.querySelectorAll('[data-scroll]').forEach(el => {
    const was = snap.scroll[el.dataset.scroll];
    if (scrollToEnd || !was || was.atEnd) el.scrollTop = el.scrollHeight;
    else el.scrollTop = was.top;
  });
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
    body += chatPermissionHtml(th.sessionId) + chatWorkingHtml(th.sessionId);
  }
  return `<div class="chat-pane chat-pane--thread">
    <div class="chat-head">
      <div class="chat-head-main"><div class="chat-head-title">Thread</div>
        <div class="chat-head-sub">${escapeHtml(sessionTitle(parent))}</div></div>
      ${th.sessionId ? chatThreadButtons(th.sessionId) : ''}
      <button type="button" class="ws-ghost ws-ghost--sm" data-thread-close title="${chatAttr(kbdTitle('Close the thread', 'esc'))}" ${kbdAttrs('esc')}>${PICONS.x(11)}</button>
    </div>
    <div class="chat-body" data-scroll="thread">
      <div class="chat-thread-root">${rootHtml}</div>
      <div class="chat-thread-sep">${th.sessionId ? 'Replies' : 'New thread'}</div>
      ${body}
    </div>
    ${chatComposerHtml('thread', th.sessionId ? 'Reply…' : 'Start the thread…')}
  </div>`;
}

/** The thread's own session: its terminal, stop while it runs, archive. */
function chatThreadButtons(id) {
  const stop = chatIsRunning(id)
    ? `<button type="button" class="ws-ghost ws-ghost--sm" data-chat-stop="${chatAttr(id)}" title="Stop the thread's session. Your next reply resumes it.">${PICONS.x(11)} Stop</button>`
    : '';
  return `<button type="button" class="ws-ghost ws-ghost--sm" data-open-terminal="${chatAttr(id)}" title="Show the thread's session as its terminal">${PICONS.terminal(12)} Terminal</button>`
    + stop
    + `<button type="button" class="ws-ghost ws-ghost--sm" data-chat-archive="${chatAttr(id)}" title="Archive the thread: stops its session and takes it out of the conversation">${PICONS.archive(12)}</button>`;
}

function chatAutosize(ta) {
  // Grows with the text up to 40% of the chat's height, then scrolls.
  const max = Math.max(160, Math.round((sessionChatEl.clientHeight || 600) * 0.4));
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, max) + 'px';
}

/** Copies text and says so on the button for a moment. */
async function chatCopy(button, text) {
  try { await window.api.writeClipboard(text); } catch { return; }
  const label = button.querySelector('span') || button;
  const was = label.textContent;
  label.textContent = 'Copied';
  setTimeout(() => { label.textContent = was; }, 1200);
}

/** Every code block of a message gets its own Copy button; the message's Copy button copies it whole. */
function chatBindCopy() {
  sessionChatEl.querySelectorAll('.chat-copy-msg').forEach(b => {
    b.onclick = () => chatCopy(b, b.dataset.copyMsg);
  });
  sessionChatEl.querySelectorAll('.chat-text pre').forEach(pre => {
    if (pre.querySelector('.chat-copy-code')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chat-copy-code';
    b.title = 'Copy this block';
    b.textContent = 'Copy';
    b.onclick = () => {
      const clone = pre.cloneNode(true);
      clone.querySelector('.chat-copy-code')?.remove();
      chatCopy(b, clone.textContent.replace(/\n$/, ''));
    };
    pre.classList.add('chat-code');
    pre.appendChild(b);
  });
}

function chatBind(session) {
  chatBindCopy();
  sessionChatEl.querySelectorAll('details[data-fold-key]').forEach(d => {
    d.ontoggle = () => { if (d.open) chatOpenFolds.add(d.dataset.foldKey); else chatOpenFolds.delete(d.dataset.foldKey); };
  });
  sessionChatEl.querySelectorAll('[data-open-terminal]').forEach(b => {
    b.onclick = () => chatOpenTerminal(b.dataset.openTerminal);
  });
  sessionChatEl.querySelectorAll('[data-chat-stop]').forEach(b => {
    b.onclick = async () => { await window.api.stopSession(b.dataset.chatStop); await pollActiveSessions(); renderChatMain(); };
  });
  sessionChatEl.querySelectorAll('[data-suggest]').forEach(b => {
    b.onclick = () => {
      const ta = sessionChatEl.querySelector('[data-composer="main"] textarea');
      if (!ta) return;
      ta.value = b.dataset.suggest;
      chatSend('main', ta);
    };
  });
  sessionChatEl.querySelectorAll('[data-chat-archive]').forEach(b => {
    b.onclick = () => chatArchiveThread(b.dataset.chatArchive);
  });
  sessionChatEl.querySelectorAll('[data-thread-anchor]').forEach(b => {
    b.onclick = () => openChatThread(session.sessionId, b.dataset.threadAnchor);
  });
  sessionChatEl.querySelectorAll('[data-thread-open]').forEach(b => {
    b.onclick = () => openChatThread(session.sessionId, b.dataset.anchor, b.dataset.threadOpen);
  });
  const close = sessionChatEl.querySelector('[data-thread-close]');
  if (close) close.onclick = closeChatThread;
  sessionChatEl.querySelectorAll('.chat-composer').forEach(c => {
    const ta = c.querySelector('textarea');
    const send = () => chatSend(c.dataset.composer, ta);
    ta.oninput = () => chatAutosize(ta);
    ta.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
      else if (e.key === 'Escape' && c.dataset.composer === 'thread') { e.preventDefault(); closeChatThread(); }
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
  focusChatComposer('thread');
}

function closeChatThread() {
  chatState.thread = null;
  renderChatMain();
  focusChatComposer('main');
}

/** Reply in a thread on Claude's latest reply (its existing thread, or a new one). */
function replyInThreadToLatest() {
  const msgs = chatState.transcripts.get(chatState.selectedId)?.messages || [];
  const last = [...msgs].reverse().find(m => m.role === 'claude');
  if (last) openChatThread(chatState.selectedId, last.anchor);
}

/** A thread's session in the terminal view. */
async function chatOpenTerminal(id) {
  const session = chatSession(id);
  if (!session) return;
  setSessionViewMode('terminal');
  await openSession(session);
}

async function chatArchiveThread(id) {
  const session = chatSession(id);
  if (!session) return;
  await toggleArchiveSession(session);
  if (chatState.thread?.sessionId === id) chatState.thread = null;
  setTimeout(() => renderChatMain(), 300);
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
  sessionChatEl.appendChild(bar);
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
  if (sessionChatEl.style.display === 'none') { stopChatTimer(); return; }
  if (!sessionChatEl.offsetParent) return; // another tab covers it
  const changed = await chatRefreshOpen();
  // Busy and running come from elsewhere; re-render when they change too.
  const ids = [chatState.selectedId, chatState.thread?.sessionId].filter(Boolean);
  const states = ids.map(i => `${chatIsBusy(i)}${chatIsRunning(i)}${chatTerminalPrompt(i)?.key || ''}${chatPermSent.get(i) || ''}`).join();
  if (changed || states !== chatLastStates) {
    chatLastStates = states;
    renderChatMain();
  }
}

function startChatTimer() {
  if (!chatState.timer) chatState.timer = setInterval(chatTick, CHAT_REFRESH_MS);
}

function stopChatTimer() {
  clearInterval(chatState.timer);
  chatState.timer = null;
}

// The switch lives in the session header.
(function installViewModeButton() {
  const controls = document.getElementById('terminal-header-controls');
  if (!controls || document.getElementById('terminal-view-mode-btn')) return;
  const btn = document.createElement('button');
  btn.id = 'terminal-view-mode-btn';
  btn.type = 'button';
  btn.onclick = toggleSessionViewMode;
  controls.insertBefore(btn, controls.firstChild.nextSibling);
  paintViewModeButton();
})();
