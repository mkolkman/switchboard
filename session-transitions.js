const path = require('path');
const fs = require('fs');

/**
 * Fork / plan-accept detection for active PTY sessions.
 * Call init(ctx) once with shared context.
 */
let PROJECTS_DIR, activeSessions, getMainWindow, log, rekeyMcpServer, copySessionAssignment, archiveSession;

function init(ctx) {
  PROJECTS_DIR = ctx.PROJECTS_DIR;
  activeSessions = ctx.activeSessions;
  getMainWindow = ctx.getMainWindow;
  log = ctx.log;
  rekeyMcpServer = ctx.rekeyMcpServer;
  // A fork inherits its parent's project (db.js). Optional so the
  // tests that exercise detection alone need not provide it.
  copySessionAssignment = ctx.copySessionAssignment || null;
  // The transcript a /clear left behind goes to the archive: one row per terminal.
  archiveSession = ctx.archiveSession || null;
}

// --- Fork / plan-accept / clear detection ---

// How close the /clear entry of a new transcript lies to the old one's last write.
const CLEAR_WINDOW_MS = 20 * 1000;

/** Read first few lines of a new .jsonl to extract signals.
 *  Skips file-history-snapshot lines which can be very large (tens of KB)
 *  and reads up to 512KB to find the first user/assistant entry. */
function readNewSessionSignals(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(524288);
    const bytesRead = fs.readSync(fd, buf, 0, 524288, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, bytesRead);
    const lines = head.split('\n').filter(Boolean);
    let forkedFrom = null;
    let planContent = false;
    let slug = null;
    let parentSessionId = null;
    let hasSnapshots = false;
    let clearedAt = null; // when /clear started this transcript in a running session
    for (const line of lines) {
      const entry = JSON.parse(line);
      // Skip snapshot lines — they carry no fork/session signals
      if (entry.type === 'file-history-snapshot') { hasSnapshots = true; continue; }
      if (entry.forkedFrom) forkedFrom = entry.forkedFrom.sessionId;
      if (entry.planContent) planContent = true;
      if (entry.slug && !slug) slug = entry.slug;
      // --fork-session copies messages with original sessionId
      if (entry.sessionId && !parentSessionId) parentSessionId = entry.sessionId;
      if (entry.type === 'user' || entry.type === 'assistant') {
        const content = typeof entry.message?.content === 'string' ? entry.message.content : '';
        // /clear opens the new transcript with a caveat line, then the command itself.
        if (content.includes('<local-command-caveat>')) continue;
        if (content.includes('<command-name>/clear</command-name>')) clearedAt = Date.parse(entry.timestamp) || null;
        // Stop after finding a user or assistant message
        break;
      }
    }
    return { forkedFrom, planContent, slug, parentSessionId, hasSnapshots, clearedAt };
  } catch {
    return { forkedFrom: null, planContent: false, slug: null, parentSessionId: null, hasSnapshots: false, clearedAt: null };
  }
}

/** Read tail of old session file for ExitPlanMode and slug */
function readOldSessionTail(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    const readSize = Math.min(size, 8192);
    const buf = Buffer.alloc(readSize);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, size - readSize);
    fs.closeSync(fd);
    const tail = buf.toString('utf8');
    const hasExitPlanMode = tail.includes('ExitPlanMode');
    // Extract slug from tail (last occurrence)
    let slug = null;
    const slugMatches = tail.match(/"slug"\s*:\s*"([^"]+)"/g);
    if (slugMatches) {
      const last = slugMatches[slugMatches.length - 1].match(/"slug"\s*:\s*"([^"]+)"/);
      if (last) slug = last[1];
    }
    return { hasExitPlanMode, slug };
  } catch {
    return { hasExitPlanMode: false, slug: null };
  }
}

