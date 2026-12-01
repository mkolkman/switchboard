const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const transitions = require('../session-transitions');

const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

/** A transcript as Claude writes it after /clear: mode, caveat, then the command. */
function clearedTranscript(id, at) {
  return [
    { type: 'mode', mode: 'normal', sessionId: id },
    { type: 'user', sessionId: id, timestamp: at, message: { role: 'user', content: '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>' } },
    { type: 'user', sessionId: id, timestamp: at, message: { role: 'user', content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>' } },
  ].map(e => JSON.stringify(e)).join('\n') + '\n';
}

function setup({ oldWrittenAt, clearedAt, realSessionId = null }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-clear-'));
  const folder = '-proj';
  const dir = path.join(root, folder);
  fs.mkdirSync(dir);
  const oldFile = path.join(dir, `${OLD}.jsonl`);
  fs.writeFileSync(oldFile, '{"type":"user"}\n');
  fs.utimesSync(oldFile, oldWrittenAt / 1000, oldWrittenAt / 1000);
  const session = { projectFolder: folder, knownJsonlFiles: new Set([`${OLD}.jsonl`]), realSessionId };
  const activeSessions = new Map([[OLD, session]]);
  const sent = [];
  const archived = [];
  transitions.init({
    PROJECTS_DIR: root, activeSessions, log: { info() {}, debug() {}, error() {} },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }),
    rekeyMcpServer: () => {},
    archiveSession: (id) => archived.push(id),
  });
  fs.writeFileSync(path.join(dir, `${NEW}.jsonl`), clearedTranscript(NEW, new Date(clearedAt).toISOString()));
  return { folder, activeSessions, session, sent, archived };
}

test('/clear moves the running session onto its new transcript', () => {
  const t = Date.parse('2026-12-01T19:52:54.000Z');
  const { folder, activeSessions, session, sent, archived } = setup({ oldWrittenAt: t, clearedAt: t + 300 });
  transitions.detectSessionTransitions(folder);
  assert.equal(session.realSessionId, NEW);
  assert.deepEqual(archived, [OLD]);
  assert.deepEqual([...activeSessions.keys()], [NEW]);
  assert.deepEqual(sent, [['session-forked', OLD, NEW]]);
});

test('a session can /clear again after an earlier transition', () => {
  const t = Date.parse('2026-12-01T19:52:54.000Z');
  const { folder, session } = setup({ oldWrittenAt: t, clearedAt: t + 300, realSessionId: OLD });
  transitions.detectSessionTransitions(folder);
  assert.equal(session.realSessionId, NEW);
});

test('another session\'s /clear in the same folder is left alone', () => {
  const t = Date.parse('2026-12-01T19:52:54.000Z');
  const { folder, activeSessions, session } = setup({ oldWrittenAt: t - 3600 * 1000, clearedAt: t });
  transitions.detectSessionTransitions(folder);
  assert.equal(session.realSessionId, null);
  assert.deepEqual([...activeSessions.keys()], [OLD]);
  assert.ok(!activeSessions.has(OTHER));
});
