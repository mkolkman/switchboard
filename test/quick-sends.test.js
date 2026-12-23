const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeQuickSends, parseQuickSends, formatQuickSends, quickSendText, quickSendKeyIndex, digitOf } = require('../public/quick-sends');

test('a list keeps one line per phrase, never empty, never twice', () => {
  assert.deepEqual(normalizeQuickSends([{ phrase: ' ok ' }, { phrase: '' }, { phrase: 'ok' }, { phrase: 'a\nb', label: ' x ' }, null]), [{ phrase: 'ok' }, { phrase: 'a b', label: 'x' }]);
  assert.deepEqual(normalizeQuickSends('nope'), []);
});

test('the editor text is a phrase per line, or "label | phrase"', () => {
  const list = parseQuickSends('ok\n\nPR | open a pull request for this\n/review\nok');
  assert.deepEqual(list, [{ phrase: 'ok' }, { phrase: 'open a pull request for this', label: 'PR' }, { phrase: '/review' }]);
  assert.equal(formatQuickSends(list), 'ok\nPR | open a pull request for this\n/review');
  assert.deepEqual(parseQuickSends(formatQuickSends(list)), list);
});

test('a button says its label, or its phrase while it has none', () => {
  assert.equal(quickSendText({ phrase: 'merge it' }), 'merge it');
  assert.equal(quickSendText({ phrase: 'open a pull request for this', label: 'PR' }), 'PR');
});

test('Alt+1 to Alt+9 are the first nine, Alt+0 the tenth, and nothing else is a quick send', () => {
  const key = (code, extra = {}) => ({ altKey: true, metaKey: false, ctrlKey: false, shiftKey: false, code, ...extra });
  assert.equal(quickSendKeyIndex(key('Digit1')), 0);
  assert.equal(quickSendKeyIndex(key('Digit9')), 8);
  assert.equal(quickSendKeyIndex(key('Digit0')), 9);
  assert.equal(quickSendKeyIndex(key('Digit1', { altKey: false })), undefined);
  assert.equal(quickSendKeyIndex(key('Digit1', { metaKey: true })), undefined);
  assert.equal(quickSendKeyIndex(key('Digit1', { shiftKey: true })), undefined);
  assert.equal(quickSendKeyIndex(key('KeyA')), undefined);
  assert.deepEqual([0, 8, 9].map(digitOf), [1, 9, 0]);
});

// The page side, with stand-ins for the app around it.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function page({ chatMode = false, activeTab = 'sessions', type = 'claude' } = {}) {
  const sent = [];
  const sentChat = [];
  const bar = { style: {}, innerHTML: '', setAttribute() {} };
  const area = { style: {}, classList: { toggle() {} } };
  const ta = { value: '' };
  const session = { sessionId: 's1', type };
  const context = vm.createContext({
    localStorage: { getItem: () => null, setItem() {} },
    escapeHtml: String,
    activeTab, gridViewActive: false, activeSessionId: 's1', openSessions: new Map(),
    chatState: { selectedId: 's1' },
    chatSession: (id) => (id === 's1' ? session : null),
    chatCanShow: (s) => s.type !== 'terminal',
    isChatMode: () => chatMode,
    chatDeliver: (s, text) => { sent.push([s.sessionId, text]); return Promise.resolve(); },
    chatSend: (key, t) => { sentChat.push([key, t.value]); },
    sessionChatEl: { querySelector: () => ta },
    requestAnimationFrame: () => {},
    document: {
      addEventListener() {}, getElementById: (id) => (id === 'terminal-area' ? area : id === 'terminal-split' || id === 'terminals' ? { parentElement: { insertBefore() {} }, nextSibling: null } : null),
      createElement: () => bar,
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/quick-sends.js'), 'utf8'), context);
  return { context, sent, sentChat, bar };
}
const altKey = (code, extra = {}) => ({ altKey: true, metaKey: false, ctrlKey: false, shiftKey: false, code, type: 'keydown', repeat: false, target: { closest: () => ({}) }, preventDefault() { this.prevented = true; }, ...extra });

test('Alt+1 types the first quick send into the session on screen, once', () => {
  const { context, sent } = page();
  const e = altKey('Digit1');
  assert.equal(context.handleQuickSendKey(e), true);
  assert.equal(e.prevented, true);
  assert.deepEqual(sent, [['s1', 'ok']]);
  assert.equal(context.handleQuickSendKey(altKey('Digit1', { repeat: true })), true, 'a held key is taken');
  assert.equal(sent.length, 1, 'but sends once');
  assert.equal(context.handleQuickSendKey(altKey('Digit2', { type: 'keyup' })), true);
  assert.equal(sent.length, 1, 'a key up sends nothing');
});

test('a digit past the end of the list does nothing, and in the chat the send goes through the composer', () => {
  const t = page();
  t.context.handleQuickSendKey(altKey('Digit9'));
  assert.deepEqual(t.sent, []);
  const c = page({ chatMode: true });
  c.context.handleQuickSendKey(altKey('Digit2'));
  assert.deepEqual(c.sentChat, [['main', 'continue']]);
  assert.deepEqual(c.sent, []);
});

test('plain terminals and other tabs take no quick send', () => {
  assert.equal(page({ type: 'terminal' }).context.handleQuickSendKey(altKey('Digit1')), false);
  assert.equal(page({ activeTab: 'github' }).context.handleQuickSendKey(altKey('Digit1')), false);
});

test('extra buttons share the row, between the quick sends and the edit pencil', () => {
  const { context } = page();
  const html = context.quickSendsHtml('<button class="chat-suggest-btn">Yes please</button>');
  const at = (needle) => html.indexOf(needle);
  assert.ok(at('data-qs="0"') < at('Yes please'));
  assert.ok(at('Yes please') < at('data-qs-edit'));
  assert.equal(context.quickSendsHtml().includes('qs-sep'), false, 'no separator without extras');
});