/** Detect fork or plan-accept transitions for active PTY sessions in a folder */
function detectSessionTransitions(folder) {
  const folderPath = path.join(PROJECTS_DIR, folder);
  let currentFiles;
  try {
    currentFiles = fs.readdirSync(folderPath).filter(f => f.endsWith('.jsonl'));
  } catch { return; }

  detectClears(folder, currentFiles);

  for (const [sessionId, session] of [...activeSessions]) {
    // A session whose real id has already been adopted (by the launch matcher,
    // which claims forks) must not be transitioned a second time.
    if (session.realSessionId) continue;
    if (session.exited || session.isPlainTerminal || !session.knownJsonlFiles || session.projectFolder !== folder) {
      if (!session.exited && !session.isPlainTerminal && session.forkFrom) {
        log.info(`[fork-detect] skipped session=${sessionId} forkFrom=${session.forkFrom||'none'} reason=${session.exited ? 'exited' : session.isPlainTerminal ? 'terminal' : !session.knownJsonlFiles ? 'noKnown' : 'folderMismatch('+session.projectFolder+' vs '+folder+')'}`);
      }
      continue;
    }

    const newFiles = currentFiles.filter(f => !session.knownJsonlFiles.has(f));

    if (newFiles.length > 0) log.debug(`[detect] session=${sessionId} forkFrom=${session.forkFrom||'none'} folder=${folder} newFiles=${newFiles.length} knownCount=${session.knownJsonlFiles.size} currentCount=${currentFiles.length}`);

    if (newFiles.length === 0) continue;

    const emptyFiles = new Set(); // files with no signals yet (still being written)

    for (const newFile of newFiles) {
      const newFilePath = path.join(folderPath, newFile);
      const newId = path.basename(newFile, '.jsonl');
      const signals = readNewSessionSignals(newFilePath);

      // File exists but has no parseable content yet — skip and retry next cycle
      // But if the file's mtime is older than 1 hour, treat it as stale and archive it
      if (!signals.forkedFrom && !signals.parentSessionId && !signals.slug && !signals.planContent) {
        // Fork file with only snapshots (no user turn yet) — match immediately
        if (signals.hasSnapshots && session.forkFrom && !session.realSessionId) {
          log.info(`[detect] session=${sessionId} matching snapshot-only fork file=${newId}`);
          // Fall through to matching logic — will match via the fork-snapshot path below
        } else {
          let stale = false;
          try {
            const mtime = fs.statSync(path.join(folderPath, newFile)).mtimeMs;
            if (Date.now() - mtime > 3600000) stale = true;
          } catch {}
          if (stale) {
            log.info(`[detect] session=${sessionId} archiving stale empty file=${newId}`);
          } else {
            emptyFiles.add(newFile);
          }
          continue;
        }
      }

      if (session.forkFrom) {
        log.info(`[detect] session=${sessionId} checking newFile=${newId} signals=${JSON.stringify({forkedFrom: signals.forkedFrom||null, parentSessionId: signals.parentSessionId||null, slug: signals.slug||null})} forkFrom=${session.forkFrom}`);
      } else {
        log.debug(`[detect] session=${sessionId} checking newFile=${newId} signals=${JSON.stringify({forkedFrom: signals.forkedFrom||null, parentSessionId: signals.parentSessionId||null, slug: signals.slug||null})} forkFrom=none`);
      }

      // A /clear is detectClears' (it may land in another folder than the session's).
      if (signals.clearedAt) continue;

      let matched = false;

      // Fork: forkedFrom.sessionId matches this active PTY or the session it was forked from
      if (!matched && (signals.forkedFrom === sessionId || (session.forkFrom && signals.forkedFrom === session.forkFrom))) {
        matched = true;
      }
      // --fork-session: new file's parentSessionId matches the forkFrom source,
      // and the new file's name (newId) differs from both our PTY id and the source
      if (!matched && session.forkFrom && signals.parentSessionId === session.forkFrom && newId !== session.forkFrom) {
        matched = true;
      }
      // Fork file with only snapshots — no user turn yet, but this session is waiting for a fork
      if (!matched && signals.hasSnapshots && session.forkFrom && !session.realSessionId) {
        matched = true;
      }

      if (session.forkFrom && !matched) {
        log.info(`[detect] session=${sessionId} NO MATCH for newFile=${newId} forkFrom=${session.forkFrom} parentSessionId=${signals.parentSessionId||'null'} forkedFrom=${signals.forkedFrom||'null'}`);
      }

      // Plan-accept: shared slug + planContent + old session has ExitPlanMode
      if (!matched && signals.planContent && signals.slug) {
        const oldFilePath = path.join(folderPath, sessionId + '.jsonl');
        const oldTail = readOldSessionTail(oldFilePath);
        if (oldTail.hasExitPlanMode && oldTail.slug === signals.slug) {
          // Temporal check: new file created within 30s of old file's last modification
          try {
            const oldMtime = fs.statSync(oldFilePath).mtimeMs;
            const newMtime = fs.statSync(newFilePath).mtimeMs;
            if (Math.abs(newMtime - oldMtime) < 30000) {
              matched = true;
            }
          } catch {}
        }
      }

      if (matched) {
        session.knownJsonlFiles = new Set(currentFiles);
        moveSession(session, sessionId, newId, signals.forkedFrom || session.forkFrom ? 'fork' : 'plan-accept', signals);
        break; // Only one transition per session per flush
      }
    }

    // Update known files, but exclude empty ones so they get rechecked next cycle
    const updated = new Set(currentFiles);
    for (const f of emptyFiles) updated.delete(f);
    session.knownJsonlFiles = updated;
  }
}

