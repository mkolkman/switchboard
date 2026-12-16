// --- Help Scout tab: the support inbox, worked from Switchboard ---
// The sidebar groups the conversations the way Help Scout's folders do
// (Unassigned, Mine, Assigned, Closed, Spam), plus the suggestions the
// customer-support skill saved to log later. The main area is one
// conversation: its threads, its status and assignee, a note, and your
// reply, saved as a draft or sent (after a confirm) with the status it leaves
// the conversation in. Main does the API calls: helpscout.js, or
// support-desk.js when Settings picks Support Desk; the inbox says which
// (app), and the tab names that app where it says Help Scout.
// Depends on: utils.js (escapeHtml, formatDate), projects-view.js (PICONS,
// showContextMenu), dialogs.js (resolveDefaultSessionOptions), app.js
// (launchNewSession, openSession, encodeProjectPath), project-github-view.js
// (prSessionRowInner, refreshPrLastMessage, prSessionLabels, currentSession).

const helpscoutViewContent = document.getElementById('helpscout-content');
const helpscoutViewer = document.getElementById('helpscout-viewer');
const HELPSCOUT_VIEW_REFRESH_MS = 2 * 60 * 1000;
const HELPSCOUT_GROUPS = [
  { id: 'unassigned', label: 'Unassigned', hint: 'Open conversations nobody has' },
  { id: 'mine', label: 'Mine', hint: 'Open conversations assigned to you' },
  { id: 'assigned', label: 'Assigned', hint: 'Open conversations assigned to someone else' },
  { id: 'closed', label: 'Closed', hint: 'The most recently closed conversations' },
  { id: 'spam', label: 'Spam', hint: 'The most recent spam' },
];
const HELPSCOUT_STATUSES = ['active', 'pending', 'closed', 'spam'];
// What you have seen survives a restart, so a ticket that came in while
// Switchboard was closed is still marked (helpscoutLoadSeen).
const HELPSCOUT_SEEN_KEY = 'helpscoutSeen';
// The skill that logs each kind of suggestion; the rest go back to customer-support.
const HELPSCOUT_LOG_SKILLS = {
  faq: '/movelab-claude-skills:log-nohrd-faq',
  feature: '/movelab-claude-skills:log-feature-request',
  incident: '/movelab-claude-skills:log-machine-incident',
};
const HELPSCOUT_SUPPORT_SKILL = '/movelab-claude-skills:customer-support';

const helpscoutViewState = {
  inbox: null, error: null, loading: false, timer: null,
  mailbox: null, // a mailbox id to show only that one, or null for all
  collapsed: new Set(['closed', 'spam']),
  selectedId: null, conversation: null, convError: null, convLoading: false,
  composer: 'reply', busy: null, notice: null,
  scrolledTo: null, // the conversation last scrolled to its end, on opening it
  splitSession: null, // the session shown beside the ticket
  splitHiddenFor: null, // a ticket whose session was hidden by hand
  generating: null, // a draft session at work: { conversation, session, state }
  generated: null, // its reply, on its way into the box: { conversation, text }
  draftExtras: new Map(), // conversation id → the extra info typed for Claude
  fields: new Map(), // "conversation:field" → what is typed in To, Cc, Bcc and the forward's fields, kept across repaints
  htmlShown: new Map(), // message id → its own HTML once read, or null while it is read ("Show original formatting")
  customerEdit: null, // the customer form while it is open: { conversation, email, name }
  search: { q: '', results: null, total: null, loading: false, error: null },
  inboxGen: 0, // bumped when the app changes, so an inbox read from the old app is dropped
  app: null, // the app Settings picks, before the inbox says so (helpscoutApp)
  seen: null, // conversation id → its key when last opened (helpscout-new.js), or null before the first load
  seenFor: null, // the app `seen` belongs to: each app has its own ticket ids
};

// Settings' choice (support-backend.js BACKEND_SETTING) by the name the apps give themselves.
const HELPSCOUT_APP_NAMES = { helpscout: 'Help Scout', 'support-desk': 'Support Desk' };
const helpscoutAppName = (backend) => HELPSCOUT_APP_NAMES[backend] || 'Help Scout';

// Read at start: a session's ticket chip needs to know the app before the tab is ever opened.
window.api.getSetting('supportBackend').then((backend) => {
  if (!helpscoutViewState.app) helpscoutViewState.app = helpscoutAppName(backend);
}).catch(() => {});

// Help Scout keeps the key it always had; another app gets its own.
const helpscoutSeenStorageKey = (app) => (app === 'Help Scout' ? HELPSCOUT_SEEN_KEY : `${HELPSCOUT_SEEN_KEY}:${app}`);

function helpscoutLoadSeen(app) {
  try { return JSON.parse(localStorage.getItem(helpscoutSeenStorageKey(app)) || 'null'); } catch { return null; }
}
function helpscoutSaveSeen() {
  const s = helpscoutViewState;
  if (!s.seenFor) return;
  try { localStorage.setItem(helpscoutSeenStorageKey(s.seenFor), JSON.stringify(s.seen || {})); } catch {}
}

/** Opening a conversation marks it seen as it is in the list now. */
function helpscoutMarkSeen(id) {
  const s = helpscoutViewState;
  const conv = s.inbox?.conversations?.find(c => c.id === id);
  if (!conv) return;
  s.seen = s.seen || {};
  if (s.seen[id] === helpscoutSeenKey(conv)) return;
  s.seen[id] = helpscoutSeenKey(conv);
  helpscoutSaveSeen();
  paintHelpscoutBadge();
}

function helpscoutNew() {
  const s = helpscoutViewState;
  return helpscoutNewSummary(s.inbox?.conversations, s.seen || {});
}

// On the tab, or on the ••• button while the tab sits in its menu, like the
// Production tab's alert dot (grafana-view.js). The tooltip says what is new.
function paintHelpscoutBadge() {
  const tab = document.querySelector('.sidebar-tab[data-tab="helpscout"]');
  if (!tab) return;
  const summary = helpscoutNew();
  const base = tab.dataset.baseTitle || (tab.dataset.baseTitle = tab.title);
  const text = helpscoutNewText(summary);
  tab.title = text ? `${base}\n${text}` : base;
  document.querySelectorAll('.hsv-tab-badge').forEach(b => b.remove());
  if (!summary.ids.size) return;
  const more = document.getElementById('sidebar-more-btn');
  const host = tab.style.display === 'none' && more ? more : tab;
  host.insertAdjacentHTML('beforeend', `<span class="hsv-tab-badge${summary.mine ? ' hsv-tab-badge--mine' : ''}"></span>`);
}

