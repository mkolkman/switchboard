// --- Threads in the Chat tab ---
// A thread is a side conversation that branches off one reply of a session.
// It is a session of its own: a copy of the parent's transcript up to that
// reply, under a new id, which Claude then resumes like any other session.
//
// Claude's own fork cannot stop at a message in an interactive session
// (--resume-session-at only works with --print), so the copy is made here.
// Only the reply's ancestry is kept (parentUuid chain), which is also what
// Claude would load on resume: later turns and side branches stay behind.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * The transcript lines (parsed) that make up the conversation up to atUuid,
 * in their original order, re-labelled with sessionId. Null when atUuid is
 * not in the transcript.
 */
function threadEntries(entries, atUuid, sessionId) {
  const byUuid = new Map();
  for (const e of entries) if (e && e.uuid) byUuid.set(e.uuid, e);
  if (!byUuid.has(atUuid)) return null;
  const chain = new Set();
  for (let u = atUuid; u && byUuid.has(u) && !chain.has(u); u = byUuid.get(u).parentUuid) chain.add(u);
  return entries.filter(e => e && chain.has(e.uuid)).map(e => ({ ...e, sessionId }));
}

/** Write the thread's transcript next to the parent's; returns its new session id. */
function createThreadTranscript(parentPath, atUuid) {
  const entries = [];
  for (const line of fs.readFileSync(parentPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch {}
  }
  const sessionId = crypto.randomUUID();
  const lines = threadEntries(entries, atUuid, sessionId);
  if (!lines || !lines.length) throw new Error('That message is not in the session any more');
  const target = path.join(path.dirname(parentPath), sessionId + '.jsonl');
  fs.writeFileSync(target, lines.map(e => JSON.stringify(e)).join('\n') + '\n', { flag: 'wx' });
  return { sessionId, path: target };
}

module.exports = { threadEntries, createThreadTranscript };