/** Put a running session onto its new transcript: the app, the daemon and the renderer follow. */
function moveSession(session, sessionId, newId, kind, signals = {}) {
  log.info(`[session-transition] ${sessionId} → ${newId} (${kind})`);
  session.realSessionId = newId;
  // Update slug from new session
  if (signals.slug) session.sessionSlug = signals.slug;
  activeSessions.delete(sessionId);
  activeSessions.set(newId, session);
  // Re-key MCP server to match new session ID
  rekeyMcpServer(sessionId, newId);
  if (copySessionAssignment) {
    // The launch id carries the filing when the session was started from
    // a project; otherwise a fork inherits the filing of its source.
    try {
      const copied = copySessionAssignment(sessionId, newId);
      if (!copied && session.forkFrom) copySessionAssignment(session.forkFrom, newId);
    } catch (err) { log.error?.('[session-transition] assignment copy failed', err); }
  }
  if (kind === 'clear' && archiveSession) {
    try { archiveSession(sessionId); } catch (err) { log.error?.('[session-transition] archiving the cleared transcript failed', err); }
  }
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('session-forked', sessionId, newId);
  }
}

// --- /clear ---
// /clear goes on in the same terminal with a new transcript. That one is
// written in the project folder of where the session is now: after it moved
// into a worktree, not the folder it started in. So a new transcript that
// begins with /clear is matched against every running Claude session, by the
// moment its current transcript was last written.

const clearChecked = new Set(); // transcript paths read already
const CLEAR_RECENT_MS = 10 * 60 * 1000;

/** The project folder holding a session's current transcript, found once and then remembered. */
function transcriptFolderOf(session, id) {
  for (const folder of [session.transcriptFolder, session.projectFolder]) {
    if (folder && fs.existsSync(path.join(PROJECTS_DIR, folder, `${id}.jsonl`))) return folder;
  }
  // After a restart the app knows only the folder the terminal started in.
  try {
    for (const folder of fs.readdirSync(PROJECTS_DIR)) {
      if (fs.existsSync(path.join(PROJECTS_DIR, folder, `${id}.jsonl`))) return folder;
    }
  } catch {}
  return null;
}

function detectClears(folder, files) {
  const folderPath = path.join(PROJECTS_DIR, folder);
  const now = Date.now();
  for (const file of files) {
    const key = path.join(folderPath, file);
    if (clearChecked.has(key)) continue;
    const newId = path.basename(file, '.jsonl');
    let mtime;
    try { mtime = fs.statSync(path.join(folderPath, file)).mtimeMs; } catch { continue; }
    // Old ones are no news; they are not read at all.
    if (now - mtime > CLEAR_RECENT_MS) { clearChecked.add(key); continue; }
    if (activeSessions.has(newId)) { clearChecked.add(key); continue; }
    const signals = readNewSessionSignals(path.join(folderPath, file));
    // Nothing said yet: look again on its next write.
    if (!signals.clearedAt && !signals.forkedFrom && !signals.slug && !signals.planContent && !hasUserTurn(path.join(folderPath, file))) continue;
    clearChecked.add(key);
    if (!signals.clearedAt) continue;
    let best = null;
    for (const [id, session] of activeSessions) {
      if (session.exited || session.isPlainTerminal || (session.runtime && session.runtime !== 'claude')) continue;
      const own = transcriptFolderOf(session, id);
      if (!own) continue;
      let oldMtime;
      try { oldMtime = fs.statSync(path.join(PROJECTS_DIR, own, `${id}.jsonl`)).mtimeMs; } catch { continue; }
      const gap = Math.abs(signals.clearedAt - oldMtime);
      if (gap < CLEAR_WINDOW_MS && (!best || gap < best.gap)) best = { id, session, gap };
    }
    if (!best) continue;
    best.session.transcriptFolder = folder;
    if (folder === best.session.projectFolder && best.session.knownJsonlFiles) best.session.knownJsonlFiles.add(file);
    moveSession(best.session, best.id, newId, 'clear', signals);
  }
  if (clearChecked.size > 5000) clearChecked.clear();
}

/** Whether a transcript has a user or assistant entry yet. */
function hasUserTurn(filePath) {
  try {
    const head = fs.readFileSync(filePath, 'utf8').slice(0, 524288);
    return /"type":"(user|assistant)"/.test(head);
  } catch { return false; }
}

module.exports = { init, detectSessionTransitions };