const hsvAttr = (value) => escapeHtml(value).replace(/"/g, '&quot;');

/** The app the tab works on now: Help Scout, or Support Desk (support-backend.js). */
const helpscoutApp = () => helpscoutViewState.inbox?.app || helpscoutViewState.app || helpscoutViewState.conversation?.app || 'Help Scout';

/** Settings switched the app to `backend`: its tickets have other ids, so start over (settings-panel.js). */
function helpscoutBackendChanged(backend) {
  const s = helpscoutViewState;
  s.app = helpscoutAppName(backend);
  // Ticket statuses read from the other app say nothing about this one's ids (session-context.js).
  if (typeof sessionCtxTickets !== 'undefined') sessionCtxTickets.clear();
  // A read still on its way is the old app's: drop it (loadHelpscoutView), and read anew.
  s.inboxGen++;
  Object.assign(s, { search: { q: '', results: null, total: null, loading: false, error: null }, seen: null, seenFor: null, inbox: null, error: null, loading: false, mailbox: null, selectedId: null, conversation: null, convError: null, notice: null, generating: null, generated: null });
  // Ticket chips on sessions now open here or on the web (session-context.js).
  if (typeof refreshSessionContextViews === 'function') refreshSessionContextViews(activeSessionId);
  if (activeTab === 'helpscout') { showHelpscoutView(); }
}

/** "3h", "2d": how long ago, short, for the list. */
function helpscoutAgo(iso) {
  if (!iso) return '';
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 60) return `${mins}m`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h`;
  return `${Math.round(mins / 1440)}d`;
}

/** Thread text with its links clickable; everything else escaped. */
function helpscoutLinkify(text) {
  return escapeHtml(text).replace(/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)]/g, url => `<a class="hsv-link" href="${url}">${url}</a>`);
}

async function loadHelpscoutView({ quiet = false } = {}) {
  if (helpscoutViewState.loading) return;
  helpscoutViewState.loading = true;
  if (!quiet) renderHelpscoutViewList();
  const gen = helpscoutViewState.inboxGen;
  const result = await window.api.getHelpscoutInbox().catch(err => ({ error: err?.message || String(err) }));
  // The app changed meanwhile: these are the other app's tickets, and a new read has started.
  if (gen !== helpscoutViewState.inboxGen) return;
  helpscoutViewState.loading = false;
  if (result?.error) helpscoutViewState.error = result.error;
  else {
    const s = helpscoutViewState;
    s.error = null;
    s.inbox = result;
    s.app = result.app || s.app;
    const app = helpscoutApp();
    if (s.seenFor !== app) { s.seen = helpscoutLoadSeen(app); s.seenFor = app; }
    s.seen = helpscoutSeenAfterLoad(result.conversations, s.seen);
    helpscoutSaveSeen();
    // What is on screen is seen, also when it changed under you (a reply you sent, an assign).
    if (activeTab === 'helpscout' && s.selectedId) helpscoutMarkSeen(s.selectedId);
  }
  paintHelpscoutBadge();
  renderHelpscoutViewList();
}

// The markers need the inbox while the tab is closed too; the open tab reads
// it on its own timer (showHelpscoutView).
setTimeout(() => loadHelpscoutView({ quiet: true }), 15000);
setInterval(() => { if (activeTab !== 'helpscout') loadHelpscoutView({ quiet: true }); }, HELPSCOUT_VIEW_REFRESH_MS);

async function openHelpscoutConversation(id, { quiet = false } = {}) {
  const s = helpscoutViewState;
  if (s.selectedId !== id) { s.conversation = null; s.notice = null; s.composer = 'reply'; s.customerEdit = null; }
  s.selectedId = id;
  helpscoutMarkSeen(id);
  s.convLoading = true;
  renderHelpscoutViewList();
  if (!quiet) renderHelpscoutViewMain();
  const result = await window.api.getHelpscoutConversation(id).catch(err => ({ error: err?.message || String(err) }));
  if (s.selectedId !== id) return;
  s.convLoading = false;
  if (result?.error) s.convError = result.error;
  else { s.convError = null; s.conversation = result; }
  renderHelpscoutViewMain();
  // The ticket's own session comes along; another ticket's goes.
  if (!quiet || !s.splitSession) showHelpscoutTicketSession(id);
}

/** Run a write, then read the conversation and the list again. */
async function helpscoutViewWrite(label, call, done) {
  const s = helpscoutViewState;
  s.busy = label;
  s.notice = null;
  renderHelpscoutViewMain();
  const result = await call().catch(err => ({ error: err?.message || String(err) }));
  s.busy = null;
  s.notice = result?.error ? { bad: true, text: result.error } : { text: done };
  if (s.selectedId) await openHelpscoutConversation(s.selectedId, { quiet: true });
  loadHelpscoutView({ quiet: true });
  // A new status shows on the labels of the ticket's sessions (session-context.js).
  if (typeof refreshSessionContextViews === 'function') refreshSessionContextViews(activeSessionId);
  return !result?.error;
}

// --- Sending a reply ---

/**
 * The status a sent reply leaves the conversation in. As on Support Desk's site most replies finish a
 * ticket, so it starts on Closed and is chosen anew for every reply (Help Scout keeps its Pending).
 */
function helpscoutSendStatus(c) {
  return helpscoutField(c.id, 'rstatus', c.features?.noteTriage ? 'closed' : 'pending');
}

/** A row of status buttons, the chosen one filled: a radio group like the site's. `name` says which one it is. */
function helpscoutSegments(name, options, value, busy = '', colored = false) {
  return `<span class="hsv-seg" role="radiogroup" aria-label="${hsvAttr(name)}">${options.map(o => `<button type="button" role="radio" aria-checked="${o === value}" class="hsv-seg-b${o === value ? ' on' : ''}${colored ? ` hsv-seg--${o}` : ''}" data-seg="${name}" data-value="${o}"${busy}>${o[0].toUpperCase() + o.slice(1)}</button>`).join('')}</span>`;
}

/** The tags of a ticket as chips you can remove, and a field to add one (suggesting the tags on the other tickets). */
function helpscoutTagsHtml(c, busy) {
  const known = [...new Set((helpscoutViewState.inbox?.conversations || []).flatMap(x => x.tags || []))].sort();
  return `<div class="hsv-tags-edit">${c.tags.map(t => `<span class="hsv-tag hsv-tag--edit">${escapeHtml(t)}<button type="button" class="hsv-tag-x" data-tag-remove="${hsvAttr(t)}"${busy} title="Remove this tag">×</button></span>`).join('')}
    <input type="text" id="hsv-tag-input" class="hsv-tag-input" list="hsv-tag-list" placeholder="Add a tag" spellcheck="false" autocomplete="off"${busy}>
    <datalist id="hsv-tag-list">${known.filter(t => !c.tags.includes(t)).map(t => `<option value="${hsvAttr(t)}"></option>`).join('')}</datalist></div>`;
}

/** The first colleague @mentioned in a text, not counting the writer: the same handles Support Desk tells in Slack. */
function helpscoutFirstMentioned(text, people, meId) {
  for (const [, handle] of text.matchAll(/(?<![\w@.])@([a-z0-9_-]+)/gi)) {
    const person = people.find(p => p.mention && p.mention.toLowerCase() === handle.toLowerCase() && p.id !== meId);
    if (person) return person;
  }
  return null;
}

/** Under a note: who gets the ticket and the status it is left in, both the ticket's own unless changed (as on the site). */
function helpscoutNoteTriageHtml(c, people, meId, busy) {
  const assignee = helpscoutField(c.id, 'nassignee', c.assignee?.id ?? '');
  const mention = helpscoutFirstMentioned(helpscoutField(c.id, 'ntext', ''), people, meId);
  return `<label class="hsv-control">Assign to <select id="hsv-note-assignee"${busy}><option value="">Unassigned</option>${people.map(p => `<option value="${p.id}"${String(assignee) === String(p.id) ? ' selected' : ''}>${escapeHtml(p.name)}${mention?.id === p.id && p.id !== c.assignee?.id ? ` · from @${escapeHtml(p.mention)}` : ''}</option>`).join('')}</select></label>
    <div class="hsv-control">then ${helpscoutSegments('nstatus', ['active', 'pending', 'closed'], helpscoutField(c.id, 'nstatus', c.status), busy)}</div>
    <span class="ws-flex"></span>`;
}

/** Sends the reply box to the customer, after a confirm; an existing draft is the one sent (helpscout.js sendReply). */
async function sendHelpscoutReplyNow(c, draft, text, status, rcpt = null) {
  if (!text.trim()) return;
  const to = rcpt ? rcpt.to.join(', ') : c.customer.name ? `${c.customer.name} <${c.customer.email}>` : c.customer.email;
  if (rcpt && !rcpt.to.length) { helpscoutViewState.notice = { bad: true, text: 'Fill in who the reply goes to.' }; renderHelpscoutViewMain(); return; }
  const copies = rcpt ? [rcpt.cc.length ? `Cc: ${rcpt.cc.join(', ')}` : '', rcpt.bcc.length ? `Bcc: ${rcpt.bcc.join(', ')}` : ''].filter(Boolean).join('\n') : '';
  if (!confirm(`Send this reply to ${to} now?${copies ? `\n${copies}` : ''}\n\n#${c.number}: ${c.subject}\nThe conversation is then set to ${status}${c.assignee || !c.features?.noteTriage ? '' : ' and assigned to you'}.`)) return;
  if (await helpscoutViewWrite('send', () => window.api.sendHelpscoutReply(c.id, { threadId: draft?.id || null, text, status, ...(rcpt || {}) }), 'Reply sent.')) {
    helpscoutClearFields(c.id);
    helpscoutViewState.composerKept = null;
    renderHelpscoutViewMain();
  }
}

// --- To, Cc, Bcc and the forward's fields (Support Desk) ---

/** What is typed in a field of this conversation, else `fallback`. */
function helpscoutField(convId, name, fallback = '') {
  const key = `${convId}:${name}`;
  return helpscoutViewState.fields.has(key) ? helpscoutViewState.fields.get(key) : fallback;
}

function helpscoutClearFields(convId) {
  for (const key of [...helpscoutViewState.fields.keys()]) if (key.startsWith(`${convId}:`)) helpscoutViewState.fields.delete(key);
}

/** Who a reply goes to: as typed, else the draft's, else Support Desk's defaults. */
function helpscoutReplyRecipients(c) {
  const saved = c.drafts?.reply?.to?.length ? c.drafts.reply : { to: c.replyTo?.to || [], cc: c.replyTo?.cc || [], bcc: [] };
  const line = (name, list) => helpscoutField(c.id, name, (list || []).join(', '));
  return { to: line('to', saved.to), cc: line('cc', saved.cc), bcc: line('bcc', saved.bcc) };
}

const helpscoutRecipientLists = (r) => ({ to: helpscoutAddressList(r.to), cc: helpscoutAddressList(r.cc), bcc: helpscoutAddressList(r.bcc) });

function helpscoutAddressRow(label, name, value, hint = '') {
  return `<label class="hsv-rcpt"><span class="hsv-rcpt-l">${label}</span><input type="text" class="hsv-rcpt-input" data-field="${name}" value="${hsvAttr(value)}" spellcheck="false" autocomplete="off" placeholder="${hsvAttr(hint)}"></label>`;
}

const HELPSCOUT_FORWARD_NOTICE = (c, me) => `Hi${c.customer.name ? ` ${c.customer.name.split(' ')[0]}` : ''},\n\nWe have passed your question on to the right support team. They will get back to you directly.\n\nBest regards,\n${(me || '').split(' ')[0]}`;

