const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/** up-next.js with stand-ins for the app around it; the state is what the tests read. */
function setup({ unreadOn = false } = {}) {
  const store = new Map(unreadOn ? [['upNextUnread', '1']] : []);
  const element = () => ({ style: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, prepend() {}, appendChild() {}, set innerHTML(v) { this.html = v; }, get innerHTML() { return this.html; } });
  const shown = [];
  const ending = new Set();
  const sessions = new Map(['a', 'b', 'c', 'd'].map((id, i) => [id, { sessionId: id, modified: new Date(2026, 0, 1, i).toISOString() }]));
  const context = vm.createContext({
    ...require('../public/up-next-model'),
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    document: { createElement: element, getElementById: () => null, querySelector: () => null },
    terminalArea: element(), planViewer: element(), statsViewer: element(), memoryViewer: element(), settingsViewer: element(), jsonlViewer: element(), placeholder: element(), terminalHeader: element(),
    isMac: true,
    activeTab: 'sessions',
    gridViewActive: false,
    activeSessionId: null,
    sessionMap: sessions,
    openSessions: new Map(),
    attentionSessions: new Set(),
    responseReadySessions: new Set(),
    sessionBusyState: new Map(),
    sessionEventTime: (s) => new Date(s.modified).getTime(),
    sessionTitle: (s) => `Session ${s.sessionId}`,
    isSessionRunning: () => true,
    escapeHtml: String,
    kbdTitle: (l) => l, chatCanShow: () => true, isChatMode: () => false, toggleSessionViewMode: () => {}, PICONS: { terminal: () => '', messages: () => '' },
    kbdAttrs: () => '',
    kbdLabel: () => '',
    showContextMenu() {},
    markUnread(id) { context.responseReadySessions.add(id); },
    bumpSessionEvent() {},
    onSessionStatusChanged() {},
    showSession: (id) => { shown.push(id); context.activeSessionId = id; context.upNextOnActive(id); },
    openSession: (s) => { shown.push(s.sessionId); context.activeSessionId = s.sessionId; context.upNextOnActive(s.sessionId); },
    setInterval() {},
    setTimeout() {},
    endingSessionIds: () => ending,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/up-next.js'), 'utf8'), context);
  return { context, shown, store, ending };
}
const run = (context, code) => vm.runInContext(code, context);

test('entering Up next brings up the session that has waited longest', () => {
  const { context, shown } = setup();
  context.attentionSessions.add('c'); context.attentionSessions.add('b');
  run(context, 'toggleUpNext()');
  assert.deepEqual(shown, ['b']);
  assert.equal(run(context, 'upNextCurrent'), 'b');
});

test('moving on goes to the next one, then to the calm screen; back returns', () => {
  const { context, shown } = setup();
  context.attentionSessions.add('a'); context.attentionSessions.add('b');
  run(context, 'toggleUpNext()');
  run(context, 'upNextMoveOn()');
  assert.deepEqual(shown, ['a', 'b']);
  run(context, 'upNextMoveOn()'); // b is up, a is behind it but already shown: it is still in the stack
  assert.equal(run(context, 'upNextCurrent'), 'a');
  context.attentionSessions.clear();
  run(context, 'upNextMoveOn()');
  assert.equal(run(context, 'upNextCurrent'), null, 'nothing waits: calm');
  run(context, 'upNextGoBack()');
  assert.ok(['a', 'b'].includes(run(context, 'upNextCurrent')));
});

test('the session that is up stays up when it no longer needs you', () => {
  const { context } = setup();
  context.attentionSessions.add('a');
  run(context, 'toggleUpNext()');
  context.attentionSessions.delete('a');
  run(context, 'upNextSync()');
  assert.equal(run(context, 'upNextCurrent'), 'a');
});

test('a session that starts waiting while the calm screen shows comes up at once', () => {
  const { context, shown } = setup();
  run(context, 'toggleUpNext()');
  assert.equal(run(context, 'upNextCurrent'), null);
  context.attentionSessions.add('d');
  run(context, 'onUpNextStatusChanged()');
  assert.deepEqual(shown, ['d']);
});

test('unread sessions only join with the filter on', () => {
  const off = setup();
  off.context.responseReadySessions.add('c');
  run(off.context, 'toggleUpNext()');
  assert.equal(run(off.context, 'upNextCurrent'), null);
  const on = setup({ unreadOn: true });
  on.context.responseReadySessions.add('c');
  run(on.context, 'toggleUpNext()');
  assert.equal(run(on.context, 'upNextCurrent'), 'c');
});

test('parking the session that is up moves on, and a parked one stays out until unparked', () => {
  const { context, store } = setup();
  context.attentionSessions.add('a'); context.attentionSessions.add('b');
  run(context, 'toggleUpNext()');
  run(context, "parkSession('a')");
  assert.equal(run(context, 'upNextCurrent'), 'b');
  assert.deepEqual(JSON.parse(store.get('parkedSessions')), { a: null });
  run(context, 'upNextMoveOn()');
  assert.equal(run(context, 'upNextCurrent'), null, 'a is parked: nothing else waits');
  run(context, "unparkSession('a')");
  assert.equal(run(context, 'upNextCurrent'), 'a', 'it still needs you, so it is back');
});

test('a snooze that ended brings the session back as unread, and one whose session is gone is dropped', () => {
  const { context } = setup();
  run(context, "parkSession('c', 'hour')");
  run(context, "parkedSessions.set('c', Date.now() - 1000); parkedSessions.set('gone', null); releaseParked()");
  assert.equal(run(context, "isParked('c')"), false);
  assert.equal(run(context, "isParked('gone')"), false);
  assert.ok(context.responseReadySessions.has('c'));
});

test('the keys: Cmd+Shift+U toggles, Cmd+J moves on only inside Up next', () => {
  const { context, shown } = setup();
  context.attentionSessions.add('a'); context.attentionSessions.add('b');
  const key = (code, extra = {}) => ({ type: 'keydown', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, code, preventDefault() {}, ...extra });
  assert.equal(context.handleUpNextKey(key('KeyJ')), false, 'not in Up next: Cmd+J is left alone');
  assert.equal(context.handleUpNextKey(key('KeyU', { shiftKey: true })), true);
  assert.deepEqual(shown, ['a']);
  assert.equal(context.handleUpNextKey(key('KeyJ')), true);
  assert.deepEqual(shown, ['a', 'b']);
  assert.equal(context.handleUpNextKey(key('KeyJ', { shiftKey: true })), true);
  assert.equal(run(context, 'upNextCurrent'), 'a');
});

test('ending the session that is up moves on at once, and Undo brings it back on top', () => {
  const { context, shown, ending } = setup();
  context.attentionSessions.add('a'); context.attentionSessions.add('b');
  run(context, 'toggleUpNext()');
  assert.equal(run(context, 'upNextCurrent'), 'a');
  ending.add('a');
  run(context, "onUpNextEnding('a', 'begin')");
  assert.equal(run(context, 'upNextCurrent'), 'b', 'the card is gone and the next shows');
  ending.delete('a');
  run(context, "onUpNextEnding('a', 'undo')");
  assert.equal(run(context, 'upNextCurrent'), 'a', 'the undone one is back on top');
  assert.equal(shown.at(-1), 'a');
});

test('card notes fold to a count in the header and open in full on a click', () => {
  const { context } = setup();
  Object.assign(context, {
    ...require('../public/card-notes'),
    sessionContexts: () => [{ kind: 'pr', key: 'o/r#1', label: '#1' }],
    sessionCtxPr: () => ({ state: 'OPEN', mergeable: 'CONFLICTING' }),
  });
  context.sessionMap.get('a').messageCount = 0;
  context.attentionSessions.add('a');
  run(context, 'toggleUpNext()');
  assert.match(run(context, 'upNextNotesToggleOnly("a")'), /1 note/);
  assert.equal(run(context, 'upNextNotesListOnly("a")'), '');
  run(context, 'upNextNotesOpen.add("a")');
  assert.match(run(context, 'upNextNotesListOnly("a")'), /#1 is not merging: it conflicts/);
  assert.equal(run(context, 'upNextNotesToggleOnly("b")').includes('note'), true);
});
