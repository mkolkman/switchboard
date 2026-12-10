const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { threadEntries, createThreadTranscript } = require('../chat-thread');

const transcript = [
  { type: 'mode', sessionId: 'p' },
  { type: 'user', uuid: 'u1', parentUuid: null, sessionId: 'p' },
  { type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: 'p' },
  { type: 'user', uuid: 'u2', parentUuid: 'a1', sessionId: 'p' },
  { type: 'assistant', uuid: 'a2', parentUuid: 'u2', sessionId: 'p' },
  // a rewound branch off a1, after the main line
  { type: 'user', uuid: 'u3', parentUuid: 'a1', sessionId: 'p' },
];

test('threadEntries keeps the ancestry of the reply, relabelled', () => {
  const out = threadEntries(transcript, 'a1', 't');
  assert.deepEqual(out.map(e => e.uuid), ['u1', 'a1']);
  assert.ok(out.every(e => e.sessionId === 't'));
  assert.equal(transcript[1].sessionId, 'p', 'the parent is not changed');
  assert.deepEqual(threadEntries(transcript, 'a2', 't').map(e => e.uuid), ['u1', 'a1', 'u2', 'a2']);
  assert.equal(threadEntries(transcript, 'nope', 't'), null);
});

test('createThreadTranscript writes the copy next to the parent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-thread-'));
  const parent = path.join(dir, 'p.jsonl');
  fs.writeFileSync(parent, transcript.map(e => JSON.stringify(e)).join('\n') + '\n');
  const { sessionId, path: file } = createThreadTranscript(parent, 'a2');
  assert.equal(path.dirname(file), dir);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(e => e.uuid), ['u1', 'a1', 'u2', 'a2']);
  assert.ok(lines.every(e => e.sessionId === sessionId));
  assert.throws(() => createThreadTranscript(parent, 'missing'));
});