/** Suggestions under an address field while typing; ↑ ↓ and Enter or Tab pick one. */
function bindHelpscoutAddressInput(input, purpose) {
  const holder = input.closest('.hsv-rcpt');
  let list = [];
  let index = 0;
  let timer = null;
  let asked = 0;
  const close = () => { holder.querySelector('.hsv-addr-pop')?.remove(); list = []; };
  const pick = (a) => {
    input.value = helpscoutReplaceLastAddress(input.value, a.value);
    input.dispatchEvent(new Event('input'));
    close();
    input.focus();
  };
  const paint = () => {
    holder.querySelector('.hsv-addr-pop')?.remove();
    if (!list.length) return;
    const box = document.createElement('div');
    box.className = 'hsv-mention hsv-addr-pop';
    box.innerHTML = list.map((a, i) => `<button type="button" class="hsv-mention-row${i === index ? ' active' : ''}" data-i="${i}"><span>${escapeHtml(a.label)}</span>${a.hint ? `<span class="gh-muted">${escapeHtml(a.hint)}</span>` : ''}</button>`).join('');
    box.querySelectorAll('.hsv-mention-row').forEach(row => { row.onmousedown = (e) => { e.preventDefault(); pick(list[Number(row.dataset.i)]); }; });
    holder.appendChild(box);
  };
  input.addEventListener('input', (e) => {
    if (!e.isTrusted) return;
    clearTimeout(timer);
    const q = helpscoutLastAddressToken(input.value);
    if (q.length < 2) { close(); return; }
    timer = setTimeout(async () => {
      const ask = ++asked;
      const result = await window.api.suggestHelpscoutAddresses(q, purpose).catch(() => null);
      if (ask !== asked || document.activeElement !== input) return;
      const typed = new Set(helpscoutAddressList(input.value).map(a => a.toLowerCase()));
      list = (result?.addresses || []).filter(a => !typed.has(String(a.value).toLowerCase())).slice(0, 8);
      index = 0;
      paint();
    }, 180);
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (!list.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      index = (index + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      paint();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pick(list[index]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
}

// --- Sessions ---

// --- Sessions on a ticket ---
// A session started from a ticket (its Claude session, or logging one of its
// suggestions) stays linked to it: the ticket lists it with its state and last
// step (the PR panel's rows, project-github-view.js), the session header links
// back to the ticket, and when the session closes the ticket comes back.
// A link names its app: after Settings switches apps, the other app's tickets
// have ids this one does not know, so they open on the web instead.

const HELPSCOUT_SESSIONS_KEY = 'helpscoutSessionLinks';
const HELPSCOUT_SESSIONS_KEEP = 300;
const helpscoutSessionLinks = new Map(); // sessionId → { conversation, number, subject, app, url }
let helpscoutSessionTicker = null;

window.api.getSetting(HELPSCOUT_SESSIONS_KEY).then((saved) => {
  for (const [id, link] of Object.entries(saved || {})) helpscoutSessionLinks.set(id, link);
}).catch(() => {});

function linkHelpscoutSession(sessionId, conv) {
  helpscoutSessionLinks.delete(sessionId);
  // Help Scout's ticket has no app of its own; the inbox it came from does.
  helpscoutSessionLinks.set(sessionId, { conversation: conv.id, number: conv.number, subject: conv.subject, app: conv.app || helpscoutApp(), url: conv.url || null });
  const kept = [...helpscoutSessionLinks].slice(-HELPSCOUT_SESSIONS_KEEP);
  window.api.setSetting(HELPSCOUT_SESSIONS_KEY, Object.fromEntries(kept)).catch(() => {});
}

/** The ticket a session works on, or null. */
function helpscoutLinkFor(sessionId) {
  return helpscoutSessionLinks.get(sessionId) || null;
}

/** The app a link's ticket is in; links made before Support Desk are Help Scout's. */
const helpscoutLinkApp = (link) => link.app || 'Help Scout';

/** Whether a link's ticket is in the app the tab works on now, so its id means something there. */
const helpscoutLinkHere = (link) => helpscoutLinkApp(link) === helpscoutApp();

/** A link's ticket: in the tab when it is this app's, else on its app's website. */
function openHelpscoutLink(link) {
  if (helpscoutLinkHere(link)) { openHelpscoutTicket(link.conversation); return; }
  // Older Help Scout links kept no URL; Help Scout's page is found by the id and number (helpscout.js).
  const url = link.url || (helpscoutLinkApp(link) === 'Help Scout' ? `https://secure.helpscout.net/conversation/${link.conversation}/${link.number}` : null);
  if (url) window.api.openExternal(url);
}

/** A ticket's sessions that still exist, newest first. */
function helpscoutSessionIds(conversationId) {
  return [...helpscoutSessionLinks].filter(([, link]) => link.conversation === conversationId && helpscoutLinkHere(link)).map(([id]) => id)
    .filter(id => openSessions.has(id) || sessionMap.has(id)).reverse();
}

/** Show a ticket in the Help Scout tab, from anywhere. */
function openHelpscoutTicket(conversationId) {
  const tab = document.querySelector('.sidebar-tab[data-tab="helpscout"]');
  if (tab && activeTab !== 'helpscout') tab.click();
  // Already the tab, with a session drawn over it: put the ticket back.
  else showHelpscoutView();
  openHelpscoutConversation(conversationId);
}

/** A linked session closed while on screen: show its ticket again. */
function returnToHelpscoutTicket(sessionId) {
  const link = helpscoutLinkFor(sessionId);
  if (link && helpscoutLinkHere(link) && (activeTab === 'sessions' || activeTab === 'helpscout')) openHelpscoutTicket(link.conversation);
}

async function helpscoutViewSession(conv, prompt, label, { focus = true, background = null } = {}) {
  const folder = await window.api.getChatFolder();
  if (!folder || folder.error) { alert(`Could not create the chat folder: ${folder?.error || 'unknown error'}`); return; }
  const target = { folder: encodeProjectPath(folder), projectPath: folder, sessions: [] };
  const options = await resolveDefaultSessionOptions(target);
  options.runtime = 'claude';
  if (prompt) options.initialPrompt = prompt;
  withBackground(options, background);
  delete options.worktree;
  delete options.worktreeName;
  // Started from the Help Scout tab it opens beside the ticket (session-context.js).
  const origin = sessionPlaceHere();
  const sessionId = await launchNewSession(target, options, { focus });
  if (!sessionId) return null;
  linkHelpscoutSession(sessionId, conv);
  rememberSessionOrigin(sessionId, origin);
  prSessionLabels.set(sessionId, label);
  refreshSessionContextViews(sessionId);
  if (activeTab === 'helpscout' && helpscoutViewState.selectedId === conv.id) renderHelpscoutViewMain();
  return sessionId;
}

let helpscoutSupportStarting = false;

async function helpscoutSupportSession(conv) {
  if (helpscoutSupportStarting) return;
  helpscoutSupportStarting = true;
  // The skill reads the ticket as text; its screenshots go along as files.
  const saved = await window.api.getHelpscoutSessionAttachments(conv.id).catch(err => ({ error: err?.message || String(err) }));
  const attachments = saved?.error ? `\n\nSwitchboard could not save the ticket's attachments: ${saved.error}` : saved?.prompt || '';
  // No first message: the ticket is in the background and the session waits for you (session-background.js).
  await helpscoutViewSession(conv, null, `Support on #${conv.number}`, { background: ticketBackground(conv, HELPSCOUT_SUPPORT_SKILL, attachments) }).catch(() => null);
  helpscoutSupportStarting = false;
}

function helpscoutLogSession(sug) {
  const skill = HELPSCOUT_LOG_SKILLS[sug.kind];
  const close = `When it is logged, mark suggestion ${sug.id} as logged with the customer-support skill's helpscout_api.py: \`close ${sug.id}\`.`;
  helpscoutViewSession({ id: sug.conversation, number: sug.number, subject: sug.subject }, skill
    ? `${skill} ${sug.text}\n\nFrom Help Scout ticket #${sug.number} (${sug.url}). ${close}`
    : `${HELPSCOUT_SUPPORT_SKILL} Log this saved ${sug.kind} suggestion from Help Scout ticket #${sug.number} (${sug.url}):\n\n${sug.text}\n\n${close}`, `Logging the ${sug.kind} from #${sug.number}`);
}

function helpscoutSessionsSection(conv) {
  const ids = helpscoutSessionIds(conv.id);
  if (!ids.length) return '';
  return `<div class="gh-sec gh-sessions hsv-sessions"><div class="gh-sec-h">Claude on this ticket</div>${ids.map(id =>
    `<div class="gh-sess-row" data-session="${hsvAttr(id)}">${prSessionRowInner(id)}</div>`).join('')}</div>`;
}

function bindHelpscoutSessionRow(row) {
  row.querySelector('[data-act="open"]').onclick = () => {
    const session = currentSession(row.dataset.session);
    if (!session) return;
    rememberSessionOrigin(row.dataset.session);
    openSession(session);
  };
}

// --- A ticket's Claude session beside it ---
// In this tab a shown session sits on the right of the ticket instead of
// covering it (session-context.js); the header's Hide puts the ticket back
// alone until a session of it is opened again.

registerSessionSplit('helpscout', {
  viewer: () => helpscoutViewer,
  className: 'hsv-split',
  onShown: (sessionId) => {
    helpscoutViewState.splitSession = sessionId;
    helpscoutViewState.splitHiddenFor = null;
    if (helpscoutViewState.conversation) renderHelpscoutViewMain();
  },
  onLeave: () => { helpscoutViewState.splitSession = null; },
  hide: () => {
    helpscoutViewState.splitHiddenFor = helpscoutViewState.selectedId;
    leaveSessionSplit();
    renderHelpscoutViewMain();
  },
});

function leaveHelpscoutSplit() {
  leaveSessionSplit();
  helpscoutViewState.splitSession = null;
}

/** A ticket's newest running session beside it, or the ticket alone (also after Hide). */
function showHelpscoutTicketSession(conversationId) {
  // A draft session stays out of sight until "Writing reply…" or its row opens it.
  const id = helpscoutViewState.splitHiddenFor === conversationId ? null
    : helpscoutSessionIds(conversationId).find(sid => openSessions.has(sid) && !openSessions.get(sid).closed && !helpscoutDraftSessions.has(sid));
  if (id) showSession(id);
  else leaveHelpscoutSplit();
}

// Every 3 s while a ticket with sessions is on screen: redraw just its rows.
function tickHelpscoutSessions() {
  clearInterval(helpscoutSessionTicker);
  helpscoutSessionTicker = setInterval(async () => {
    const rows = helpscoutViewer.querySelectorAll('.hsv-sessions .gh-sess-row');
    if (activeTab !== 'helpscout' || !rows.length) { clearInterval(helpscoutSessionTicker); helpscoutSessionTicker = null; return; }
    for (const row of rows) {
      await refreshPrLastMessage(row.dataset.session);
      const html = prSessionRowInner(row.dataset.session);
      if (row.innerHTML !== html) { row.innerHTML = html; bindHelpscoutSessionRow(row); }
    }
  }, 3000);
}

async function helpscoutSetSuggestion(sid, status) {
  const result = await window.api.setHelpscoutSuggestion(sid, status).catch(err => ({ error: err?.message || String(err) }));
  if (result?.error) { alert(result.error); return; }
  const s = helpscoutViewState;
  if (s.inbox) s.inbox.suggestions = result.suggestions;
  if (s.conversation) s.conversation.suggestions = result.suggestions.filter(x => x.conversation === s.conversation.id);
  renderHelpscoutViewList();
  renderHelpscoutViewMain();
}

// --- Sidebar ---

function helpscoutViewRow(c, selectedId, isNew = false) {
  const who = c.group === 'assigned' && c.assignee ? c.assignee.name : c.customer.name || c.customer.email;
  const ago = helpscoutAgo(c.group === 'closed' || c.group === 'spam' ? c.updatedAt : c.waitingSince || c.updatedAt);
  // A teal dot: waiting for an answer from us (Active), as in Support Desk's list.
  const waiting = c.status === 'active' && c.group !== 'closed' && c.group !== 'spam';
  return `<div class="ghv-row${c.id === selectedId ? ' selected' : ''}${isNew ? ' hsv-row--new' : ''}" data-conv="${c.id}" title="${hsvAttr(`${isNew ? 'New since you last opened it\n' : ''}${waiting ? 'Waiting for us\n' : ''}#${c.number} ${c.subject}\n${c.preview}`)}">
      <div class="ghv-row-title">${waiting ? '<span class="hsv-waiting"></span>' : ''}${escapeHtml(c.subject)}</div>
      <div class="ghv-row-meta"><span class="ghv-row-ref">#${c.number}</span><span class="ghv-row-author">${escapeHtml(who)}</span>
        ${c.status === 'pending' ? '<span class="hsv-pending">pending</span>' : ''}${(c.tags || []).slice(0, 2).map(t => `<span class="hsv-tag hsv-tag--row">${escapeHtml(t)}</span>`).join('')}<span class="ws-flex"></span><span class="gh-muted">${escapeHtml(ago)}</span></div>
    </div>`;
}

function helpscoutSuggestionRow(sug) {
  return `<div class="ghv-row hsv-sug-row" data-sug-conv="${hsvAttr(sug.conversation)}" title="${hsvAttr(sug.text)}">
      <div class="ghv-row-title">${escapeHtml(sug.text.split('\n')[0])}</div>
      <div class="ghv-row-meta"><span class="hsv-kind hsv-kind--${hsvAttr(sug.kind)}">${escapeHtml(sug.kind)}</span><span class="ghv-row-ref">#${sug.number}</span></div>
    </div>`;
}

function renderHelpscoutViewList() {
  if (!helpscoutViewContent) return;
  const s = helpscoutViewState;
  const inbox = s.inbox;
  const status = s.loading ? 'Loading…' : inbox?.fetchedAt ? `Updated ${escapeHtml(formatDate(new Date(inbox.fetchedAt)))}` : '';
  const convs = (inbox?.conversations || []).filter(c => !s.mailbox || c.mailboxId === s.mailbox);
  const fresh = helpscoutNew().ids;
  const groups = HELPSCOUT_GROUPS.map(g => {
    const items = convs.filter(c => c.group === g.id);
    const open = !s.collapsed.has(g.id);
    const newCount = items.filter(c => fresh.has(c.id)).length;
    return `<div class="ghv-section"><div class="ghv-section-h hsv-group-h" data-group="${g.id}" title="${hsvAttr(g.hint)}"><span class="hsv-arrow${open ? '' : ' shut'}">${PICONS.chevronDown(9)}</span>${escapeHtml(g.label)}<span class="ghv-count">${items.length}</span>${newCount ? `<span class="hsv-new-count" title="${newCount} new since you last opened them">${newCount} new</span>` : ''}</div>
      ${open ? (items.length ? items.map(c => helpscoutViewRow(c, s.selectedId, fresh.has(c.id))).join('') : '<div class="ghv-empty">Nothing here.</div>') : ''}</div>`;
  }).join('');
  const toLog = (inbox?.suggestions || []).filter(x => x.status === 'open');
  const mailboxes = inbox?.mailboxes || [];
  const canSearch = !!inbox?.features?.search;
  const open = convs.filter(c => c.group !== 'closed' && c.group !== 'spam');
  const oldest = helpscoutOldestWaiting(open);
  const sr = s.search;
  const results = canSearch && sr.q && (sr.results || sr.loading || sr.error)
    ? `<div class="ghv-section"><div class="ghv-section-h">Results<span class="ghv-count">${sr.loading ? '…' : sr.total ?? (sr.results || []).length}</span></div>
        ${sr.error ? `<div class="ghv-empty gh-error">${escapeHtml(sr.error)}</div>` : sr.loading ? '<div class="ghv-empty">Searching…</div>'
          : (sr.results || []).length ? sr.results.filter(c => !s.mailbox || c.mailboxId === s.mailbox).map(c => helpscoutViewRow(c, s.selectedId, fresh.has(c.id))).join('') : '<div class="ghv-empty">Nothing found.</div>'}</div>`
    : '';
  // A repaint must not take the search field's focus or caret.
  const focused = document.activeElement?.id === 'hsv-search' ? { at: document.activeElement.selectionStart } : null;
  helpscoutViewContent.innerHTML = `
    <div class="ghv-head"><span class="ghv-head-title">${escapeHtml(helpscoutApp())}</span><span class="ws-flex"></span>
      <span class="gh-muted">${status}</span>
      <button type="button" class="ws-ghost ws-ghost--sm" id="hsv-refresh" title="Read ${hsvAttr(helpscoutApp())} again">${PICONS.refresh(12)}</button></div>
    ${inbox ? `<div class="hsv-summary">${open.length} open ${open.length === 1 ? 'ticket' : 'tickets'}${oldest ? ` · oldest waiting ${escapeHtml(helpscoutWaitedFor(oldest))}` : ''}</div>` : ''}
    ${canSearch ? `<div class="hsv-search"><input type="search" id="hsv-search" value="${hsvAttr(sr.q)}" placeholder="Search number, subject, customer, text  ${kbdLabel('mod+shift+f')}" spellcheck="false"></div>` : ''}
    ${mailboxes.length > 1 ? `<div class="hsv-mailboxes">${[{ id: null, name: 'All' }, ...mailboxes].map(m => `<button type="button" class="ws-ghost ws-ghost--sm${s.mailbox === m.id ? ' active' : ''}" data-mailbox="${m.id ?? ''}">${escapeHtml(m.name)}</button>`).join('')}</div>` : ''}
    ${s.error ? `<div class="ghv-empty gh-error">${escapeHtml(s.error)}</div>` : ''}
    ${results || groups}
    ${toLog.length ? `<div class="ghv-section"><div class="ghv-section-h" title="Suggestions the customer-support skill saved to log later">To log<span class="ghv-count">${toLog.length}</span></div>${toLog.map(helpscoutSuggestionRow).join('')}</div>` : ''}`;
  helpscoutViewContent.querySelector('#hsv-refresh').onclick = () => loadHelpscoutView();
  const search = helpscoutViewContent.querySelector('#hsv-search');
  if (search) {
    if (focused) { search.focus(); search.setSelectionRange(focused.at, focused.at); }
    // Enter searches every folder, as on Support Desk; an empty field shows the folders again.
    search.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); runHelpscoutSearch(search.value); }
      if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; runHelpscoutSearch(''); }
    };
    search.oninput = () => { if (!search.value) runHelpscoutSearch(''); };
  }
  helpscoutViewContent.querySelectorAll('[data-mailbox]').forEach(btn => {
    btn.onclick = () => { s.mailbox = btn.dataset.mailbox ? Number(btn.dataset.mailbox) : null; renderHelpscoutViewList(); };
  });
  helpscoutViewContent.querySelectorAll('.hsv-group-h').forEach(h => {
    h.onclick = () => { const id = h.dataset.group; if (s.collapsed.has(id)) s.collapsed.delete(id); else s.collapsed.add(id); renderHelpscoutViewList(); };
  });
  helpscoutViewContent.querySelectorAll('[data-conv]').forEach(row => { row.onclick = () => openHelpscoutConversation(Number(row.dataset.conv)); });
  helpscoutViewContent.querySelectorAll('[data-sug-conv]').forEach(row => { row.onclick = () => openHelpscoutConversation(Number(row.dataset.sugConv)); });
  if (typeof renderSidebarRail === 'function') renderSidebarRail();
}

async function runHelpscoutSearch(q) {
  const s = helpscoutViewState;
  const query = String(q || '').trim();
  s.search = { q: query, results: null, total: null, loading: !!query, error: null };
  renderHelpscoutViewList();
  if (!query) return;
  const result = await window.api.searchHelpscout(query).catch(err => ({ error: err?.message || String(err) }));
  if (s.search.q !== query) return;
  s.search = { q: query, results: result?.conversations || [], total: result?.total ?? null, loading: false, error: result?.error || null };
  renderHelpscoutViewList();
}

// --- One conversation ---

const HELPSCOUT_THREAD_LABELS = { customer: 'Customer', message: 'Reply', reply: 'Reply', note: 'Note', forwardparent: 'Forwarded', forwardchild: 'Forward', chat: 'Chat', phone: 'Phone' };

// HEIC is an image Chromium cannot draw; it opens in Preview like any other file.
function helpscoutIsImage(a) {
  return /^image\/(?!hei[cf])/i.test(a.mimeType || '') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.name || '');
}

// A formatted email is drawn in a frame that may not run anything; its own
// page is read (same origin, no scripts) to size the frame to the email.
const helpscoutEmailHeights = new Map(); // thread id → height, so a repaint does not jump

function fitHelpscoutEmails(root) {
  for (const frame of root.querySelectorAll('iframe.hsv-email')) {
    const fit = () => {
      const doc = frame.contentDocument;
      if (!doc?.documentElement) return;
      const h = Math.min(Math.max(doc.documentElement.scrollHeight, 40), 4000);
      // The conversation opens at its newest message: keep it there as emails above it grow.
      const scroller = frame.closest('.hsv-body');
      const atEnd = scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4;
      frame.style.height = `${h}px`;
      if (atEnd) scroller.scrollTop = scroller.scrollHeight;
      helpscoutEmailHeights.set(Number(frame.dataset.thread), h);
    };
    frame.addEventListener('load', () => {
      fit();
      // Images without a size push the email down as they come in.
      frame.contentDocument?.querySelectorAll('img').forEach(img => { if (!img.complete) img.addEventListener('load', fit, { once: true }); });
    });
  }
}

/** "to a@x.co · cc b@y.co · bcc c@z.co" under a message's header. */
function helpscoutRecipientsLine(t) {
  const parts = [['to', t.to], ['cc', t.cc], ['bcc', t.bcc]].filter(([, list]) => list?.length).map(([k, list]) => `<span class="hsv-rcpt-k">${k}</span> ${escapeHtml(list.join(', '))}`);
  return parts.length ? `<div class="hsv-thread-rcpt">${parts.join(' · ')}</div>` : '';
}

function helpscoutThread(t) {
  if (t.type === 'lineitem') return `<div class="hsv-lineitem">${escapeHtml(t.action || '')} · ${escapeHtml(formatDate(new Date(t.createdAt)))}</div>`;
  const label = t.draft ? 'Draft reply' : t.byClaude ? 'Note by Claude' : HELPSCOUT_THREAD_LABELS[t.type] || t.type;
  // Ours (a reply or forward) and the customer's look apart, as on Support Desk.
  const kind = t.draft ? 'draft' : t.type === 'note' ? 'note' : t.type === 'customer' ? 'customer' : 'ours';
  const shown = helpscoutViewState.htmlShown;
  const original = t.hasHtml && shown.has(t.id);
  const originalHtml = original ? shown.get(t.id) : null;
  return `<div class="hsv-thread hsv-thread--${kind}">
      <div class="hsv-thread-h"><span class="hsv-thread-kind">${escapeHtml(label)}</span><span class="hsv-thread-from" title="${hsvAttr(t.fromEmail)}">${escapeHtml(t.from)}${t.byCustomer && t.fromEmail && t.fromEmail !== t.from ? ` <span class="gh-muted">${escapeHtml(t.fromEmail)}</span>` : ''}</span>
        <span class="ws-flex"></span>${t.hasHtml ? `<button type="button" class="ws-ghost ws-ghost--sm hsv-html-toggle" data-html-toggle="${hsvAttr(t.id)}">${original ? 'Show as text' : 'Show original formatting'}</button>` : ''}<span class="gh-muted">${t.createdAt ? escapeHtml(formatDate(new Date(t.createdAt))) : ''}</span></div>
      ${t.type !== 'note' ? helpscoutRecipientsLine(t) : ''}
      ${original
        ? (originalHtml ? `<iframe class="hsv-email" data-thread="${t.id}" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" style="height:${helpscoutEmailHeights.get(t.id) || 120}px" srcdoc="${hsvAttr(emailFrameDocument(originalHtml))}" title="${hsvAttr(`Email from ${t.from}`)}"></iframe>` : '<div class="hsv-thread-text gh-muted">Loading the original…</div>')
        : t.html && isRichEmailHtml(t.html)
        ? `<iframe class="hsv-email" data-thread="${t.id}" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" style="height:${helpscoutEmailHeights.get(t.id) || 120}px" srcdoc="${hsvAttr(emailFrameDocument(t.html))}" title="${hsvAttr(`Email from ${t.from}`)}"></iframe>`
        : `<div class="hsv-thread-text">${helpscoutLinkify(t.text)}</div>`}
      ${t.attachments.length ? `<div class="hsv-attachments">${t.attachments.map(a => `<button type="button" class="hsv-att" data-att="${a.id}" title="${hsvAttr(helpscoutIsImage(a) ? 'Show the image' : 'Open in its app')}">${PICONS.file(11)}<span>${escapeHtml(a.name)}</span></button>`).join('')}</div>` : ''}
    </div>`;
}

function helpscoutSuggestion(sug) {
  const skill = HELPSCOUT_LOG_SKILLS[sug.kind] || HELPSCOUT_SUPPORT_SKILL;
  return `<div class="hsv-sug${sug.status === 'open' ? '' : ' hsv-sug--done'}" data-sug="${sug.id}">
      <div class="hsv-sug-h"><span class="hsv-kind hsv-kind--${hsvAttr(sug.kind)}">${escapeHtml(sug.kind)}</span>
        ${sug.status === 'open' ? '' : `<span class="gh-muted">${escapeHtml(sug.status)}</span>`}<span class="ws-flex"></span>
        ${sug.status === 'open' ? `<button type="button" class="ws-ghost ws-ghost--sm" data-sug-act="log" title="${hsvAttr(`A Claude session with ${skill}`)}">${ICONS.claude(11)} Log with Claude</button>
          <button type="button" class="ws-ghost ws-ghost--sm" data-sug-act="logged">Logged</button>
          <button type="button" class="ws-ghost ws-ghost--sm" data-sug-act="dismissed">Dismiss</button>`
          : '<button type="button" class="ws-ghost ws-ghost--sm" data-sug-act="open">Reopen</button>'}</div>
      <div class="hsv-sug-text">${helpscoutLinkify(sug.text)}</div>
    </div>`;
}

/** The customer, a Change button (another customer by hand) and their earlier tickets. */
function helpscoutCustomerHtml(c) {
  const s = helpscoutViewState;
  const edit = s.customerEdit?.conversation === c.id ? s.customerEdit : null;
  const prev = c.previous || [];
  const who = edit
    ? `<form class="hsv-cust-form" id="hsv-cust-form">
        <input type="email" id="hsv-cust-email" class="hsv-rcpt-input" value="${hsvAttr(edit.email)}" placeholder="jane@example.com" spellcheck="false">
        <input type="text" id="hsv-cust-name" class="hsv-rcpt-input" value="${hsvAttr(edit.name)}" placeholder="Name (optional)">
        <button type="submit" class="ws-btn ws-btn--sm ws-btn--primary"${s.busy ? ' disabled' : ''}>${s.busy === 'customer' ? 'Saving…' : 'Save'}</button>
        <button type="button" class="ws-ghost ws-ghost--sm" id="hsv-cust-cancel">Cancel</button>
        <span class="gh-muted">Replies go to this address from now on.</span>
      </form>`
    : `<span class="hsv-cust-name">${escapeHtml(c.customer.name || c.customer.email || 'No customer')}</span>${c.customer.name && c.customer.email ? `<span class="gh-muted">${escapeHtml(c.customer.email)}</span>` : ''}
       <button type="button" class="ws-ghost ws-ghost--sm" id="hsv-cust-edit" title="Set another customer, when the mail named the wrong person">${PICONS.pencil(10)}<span>Change</span></button>`;
  const history = prev.length
    ? `<details class="hsv-prev"><summary>${prev.length} earlier ${prev.length === 1 ? 'ticket' : 'tickets'}</summary><div class="hsv-prev-list">${prev.map(p => `<button type="button" class="hsv-prev-row" data-prev="${p.number}"><span class="mono">#${p.number}</span><span class="hsv-prev-subj">${escapeHtml(p.subject)}</span><span class="gh-muted">${escapeHtml(p.status)}${p.updatedAt ? ` · ${escapeHtml(helpscoutAgo(p.updatedAt))}` : ''}</span></button>`).join('')}</div></details>`
    : '<span class="gh-muted">no earlier tickets</span>';
  return `<div class="hsv-customer"><span class="hsv-rcpt-l">Customer</span>${who}${edit ? '' : history}</div>`;
}

function helpscoutReplyRecipientsHtml(c) {
  const r = helpscoutReplyRecipients(c);
  return `<div class="hsv-rcpts">${helpscoutAddressRow('To', 'to', r.to, 'who the reply goes to')}${helpscoutAddressRow('Cc', 'cc', r.cc)}${helpscoutAddressRow('Bcc', 'bcc', r.bcc)}</div>`;
}

function helpscoutForwardFieldsHtml(c) {
  const d = c.drafts?.forward;
  return `<div class="hsv-rcpts">${helpscoutAddressRow('To', 'fto', helpscoutField(c.id, 'fto', (d?.to || []).join(', ')), 'the other support department')}${helpscoutAddressRow('Cc', 'fcc', helpscoutField(c.id, 'fcc', (d?.cc || []).join(', ')))}</div>`;
}

function helpscoutForwardNoticeHtml(c) {
  const notify = helpscoutField(c.id, 'fnotify', false);
  return `<label class="hsv-notify"><input type="checkbox" data-field="fnotify"${notify ? ' checked' : ''}> Let the customer know it was passed on</label>
    ${notify ? `<textarea class="hsv-compose hsv-notice-text" data-field="fnotice" rows="6" spellcheck="true">${escapeHtml(helpscoutField(c.id, 'fnotice', HELPSCOUT_FORWARD_NOTICE(c, helpscoutViewState.inbox?.me?.name)))}</textarea>` : ''}`;
}

function renderHelpscoutViewMain() {
  if (!helpscoutViewer || activeTab !== 'helpscout') return;
  const s = helpscoutViewState;
  const c = s.conversation;
  const app = helpscoutApp();
  // A repaint while typing would throw the text away; keep what is typed.
  const typed = helpscoutViewer.querySelector('#hsv-compose')?.value;
  const scroll = helpscoutViewer.querySelector('.hsv-body')?.scrollTop || 0;
  if (!s.selectedId) { helpscoutViewer.innerHTML = '<div class="hsv-body"><div class="ghv-empty">Pick a conversation.</div></div>'; return; }
  if (!c) {
    helpscoutViewer.innerHTML = `<div class="hsv-body"><div class="ghv-empty${s.convError ? ' gh-error' : ''}">${escapeHtml(s.convError || 'Loading…')}</div></div>`;
    return;
  }
  const inbox = s.inbox;
  const mailbox = inbox?.mailboxes?.find(m => m.id === c.mailboxId)?.name || '';
  const draft = c.threads.find(t => t.draft);
  const people = inbox?.people || [];
  const busy = s.busy ? ' disabled' : '';
  const can = c.features || {};
  let composeValue = typed !== undefined && s.composerKept === `${c.id}:${s.composer}` ? typed
    : s.composer === 'reply' ? (draft?.text || '') : s.composer === 'forward' ? (c.drafts?.forward?.text || '') : '';
  // A generated reply lands in the box once (helpscoutGenerateDraft).
  if (s.generated?.conversation === c.id && s.composer === 'reply') { composeValue = s.generated.text; s.generated = null; }
  const drafting = s.generating?.conversation === c.id;
  s.composerKept = `${c.id}:${s.composer}`;
  helpscoutViewer.innerHTML = `<div class="hsv-body"><div class="hsv-page">
    <div class="hsv-head">
      <div class="hsv-subject">${escapeHtml(c.subject)}</div>
      <div class="hsv-meta"><span class="mono">#${c.number}</span>${mailbox || c.mailbox?.name ? `<span>${escapeHtml(mailbox || c.mailbox.name)}</span>` : ''}
        ${can.customer ? '' : `<span title="${hsvAttr(c.customer.email)}">${escapeHtml(c.customer.name || c.customer.email)}${c.customer.name && c.customer.email ? ` &lt;${escapeHtml(c.customer.email)}&gt;` : ''}</span>`}
        ${can.tags ? '' : c.tags.map(t => `<span class="hsv-tag">${escapeHtml(t)}</span>`).join('')}</div>
      ${can.tags ? helpscoutTagsHtml(c, busy) : ''}
      ${can.customer ? helpscoutCustomerHtml(c) : ''}
      <div class="hsv-controls">
        <div class="hsv-control">Status ${helpscoutSegments('status', ['active', 'pending', 'closed'], c.status, busy, true)}</div>
        ${c.status === 'spam' ? '<span class="gh-muted">Marked as spam; choose a status to take it out.</span>' : `<button type="button" class="ws-ghost ws-ghost--sm" id="hsv-spam"${busy}>Mark as spam</button>`}
        <label class="hsv-control">Assignee <select id="hsv-assignee"${busy}><option value="">Unassigned</option>${people.map(p => `<option value="${p.id}"${c.assignee?.id === p.id ? ' selected' : ''}>${escapeHtml(p.name)}${p.id === inbox?.me?.id ? ' (you)' : p.team ? ' (team)' : ''}</option>`).join('')}</select></label>
        ${inbox?.me?.id && c.assignee?.id !== inbox.me.id ? `<button type="button" class="ws-ghost ws-ghost--sm" id="hsv-take"${busy} title="Assign this ticket to yourself">Take it</button>` : ''}
        <span class="ws-flex"></span>
        <button type="button" class="ws-ghost" id="hsv-session" title="${hsvAttr('A Claude session that knows this ticket and waits for your question')}">${ICONS.claude(12)}<span>Claude session</span></button>
        <button type="button" class="ws-ghost" id="hsv-open" title="Open the conversation in ${hsvAttr(app)}">${PICONS.open(12)}<span>${escapeHtml(app)}</span></button>
      </div>
      ${s.notice && !s.notice.draft ? helpscoutNoticeHtml(s.notice, { closable: true }) : ''}
    </div>
    ${helpscoutSessionsSection(c)}
    ${c.suggestions.length ? `<div class="hsv-sugs">${c.suggestions.map(helpscoutSuggestion).join('')}</div>` : ''}
    <div class="hsv-threads">${[...c.threads].reverse().filter(t => !t.draft).map(helpscoutThread).join('')}</div>
    <div class="hsv-composer">
      <div class="hsv-tabs">
        <button type="button" class="ws-ghost ws-ghost--sm${s.composer === 'reply' ? ' active' : ''}" data-composer="reply">${draft ? 'Draft reply' : 'Reply'}</button>
        <button type="button" class="ws-ghost ws-ghost--sm${s.composer === 'note' ? ' active' : ''}" data-composer="note">Note</button>
        ${can.forward ? `<button type="button" class="ws-ghost ws-ghost--sm${s.composer === 'forward' ? ' active' : ''}" data-composer="forward">${c.drafts?.forward ? 'Draft forward' : 'Forward'}</button>` : ''}
        ${c.status !== 'closed' && c.status !== 'spam' ? `<button type="button" class="ws-ghost ws-ghost--sm" id="hsv-close"${busy} title="Set the ticket to closed, without a reply">Close</button>` : ''}
        <span class="ws-flex"></span>
        <span class="gh-muted">${s.composer === 'reply' ? `Save it as a draft in ${escapeHtml(app)}, or send it now.` : s.composer === 'forward' ? 'The whole conversation and its attachments go to another support department; the ticket closes.' : 'Only your team sees a note.'}</span>
      </div>
      ${s.composer === 'reply' && can.recipients ? helpscoutReplyRecipientsHtml(c) : ''}
      ${s.composer === 'forward' ? helpscoutForwardFieldsHtml(c) : ''}
      ${s.notice?.draft && s.composer === 'reply' ? helpscoutNoticeHtml(s.notice) : ''}
      <textarea id="hsv-compose" class="hsv-compose" rows="${s.composer === 'reply' ? 9 : 4}" spellcheck="true" placeholder="${s.composer === 'reply' ? `Reply to ${hsvAttr(c.customer.name || c.customer.email)}` : s.composer === 'forward' ? 'A short introduction for them (optional). The whole conversation and its attachments go below it.' : 'A note for the team; type @ to mention someone'}">${escapeHtml(composeValue)}</textarea>
      ${s.composer === 'forward' ? helpscoutForwardNoticeHtml(c) : ''}
      ${s.composer === 'reply' ? `<textarea id="hsv-draft-extra" class="hsv-compose hsv-draft-extra" rows="2" spellcheck="true"${drafting ? ' disabled' : ''} placeholder="Extra info for Claude (optional): what you know, what the reply should say. Enter generates the draft, Shift+Enter for a new line">${escapeHtml(s.draftExtras.get(c.id) || '')}</textarea>` : ''}
      <div class="hsv-compose-acts">
        ${s.composer === 'reply'
          ? `${helpscoutDraftButtons(c)}
             <span class="ws-flex"></span>
             <button type="button" class="ws-btn" id="hsv-save-draft"${busy}>${s.busy === 'draft' ? 'Saving…' : draft ? 'Save draft' : 'Save as draft'}</button>
             <div class="hsv-control" title="The status the conversation gets once the reply is sent">After sending ${helpscoutSegments('rstatus', ['closed', 'pending', 'active'], helpscoutSendStatus(c), busy)}</div>
             <button type="button" class="ws-btn ws-btn--primary" id="hsv-send"${busy} title="${hsvAttr(`Send this reply to ${c.customer.email || c.customer.name} now, from ${app}`)}">${s.busy === 'send' ? 'Sending…' : 'Send'}</button>`
          : s.composer === 'forward'
            ? `${c.drafts?.forward ? `<button type="button" class="ws-ghost" id="hsv-discard-forward"${busy}>Discard draft</button>` : ''}
               <span class="ws-flex"></span>
               <button type="button" class="ws-btn" id="hsv-save-forward"${busy}>${s.busy === 'fdraft' ? 'Saving…' : 'Save draft'}</button>
               <button type="button" class="ws-btn ws-btn--primary" id="hsv-forward"${busy}>${s.busy === 'forward' ? 'Forwarding…' : 'Forward and close'}</button>`
            : `${can.noteTriage ? helpscoutNoteTriageHtml(c, people, inbox?.me?.id, busy) : ''}
               <button type="button" class="ws-btn ws-btn--primary" id="hsv-add-note"${busy}>${s.busy === 'note' ? 'Adding…' : 'Add note'}</button>`}
      </div>
    </div>
  </div></div>`;
  // Oldest first, like a chat: a conversation opens at its newest message and the reply box.
  const body = helpscoutViewer.querySelector('.hsv-body');
  body.scrollTop = s.scrolledTo === c.id ? scroll : body.scrollHeight;
  s.scrolledTo = c.id;
  fitHelpscoutEmails(helpscoutViewer);
  bindHelpscoutViewMain(c, draft);
}

/** The customer form, earlier tickets, To/Cc/Bcc, the forward and "Show original formatting". */
function bindHelpscoutTicketFields(c, text) {
  const s = helpscoutViewState;
  const $ = (sel) => helpscoutViewer.querySelector(sel);
  helpscoutViewer.querySelectorAll('[data-field]').forEach(el => {
    const key = `${c.id}:${el.dataset.field}`;
    if (el.type === 'checkbox') el.onchange = () => { s.fields.set(key, el.checked); renderHelpscoutViewMain(); };
    else el.addEventListener('input', () => s.fields.set(key, el.value));
    if (el.classList.contains('hsv-rcpt-input')) bindHelpscoutAddressInput(el, el.dataset.field.startsWith('f') ? 'forward' : '');
  });
  if ($('#hsv-cust-edit')) {
    $('#hsv-cust-edit').onclick = () => {
      s.customerEdit = { conversation: c.id, email: c.customer.email || '', name: c.customer.name || '' };
      renderHelpscoutViewMain();
      $('#hsv-cust-email')?.focus();
    };
  }
  const form = $('#hsv-cust-form');
  if (form) {
    const keep = () => { s.customerEdit = { conversation: c.id, email: $('#hsv-cust-email').value, name: $('#hsv-cust-name').value }; };
    $('#hsv-cust-email').oninput = keep;
    $('#hsv-cust-name').oninput = keep;
    $('#hsv-cust-cancel').onclick = () => { s.customerEdit = null; renderHelpscoutViewMain(); };
    form.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); s.customerEdit = null; renderHelpscoutViewMain(); } };
    form.onsubmit = async (e) => {
      e.preventDefault();
      keep();
      const { email, name } = s.customerEdit;
      // Replies go to the new customer: their To is derived anew.
      if (await helpscoutViewWrite('customer', () => window.api.setHelpscoutCustomer(c.id, { email, name }), `Customer set to ${email.trim()}.`)) {
        s.customerEdit = null;
        for (const f of ['to', 'cc', 'bcc']) s.fields.delete(`${c.id}:${f}`);
        renderHelpscoutViewMain();
      }
    };
  }
  helpscoutViewer.querySelectorAll('[data-prev]').forEach(btn => { btn.onclick = () => openHelpscoutConversation(Number(btn.dataset.prev)); });
  helpscoutViewer.querySelectorAll('[data-html-toggle]').forEach(btn => {
    btn.onclick = async () => {
      const id = Number(btn.dataset.htmlToggle);
      if (s.htmlShown.has(id)) { s.htmlShown.delete(id); renderHelpscoutViewMain(); return; }
      s.htmlShown.set(id, null);
      renderHelpscoutViewMain();
      const result = await window.api.getHelpscoutMessageHtml(id).catch(err => ({ error: err?.message || String(err) }));
      if (result?.error) { s.htmlShown.delete(id); s.notice = { bad: true, text: result.error }; } else if (s.htmlShown.has(id)) s.htmlShown.set(id, result.html);
      renderHelpscoutViewMain();
    };
  });
  const forwardSpec = () => ({
    to: helpscoutAddressList(helpscoutField(c.id, 'fto', (c.drafts?.forward?.to || []).join(', '))),
    cc: helpscoutAddressList(helpscoutField(c.id, 'fcc', (c.drafts?.forward?.cc || []).join(', '))),
    text: text(),
  });
  if ($('#hsv-save-forward')) $('#hsv-save-forward').onclick = () => helpscoutViewWrite('fdraft', () => window.api.saveHelpscoutForwardDraft(c.id, forwardSpec()), `Forward draft saved in ${helpscoutApp()}.`);
  if ($('#hsv-discard-forward')) {
    $('#hsv-discard-forward').onclick = async () => {
      if (!confirm('Discard the forward draft?')) return;
      if (await helpscoutViewWrite('fdraft', () => window.api.discardHelpscoutDraft(c.id, 'forward'), 'Forward draft discarded.')) {
        helpscoutClearFields(c.id);
        s.composerKept = null;
        renderHelpscoutViewMain();
      }
    };
  }
  if ($('#hsv-forward')) {
    $('#hsv-forward').onclick = async () => {
      const spec = forwardSpec();
      if (!spec.to.length) { s.notice = { bad: true, text: 'Forward to whom? Fill in To.' }; renderHelpscoutViewMain(); return; }
      const notify = helpscoutField(c.id, 'fnotify', false);
      const notice = notify ? helpscoutField(c.id, 'fnotice', HELPSCOUT_FORWARD_NOTICE(c, s.inbox?.me?.name)) : '';
      if (!confirm(`Forward #${c.number} to ${spec.to.join(', ')}${spec.cc.length ? ` (cc ${spec.cc.join(', ')})` : ''} and close it?${notify ? '\n\nThe customer is told it was passed on.' : ''}`)) return;
      if (await helpscoutViewWrite('forward', () => window.api.forwardHelpscout(c.id, { ...spec, notice }), 'Forwarded; the ticket is closed.')) {
        helpscoutClearFields(c.id);
        s.composer = 'reply';
        s.composerKept = null;
        renderHelpscoutViewMain();
      }
    };
  }
}

function bindHelpscoutViewMain(c, draft) {
  const s = helpscoutViewState;
  const $ = (sel) => helpscoutViewer.querySelector(sel);
  $('#hsv-open').onclick = () => window.api.openExternal(c.url);
  const closeNotice = helpscoutViewer.querySelector('[data-notice-close]');
  if (closeNotice) closeNotice.onclick = () => { s.notice = null; renderHelpscoutViewMain(); };
  $('#hsv-session').onclick = () => helpscoutSupportSession(c);
  const setStatus = (status) => helpscoutViewWrite('status', () => window.api.setHelpscoutStatus(c.id, status), `Status set to ${status}.`);
  if ($('#hsv-spam')) $('#hsv-spam').onclick = () => { if (confirm(`Mark #${c.number} as spam?`)) setStatus('spam'); };
  if ($('#hsv-close')) $('#hsv-close').onclick = () => setStatus('closed');
  if ($('#hsv-take')) {
    $('#hsv-take').onclick = () => helpscoutViewWrite('assign', () => window.api.assignHelpscout(c.id, s.inbox.me.id), 'Assigned to you.');
  }
  helpscoutViewer.querySelectorAll('[data-seg]').forEach(btn => {
    btn.onclick = () => {
      const { seg, value } = btn.dataset;
      if (seg === 'status') { if (value !== c.status) setStatus(value); return; }
      // The reply's and the note's choices are kept with their fields, and the text typed stays.
      s.fields.set(`${c.id}:${seg}`, value);
      renderHelpscoutViewMain();
    };
  });
  if ($('#hsv-tag-input')) {
    const save = (tags, done) => helpscoutViewWrite('tags', () => window.api.setHelpscoutTags(c.id, tags), done);
    const input = $('#hsv-tag-input');
    input.onkeydown = (e) => {
      if (e.key !== 'Enter' && e.key !== ',') return;
      e.preventDefault();
      const tag = input.value.trim().toLowerCase();
      if (tag && !c.tags.includes(tag)) save([...c.tags, tag], `Tagged ${tag}.`);
    };
    helpscoutViewer.querySelectorAll('[data-tag-remove]').forEach(btn => {
      btn.onclick = () => save(c.tags.filter(t => t !== btn.dataset.tagRemove), `Removed tag ${btn.dataset.tagRemove}.`);
    });
  }
  $('#hsv-assignee').onchange = (e) => {
    const id = e.target.value ? Number(e.target.value) : null;
    const name = e.target.selectedOptions[0]?.textContent || 'nobody';
    helpscoutViewWrite('assign', () => window.api.assignHelpscout(c.id, id), id ? `Assigned to ${name}.` : 'Unassigned.');
  };
  helpscoutViewer.querySelectorAll('[data-composer]').forEach(btn => {
    btn.onclick = () => { s.composer = btn.dataset.composer; s.composerKept = null; renderHelpscoutViewMain(); };
  });
  const text = () => $('#hsv-compose').value;
  const saveDraft = () => helpscoutViewWrite('draft', () => window.api.saveHelpscoutDraft(c.id, { threadId: draft?.id || null, text: text(), ...((c.features || {}).recipients ? helpscoutRecipientLists(helpscoutReplyRecipients(c)) : {}) }), `Draft saved in ${helpscoutApp()}.`);
  if ($('#hsv-save-draft')) $('#hsv-save-draft').onclick = () => saveDraft();
  bindHelpscoutDraftButtons(c);
  const can = c.features || {};
  const rcpt = () => (can.recipients ? helpscoutRecipientLists(helpscoutReplyRecipients(c)) : null);
  if ($('#hsv-send')) $('#hsv-send').onclick = () => sendHelpscoutReplyNow(c, draft, text(), helpscoutSendStatus(c), rcpt());
  bindHelpscoutTicketFields(c, text);
  if (s.composer === 'note') bindHelpscoutMentions($('#hsv-compose'), s.inbox?.people || []);
  if (s.composer === 'note' && $('#hsv-note-assignee')) {
    // The first colleague @mentioned is chosen for you, until you pick someone else; a new first mention chooses again.
    const people = s.inbox?.people || [];
    const meId = s.inbox?.me?.id;
    const select = $('#hsv-note-assignee');
    const box = $('#hsv-compose');
    let mentioned = helpscoutFirstMentioned(box.value, people, meId)?.id ?? null;
    select.onchange = () => s.fields.set(`${c.id}:nassignee`, select.value);
    box.addEventListener('input', () => {
      s.fields.set(`${c.id}:ntext`, box.value);
      const now = helpscoutFirstMentioned(box.value, people, meId)?.id ?? null;
      if (now === mentioned) return;
      mentioned = now;
      const next = String(now ?? c.assignee?.id ?? '');
      select.value = next;
      s.fields.set(`${c.id}:nassignee`, next);
      const person = people.find(p => p.id === now);
      for (const o of select.options) o.textContent = o.textContent.replace(/ · from @.*$/, '');
      if (person && person.id !== c.assignee?.id) select.selectedOptions[0].textContent += ` · from @${person.mention}`;
    });
  }
  if ($('#hsv-add-note')) {
    $('#hsv-add-note').onclick = async () => {
      // Only what changed goes along: the note changes nothing else.
      const triage = {};
      if (s.composer === 'note' && can.noteTriage) {
        const picked = helpscoutField(c.id, 'nassignee', null);
        const assignee = picked === null || picked === '' && !c.assignee ? undefined : picked === '' ? null : Number(picked);
        if (assignee !== undefined && (assignee ?? null) !== (c.assignee?.id ?? null)) triage.assigneeId = assignee;
        const status = helpscoutField(c.id, 'nstatus', c.status);
        if (status !== c.status && ['active', 'pending', 'closed'].includes(status)) triage.status = status;
      }
      if (await helpscoutViewWrite('note', () => window.api.addHelpscoutNote(c.id, text(), triage), 'Note added.')) {
        helpscoutClearFields(c.id);
        s.composerKept = null;
        renderHelpscoutViewMain();
      }
    };
  }
  helpscoutViewer.querySelectorAll('.hsv-sug').forEach(el => {
    const sug = c.suggestions.find(x => String(x.id) === el.dataset.sug);
    el.querySelectorAll('[data-sug-act]').forEach(btn => {
      btn.onclick = () => (btn.dataset.sugAct === 'log' ? helpscoutLogSession(sug) : helpscoutSetSuggestion(sug.id, btn.dataset.sugAct));
    });
  });
  const sessionRows = helpscoutViewer.querySelectorAll('.hsv-sessions .gh-sess-row');
  sessionRows.forEach(row => {
    bindHelpscoutSessionRow(row);
    refreshPrLastMessage(row.dataset.session).then(changed => {
      if (changed && row.isConnected) { row.innerHTML = prSessionRowInner(row.dataset.session); bindHelpscoutSessionRow(row); }
    });
  });
  if (sessionRows.length) tickHelpscoutSessions();
  helpscoutViewer.querySelectorAll('.hsv-att').forEach(btn => {
    btn.onclick = () => openHelpscoutAttachment(c, Number(btn.dataset.att));
  });
  helpscoutViewer.querySelectorAll('a.hsv-link').forEach(a => {
    a.onclick = (e) => { e.preventDefault(); if (/^https?:/i.test(a.href)) window.api.openExternal(a.href); };
  });
}

// --- A reply written by Claude, in a session of its own ---
// Generate draft (or Enter in the extra-info field above it) starts a
// session with the customer-support skill out of sight; "Writing reply…"
// shows it beside the ticket. When it is done, the reply in its last message
// goes into the box.

const helpscoutDraftSessions = new Set(); // sessions started by Generate draft

/** A notice; one about a generated draft sits right above the reply box. */
function helpscoutNoticeHtml(n, { closable = false } = {}) {
  // Claude's notes come as markdown (githubMarkdown, project-github-view.js).
  // In the ticket's sticky head it stays in sight however far down you are, until closed.
  return `<div class="hsv-notice${n.bad ? ' gh-error' : ''}${n.claude ? ' hsv-notice--claude gh-md' : ''}${n.draft ? ' hsv-notice--draft' : ''}${closable ? ' hsv-notice--head' : ''}"><div class="hsv-notice-text">${n.claude ? githubMarkdown(n.text) : escapeHtml(n.text)}</div>${closable ? `<button type="button" class="ws-ghost ws-ghost--sm hsv-notice-close" data-notice-close title="Close">${PICONS.x(10)}</button>` : ''}</div>`;
}

function helpscoutDraftButtons(c) {
  const s = helpscoutViewState;
  const g = s.generating;
  if (g?.conversation === c.id) {
    const needs = g.state === 'needs';
    return `<button type="button" class="ws-ghost hsv-draft-busy${needs ? ' hsv-draft-busy--needs' : ''}" id="hsv-draft-open"${g.session ? '' : ' disabled'} title="Show the Claude session beside the ticket">${ICONS.claude(12)}<span>${needs ? 'Claude needs you' : 'Writing reply…'}</span></button>`;
  }
  return `<button type="button" class="ws-ghost" id="hsv-generate"${g ? ' disabled' : ''} title="${hsvAttr(g ? 'Claude is writing a reply on another ticket' : `A Claude session with ${HELPSCOUT_SUPPORT_SKILL} writes the reply; it comes into this box, nothing is saved`)}">${ICONS.claude(12)}<span>Generate draft</span></button>`;
}

function bindHelpscoutDraftButtons(c) {
  const s = helpscoutViewState;
  const $ = (sel) => helpscoutViewer.querySelector(sel);
  const extra = $('#hsv-draft-extra');
  if ($('#hsv-generate')) $('#hsv-generate').onclick = () => helpscoutGenerateDraft(c, extra?.value || '');
  if ($('#hsv-draft-open')) $('#hsv-draft-open').onclick = () => { if (s.generating?.session) showSession(s.generating.session); };
  if (!extra) return;
  extra.oninput = () => { s.draftExtras.set(c.id, extra.value); };
  extra.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); helpscoutGenerateDraft(c, extra.value); }
  };
}

async function helpscoutGenerateDraft(c, extra) {
  const s = helpscoutViewState;
  if (s.generating) return;
  s.notice = null;
  s.generating = { conversation: c.id, session: null, state: null };
  renderHelpscoutViewMain();
  const fail = (text) => {
    s.generating = null;
    if (s.selectedId === c.id) s.notice = { bad: true, draft: true, text };
    renderHelpscoutViewMain();
  };
  const result = await window.api.getHelpscoutDraftPrompt(c.id, extra || '').catch(err => ({ error: err?.message || String(err) }));
  if (result?.error) { fail(result.error); return; }
  const sessionId = await helpscoutViewSession(c, result.prompt, `Draft reply on #${c.number}`, { focus: false });
  if (!sessionId) { fail('The draft session did not start.'); return; }
  s.generating.session = sessionId;
  helpscoutDraftSessions.add(sessionId);
  renderHelpscoutViewMain();
  watchHelpscoutDraft(c, sessionId);
}

/** Every 2 s: follow the draft session; once it has worked and stopped working, its last message is the reply. */
function watchHelpscoutDraft(c, sessionId) {
  const s = helpscoutViewState;
  let worked = false;
  const timer = setInterval(async () => {
    if (s.generating?.session !== sessionId) { clearInterval(timer); return; }
    const [state] = prSessionState(sessionId);
    if (state !== s.generating.state) {
      s.generating.state = state;
      if (activeTab === 'helpscout' && s.selectedId === c.id) renderHelpscoutViewMain();
    }
    if (state === 'working' || state === 'needs') { worked = true; return; }
    if (state === 'stopped') {
      clearInterval(timer);
      s.generating = null;
      if (s.selectedId === c.id) s.notice = { bad: true, draft: true, text: 'The draft session stopped before it wrote a reply.' };
      renderHelpscoutViewMain();
      return;
    }
    if (!worked) return;
    const result = await window.api.getHelpscoutDraftReply(sessionId).catch(() => null);
    // Not indexed yet (a session seconds old): the next tick tries again.
    if (!result?.reply || s.generating?.session !== sessionId) return;
    clearInterval(timer);
    s.generating = null;
    const text = result.reply;
    // The box may hold text by now; replacing it is the user's call.
    const box = s.selectedId === c.id && s.composer === 'reply' ? helpscoutViewer.querySelector('#hsv-compose') : null;
    if (box && box.value.trim() && box.value.trim() !== text && !confirm(`Replace the text in the reply box of #${c.number} with Claude's reply?`)) {
      renderHelpscoutViewMain();
      return;
    }
    s.generated = { conversation: c.id, text };
    s.draftExtras.delete(c.id);
    s.composerKept = null;
    // What Claude said around the reply: its assumptions, what to check.
    if (s.selectedId === c.id) s.notice = { bad: false, draft: true, claude: !!result.notes, text: result.notes ? `**Claude:** ${result.notes}` : 'Reply written by Claude. Check it, then save it as a draft.' };
    renderHelpscoutViewMain();
  }, 2000);
}

// --- @mentions in a note: a list of people over the box while an @word is typed ---

/** The @word the caret is in, or null: { start, query }. */
function helpscoutMentionAt(textarea) {
  const before = textarea.value.slice(0, textarea.selectionStart);
  const m = /(^|[\s(])@([\w-]*)$/.exec(before);
  return m ? { start: before.length - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

function bindHelpscoutMentions(textarea, people) {
  const handles = people.filter(p => p.mention);
  if (!textarea || !handles.length) return;
  const holder = textarea.parentElement;
  let list = [];
  let index = 0;
  let at = null;
  const close = () => { holder.querySelector('.hsv-mention')?.remove(); list = []; at = null; };
  const pick = (person) => {
    const end = textarea.selectionStart;
    const text = `@${person.mention} `;
    textarea.setRangeText(text, at.start, end, 'end');
    close();
    textarea.focus();
  };
  const paint = () => {
    holder.querySelector('.hsv-mention')?.remove();
    if (!list.length) return;
    const box = document.createElement('div');
    box.className = 'hsv-mention';
    box.innerHTML = list.map((p, i) => `<button type="button" class="hsv-mention-row${i === index ? ' active' : ''}" data-i="${i}"><span class="hsv-mention-handle">@${escapeHtml(p.mention)}</span><span class="gh-muted">${escapeHtml(p.name)}${p.team ? ' (team)' : ''}</span></button>`).join('');
    // mousedown: the textarea keeps its focus and caret.
    box.querySelectorAll('.hsv-mention-row').forEach(row => { row.onmousedown = (e) => { e.preventDefault(); pick(list[Number(row.dataset.i)]); }; });
    // Above the box: it sits at the bottom of the conversation.
    box.style.bottom = `${holder.clientHeight - textarea.offsetTop + 4}px`;
    box.style.left = `${textarea.offsetLeft}px`;
    holder.appendChild(box);
  };
  const update = () => {
    at = helpscoutMentionAt(textarea);
    if (!at) { close(); return; }
    // The handle or any word of the name starts with what is typed.
    list = handles.filter(p => [p.mention, ...p.name.split(/\s+/)].some(w => w.toLowerCase().startsWith(at.query))).slice(0, 8);
    index = Math.min(index, Math.max(list.length - 1, 0));
    paint();
  };
  textarea.addEventListener('input', update);
  textarea.addEventListener('click', update);
  textarea.addEventListener('blur', () => setTimeout(close, 100));
  textarea.addEventListener('keydown', (e) => {
    if (!list.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      index = (index + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      paint();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pick(list[index]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
}

// --- Attachments: images in a popup over the tab, ← → between them ---

const helpscoutImageCache = new Map(); // attachment id → data: URL

/** An image opens in the popup; any other file in its own app. */
async function openHelpscoutAttachment(c, attId) {
  const all = [...c.threads].reverse().filter(t => !t.draft).flatMap(t => t.attachments);
  const att = all.find(a => a.id === attId);
  if (!att) return;
  if (!helpscoutIsImage(att)) {
    const result = await window.api.openHelpscoutAttachment(c.id, att.id, att.name);
    if (result?.error) { helpscoutViewState.notice = { bad: true, text: result.error }; renderHelpscoutViewMain(); }
    return;
  }
  const images = all.filter(helpscoutIsImage);
  showHelpscoutLightbox(c.id, images, images.indexOf(att));
}

function showHelpscoutLightbox(convId, images, start) {
  document.querySelector('.hsv-lightbox')?.remove();
  let index = start;
  const box = document.createElement('div');
  box.className = 'hsv-lightbox';
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey, true); };
  const show = async () => {
    const att = images[index];
    const many = images.length > 1;
    box.innerHTML = `<div class="hsv-lightbox-bar"><span class="hsv-lightbox-name">${escapeHtml(att.name)}</span>
        ${many ? `<span class="gh-muted">${index + 1} / ${images.length}</span>` : ''}<span class="ws-flex"></span>
        <button type="button" class="ws-ghost" data-lb="close" title="${kbdTitle('Close', 'esc')}" ${kbdAttrs('esc')}>${PICONS.x(14)}</button></div>
      <div class="hsv-lightbox-stage">
        ${many ? `<button type="button" class="hsv-lightbox-nav hsv-lightbox-nav--prev" data-lb="prev" title="${kbdTitle('Previous', 'left')}" ${kbdAttrs('left')}>${PICONS.back(18)}</button>` : ''}
        <div class="hsv-lightbox-img"><span class="gh-muted">Loading…</span></div>
        ${many ? `<button type="button" class="hsv-lightbox-nav hsv-lightbox-nav--next" data-lb="next" title="${kbdTitle('Next', 'right')}" ${kbdAttrs('right')}>${PICONS.chevronRight(18)}</button>` : ''}
      </div>`;
    box.querySelectorAll('[data-lb]').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); step(btn.dataset.lb); };
    });
    let url = helpscoutImageCache.get(att.id);
    if (!url) {
      const result = await window.api.getHelpscoutAttachment(convId, att.id);
      if (result?.error) {
        if (images[index] === att) box.querySelector('.hsv-lightbox-img').innerHTML = `<span class="gh-error">${escapeHtml(result.error)}</span>`;
        return;
      }
      url = `data:${att.mimeType || 'image/png'};base64,${result.data}`;
      helpscoutImageCache.set(att.id, url);
    }
    // Moved on while it loaded: that image draws itself.
    if (images[index] !== att || !box.isConnected) return;
    const holder = box.querySelector('.hsv-lightbox-img');
    holder.innerHTML = '';
    const img = document.createElement('img');
    img.src = url;
    img.alt = att.name;
    holder.appendChild(img);
  };
  const step = (what) => {
    if (what === 'close') { close(); return; }
    index = (index + (what === 'next' ? 1 : -1) + images.length) % images.length;
    show();
  };
  // Capture, so the arrows do not also move the sidebar list underneath.
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (images.length > 1 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault(); e.stopPropagation(); step(e.key === 'ArrowRight' ? 'next' : 'prev');
    }
  };
  document.addEventListener('keydown', onKey, true);
  box.onclick = (e) => { if (e.target === box || e.target.classList.contains('hsv-lightbox-stage')) close(); };
  document.body.appendChild(box);
  show();
}

/** Called when the Help Scout tab is opened (app.js). */
function showHelpscoutView() {
  hideAllViewers();
  // The ticket's session comes back with the ticket (openHelpscoutConversation).
  helpscoutViewState.splitSession = null;
  // hideAllViewers puts the terminal area back; this tab covers it instead.
  placeholder.style.display = 'none';
  terminalArea.style.display = 'none';
  helpscoutViewer.style.display = 'flex';
  renderHelpscoutViewList();
  renderHelpscoutViewMain();
  const s = helpscoutViewState;
  const stale = !s.inbox || Date.now() - Date.parse(s.inbox.fetchedAt) > HELPSCOUT_VIEW_REFRESH_MS;
  if (stale) loadHelpscoutView({ quiet: !!s.inbox });
  if (s.selectedId) openHelpscoutConversation(s.selectedId, { quiet: true });
  clearInterval(s.timer);
  s.timer = setInterval(() => {
    if (activeTab !== 'helpscout') { clearInterval(s.timer); s.timer = null; return; }
    loadHelpscoutView({ quiet: true });
  }, HELPSCOUT_VIEW_REFRESH_MS);
}

function hideHelpscoutView() {
  if (helpscoutViewer) helpscoutViewer.style.display = 'none';
  // showSession passes through here too; onSessionSplitShown puts the split back.
  mainEl.classList.remove('hsv-split');
}
