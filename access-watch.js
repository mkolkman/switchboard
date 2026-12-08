/**
 * access-watch.js: which session is asking for access. macOS shows every
 * privacy dialog (TCC) and 1Password every approval as coming from
 * Switchboard, because the sessions run under it; with several sessions at
 * once nobody can tell which one asks, or why.
 *
 * - macOS dialogs: tccd logs AUTHREQ_PROMPTING the moment it shows one, with
 *   the pid of the process that asked, and AUTHREQ_RESULT once answered.
 *   `log stream` hands both over within milliseconds.
 * - 1Password: its approval is no TCC dialog and logs nothing we can read.
 *   An `op` that is still running after a poll or two waits for it, so `op`
 *   processes are polled; one is done when it exits. Its SSH agent asks too,
 *   when a session's `ssh` (git over SSH) opens a new connection; an `ssh`
 *   runs a while anyway, so it only counts while a 1Password dialog is on
 *   screen, and is done once that dialog is gone.
 *
 * Either way the process is traced up the process tree to the `claude` of a
 * session. Its command line is shown, `op`'s without arguments that hold a
 * value (`password=…`), with why: the session's transcript already holds the
 * tool call that is still running (runningToolReason).
 */

const { spawn, execFile } = require('child_process');
const { findDialog, listWindows } = require('./dialog-windows');

// The services a dialog asks for, in the words the banner uses.
const SERVICE_LABELS = {
  SystemPolicyAppData: 'data of another app',
  SystemPolicyDocumentsFolder: 'your Documents folder',
  SystemPolicyDownloadsFolder: 'your Downloads folder',
  SystemPolicyDesktopFolder: 'your Desktop folder',
  SystemPolicyAllFiles: 'all your files',
  SystemPolicyNetworkVolumes: 'network volumes',
  SystemPolicyRemovableVolumes: 'removable volumes',
  SystemPolicyAppBundles: 'other apps',
  Photos: 'your photos',
  MediaLibrary: 'your media library',
  AddressBook: 'your contacts',
  Calendar: 'your calendars',
  Reminders: 'your reminders',
  AppleEvents: 'control of another app',
  Accessibility: 'accessibility',
  ListenEvent: 'input monitoring',
  ScreenCapture: 'screen recording',
  Camera: 'the camera',
  Microphone: 'the microphone',
};

const OP_POLL_MS = 700;
// How often one `ssh` is checked against the screen before it is let be.
const SSH_LOOKS = 20;
// An ssh is done once its dialog stayed away this many polls in a row.
const SSH_GONE_POLLS = 1;
// A macOS dialog nobody answered for this long is let go: an answer was missed.
const TCC_STALE_MS = 10 * 60 * 1000;
// Claude Code writes a tool call to the transcript a moment after it starts: look again.
const REASON_RETRIES_MS = [0, 400, 1000, 2000];
// A ! command reaches the transcript only once it has finished, so while its
// dialog waits there is nothing to find: no running tool call means that.
const NO_TOOL_REASON = { tool: 'bash', why: "No tool call of Claude's is running: probably a ! command typed in the session.", detail: '' };
// Commands Claude Code runs on its own, not for a tool call or a ! command:
// named for what they are, without looking in the transcript.
const KNOWN_COMMANDS = [
  {
    // Before it clones or updates a plugin marketplace from GitHub, Claude
    // Code tries SSH to pick between an SSH and an HTTPS remote.
    match: (c) => /^ssh\s/.test(c) && /\s-T(\s|$)/.test(c) && /BatchMode=yes/.test(c) && /ConnectTimeout=\d+/.test(c) && /\sgit@github\.com\s*$/.test(c),
    reason: { tool: 'claude', why: 'Claude Code checks whether SSH to GitHub works before it updates your plugin marketplaces. Nothing in this session asked for it.', detail: '' },
  },
];

/** The reason for a command Claude Code runs on its own, or null. */
function knownCommandReason(command) {
  const text = String(command || '').trim();
  const known = KNOWN_COMMANDS.find(k => k.match(text));
  return known ? known.reason : null;
}
const HISTORY_LIMIT = 20;

/** A tccd line saying it shows a dialog: { msgId, subject, service, pid }, or null. */
function parsePrompting(message) {
  const text = String(message || '');
  if (!text.includes('AUTHREQ_PROMPTING')) return null;
  const msgId = (text.match(/msgID=([\d.]+)/) || [])[1];
  const subject = (text.match(/subject=Sub:\{([^}]+)\}/) || [])[1];
  const service = (text.match(/service=kTCCService(\w+)/) || [])[1];
  const pid = Number((text.match(/Resp:\{TCCDProcess: identifier=[^,]*, pid=(\d+)/) || [])[1]);
  if (!msgId || !service || !pid) return null;
  return { msgId, subject: subject || null, service, pid };
}

/** A tccd line with a dialog's answer: { msgId, allowed }, or null. */
function parseResult(message) {
  const text = String(message || '');
  if (!text.includes('AUTHREQ_RESULT')) return null;
  const msgId = (text.match(/msgID=([\d.]+)/) || [])[1];
  const value = Number((text.match(/authValue=(\d+)/) || [])[1]);
  return msgId ? { msgId, allowed: value === 2 } : null;
}

/** `ps -axo pid=,ppid=,command=` as a Map pid → { ppid, command }. */
function parsePs(text) {
  const table = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), command: m[3] });
  }
  return table;
}

/** Whether a process has started another one (in a parsePs table). */
function hasChild(table, pid) {
  for (const row of table.values()) if (row.ppid === pid) return true;
  return false;
}

/**
 * Who a process belongs to, up its process tree: the session whose `claude`
 * it runs under (sessionId), whether it runs under Switchboard at all, and
 * its own command line.
 */
function traceProcess(table, pid, { appPids = [] } = {}) {
  const command = table.get(pid)?.command || '';
  const app = new Set(appPids.map(Number));
  let sessionId = null;
  let underApp = false;
  for (let p = pid, hops = 0; p > 1 && hops < 40; hops++) {
    if (app.has(p)) underApp = true;
    const row = table.get(p);
    if (!row) break;
    const m = !sessionId && row.command.match(/(?:^|\/)claude\b.*?--(?:session-id|resume)[ =]([0-9a-f-]{36})/);
    if (m) sessionId = m[1];
    if (/\/Switchboard\.app\/Contents\/MacOS\/|pty-daemon\.js/.test(row.command)) underApp = true;
    p = row.ppid;
  }
  return { sessionId, underApp, command };
}

const COMMAND_MAX = 300;

/**
 * A command line as it may be shown. `ps` can run on into a process's
 * environment (a program that reuses its argument memory), so it stops at the
 * first NAME=value word; escapes like \012 become spaces.
 */
function safeCommand(command) {
  const words = String(command || '').replace(/\\0\d\d/g, ' ').trim().split(/\s+/).filter(Boolean);
  const env = words.findIndex(w => /^[A-Z_][A-Z0-9_]*=/.test(w));
  const text = (env >= 0 ? words.slice(0, env) : words).join(' ');
  return text.length > COMMAND_MAX ? `${text.slice(0, COMMAND_MAX - 1)}\u2026` : text;
}

/** An `op` command line to show: arguments that carry a value (`x=y`) are left out. */
function safeOpCommand(command) {
  const words = safeCommand(command).split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const name = words[0].split('/').pop();
  return [name, ...words.slice(1).filter(w => !w.includes('='))].join(' ');
}

/** The other app a path in the command reaches into, by its container id, or null. */
function containerOf(command) {
  return (String(command || '').match(/Library\/(?:Group )?Containers\/([^/\s]+)/) || [])[1] || null;
}

const WHY_MAX = 220;
// A call without a result that is older than this was cut off, not running.
const RUNNING_MAX_AGE_MS = 30 * 60 * 1000;

function blocksOf(entry) {
  const content = entry?.message?.content;
  if (Array.isArray(content)) return content;
  return typeof content === 'string' ? [{ type: 'text', text: content }] : [];
}

/** A tool call as a few words, for tools without a description of their own. */
function toolSummary(use) {
  const input = use.input || {};
  const target = input.file_path || input.path || input.pattern || input.url || input.command || '';
  return `${use.name}${target ? ` ${String(target).slice(0, 120)}` : ''}`;
}

/** The first sentence or two of what Claude wrote, short enough for a panel line. */
function shortText(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const sentences = flat.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [flat];
  let out = '';
  for (const s of sentences) {
    if (out && (out + s).length > WHY_MAX) break;
    out += s;
  }
  out = out.trim();
  return out.length > WHY_MAX ? `${out.slice(0, WHY_MAX - 1)}\u2026` : out;
}

/**
 * Why a session is running what asks for access, from its transcript
 * entries (oldest first): the tool call without a result yet, with what
 * Claude wrote just before it, else its own description of the command.
 * A `!` command typed in the session is the user's own. Null when neither.
 */
function runningToolReason(entries, now = Date.now()) {
  const recent = (e) => !e.timestamp || now - new Date(e.timestamp).getTime() < RUNNING_MAX_AGE_MS;
  const done = new Set();
  for (const e of entries) for (const b of blocksOf(e)) if (b.type === 'tool_result') done.add(b.tool_use_id);
  let running = null;
  let text = '';
  let userBash = false;
  for (const e of entries) {
    if (e.type === 'user') {
      const blocks = blocksOf(e);
      const plain = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
      if (/<bash-input>/.test(plain)) userBash = recent(e);
      if (/<bash-stdout>|<bash-stderr>/.test(plain)) userBash = false;
      // A new prompt starts a new turn: what Claude wrote before it no longer explains anything.
      if (!blocks.some(b => b.type === 'tool_result') && !/<bash-/.test(plain)) text = '';
      continue;
    }
    if (e.type !== 'assistant') continue;
    for (const b of blocksOf(e)) {
      if (b.type === 'text' && b.text.trim()) text = b.text;
      if (b.type === 'tool_use' && !done.has(b.id)) running = recent(e) ? { use: b, text } : null;
    }
  }
  if (running) {
    const description = String(running.use.input?.description || '').trim();
    return {
      tool: running.use.name,
      why: shortText(running.text) || description || toolSummary(running.use),
      detail: running.text && description ? description : '',
    };
  }
  return userBash ? { tool: 'bash', why: 'You ran this command yourself.', detail: '' } : null;
}

function describeService(service, command) {
  const label = SERVICE_LABELS[service] || service.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const container = service === 'SystemPolicyAppData' ? containerOf(command) : null;
  return container ? `${label} (${container})` : label;
}

class AccessWatch {
  /**
   * bundleId: the app the dialogs name (ai.doctly.switchboard, or Electron
   * in development); send(channel, payload) reaches the window.
   */
  constructor({ bundleId, send, explain = null, log = console, system = {} }) {
    this.bundleId = bundleId;
    // The machine, swappable in tests.
    this.system = { pgrep, psTable, findDialog, listWindows, ...system };
    this.explain = explain; // async sessionId → runningToolReason of its transcript
    this.send = send;
    this.log = log;
    this.pending = new Map(); // id → request still waiting
    this.history = []; // newest last, every request with its answer
    this.ops = new Map(); // op pid → { firstSeen, reported }
    this.early = new Map(); // tcc id → answer that came before its request was traced
    this.stream = null;
    this.timer = null;
  }

  start() {
    if (process.platform !== 'darwin') return;
    this.startStream();
    this.timer = setInterval(() => {
      this.pollOps().catch(err => this.log.warn?.(`[access] op poll: ${err.message}`));
      this.dropStale();
    }, OP_POLL_MS);
  }

  /** Lets go of macOS requests whose answer never came. */
  dropStale(now = Date.now()) {
    for (const entry of this.pending.values()) {
      if (entry.kind === 'tcc' && now - new Date(entry.at).getTime() > TCC_STALE_MS) this.answer(entry.id, 'unknown');
    }
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    const stream = this.stream;
    this.stream = null;
    stream?.kill();
  }

  startStream() {
    const stream = spawn('/usr/bin/log', ['stream', '--style', 'ndjson', '--predicate',
      'process == "tccd" AND (eventMessage CONTAINS "AUTHREQ_PROMPTING" OR eventMessage CONTAINS "AUTHREQ_RESULT")']);
    this.stream = stream;
    let buf = '';
    stream.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        this.onLogMessage(event.eventMessage).catch(err => this.log.warn?.(`[access] ${err.message}`));
      }
    });
    stream.on('error', (err) => this.log.warn?.(`[access] log stream: ${err.message}`));
    // Restarted when it ends by itself, never after stop().
    stream.on('exit', () => {
      if (this.stream !== stream) return;
      this.stream = null;
      setTimeout(() => { if (this.timer) this.startStream(); }, 5000);
    });
  }

  async onLogMessage(message) {
    const prompt = parsePrompting(message);
    if (prompt) {
      if (prompt.subject !== this.bundleId) return;
      const id = `tcc:${prompt.msgId}`;
      // Known from now on: its answer can come before the process is traced.
      this.early.set(id, null);
      const { sessionId, command } = traceProcess(await this.system.psTable(), prompt.pid, { appPids: [process.pid] });
      const answered = this.early.get(id);
      this.early.delete(id);
      this.add({
        id, kind: 'tcc', service: prompt.service, what: describeService(prompt.service, command),
        sessionId, command: safeCommand(command), pid: prompt.pid,
      }, answered);
      return;
    }
    const result = parseResult(message);
    if (!result) return;
    const id = `tcc:${result.msgId}`;
    const answer = result.allowed ? 'allowed' : 'denied';
    if (this.early.has(id)) this.early.set(id, answer);
    else if (this.pending.has(id)) this.answer(id, answer);
  }

  async pollOps() {
    const { pgrep, psTable, findDialog, listWindows } = this.system;
    const [opPids, sshPids] = await Promise.all([pgrep('op'), pgrep('ssh')]);
    const procs = [...opPids.map(pid => ({ pid, kind: 'op' })), ...sshPids.map(pid => ({ pid, kind: 'ssh' }))];
    const alive = new Set(procs.map(p => `${p.kind}:${p.pid}`));
    const now = Date.now();
    let dialog; // 1Password's dialog on screen, looked up once per poll and only when an ssh needs it
    const dialogUp = async () => {
      if (dialog === undefined) dialog = await findDialog(['1Password'], 0);
      return !!dialog;
    };
    // A reported ssh is done once 1Password's dialog is gone,
    // whether or not the ssh still runs: after the approval it goes on with
    // git's work, and it can also end (or be replaced) while the dialog waits.
    const sshDone = async (key, seen) => {
      if (await dialogUp()) { seen.gone = 0; return false; }
      if (++seen.gone < SSH_GONE_POLLS) return false;
      listWindows(['1Password']).then(w => this.log.info?.(`[access] ${key} done after ${now - seen.reportedAt} ms, 1Password windows: ${JSON.stringify(w)}`));
      this.answer(key, 'done');
      return true;
    };
    for (const [key, seen] of this.ops) {
      if (alive.has(key)) continue;
      if (seen.reported && !seen.skip && key.startsWith('ssh:')) {
        if (!seen.exited) this.log.info?.(`[access] ${key} exited after ${now - seen.reportedAt} ms`);
        seen.exited = true;
        if (await sshDone(key, seen)) this.ops.delete(key);
        continue;
      }
      this.ops.delete(key);
      if (seen.reported && !seen.skip) {
        this.log.info?.(`[access] ${key} exited after ${now - seen.reportedAt} ms`);
        this.answer(key, 'done');
      }
    }
    let table = null;
    for (const { pid, kind } of procs) {
      const key = `${kind}:${pid}`;
      const seen = this.ops.get(key);
      if (!seen) { this.ops.set(key, { firstSeen: now, reported: false, looks: 0, skip: false }); continue; }
      if (seen.skip) continue;
      if (seen.reported) {
        if (kind === 'ssh' && await sshDone(key, seen)) seen.skip = true;
        if (kind === 'op') {
          // `op run -- cmd` lives as long as its command: once that started, 1Password said yes.
          table = table || await psTable();
          if (hasChild(table, pid)) {
            seen.skip = true;
            this.log.info?.(`[access] ${key} started its command after ${now - seen.reportedAt} ms`);
            this.answer(key, 'done');
          }
        }
        continue;
      }
      table = table || await psTable();
      const { sessionId, underApp, command } = traceProcess(table, pid, { appPids: [process.pid] });
      // Not Switchboard's: an `op` or `ssh` in a terminal of its own, or the
      // 1Password CLI's own background process, never waiting.
      if (!underApp || (kind === 'op' && /(?:^|\/)op daemon\b/.test(command))) { seen.skip = true; continue; }
      // An `op run` already running its command was let through without waiting.
      if (kind === 'op' && hasChild(table, pid)) { seen.skip = true; continue; }
      if (kind === 'op') {
        // Still running a poll later: it waits for 1Password's approval.
        seen.reported = true;
        seen.reportedAt = now;
        this.log.info?.(`[access] ${key} under ${sessionId || 'no session'} waits for 1Password (${safeOpCommand(command)})`);
        this.add({ id: key, kind, what: '1Password', sessionId, command: safeOpCommand(command), pid });
        continue;
      }
      if (await dialogUp()) {
        seen.reported = true;
        seen.reportedAt = now;
        seen.gone = 0;
        this.log.info?.(`[access] ${key} under ${sessionId || 'no session'} waits for 1Password (${safeCommand(command)}), dialog: ${JSON.stringify(dialog)}`);
        this.add({ id: key, kind, what: '1Password SSH key', sessionId, command: safeCommand(command), pid });
        continue;
      }
      // What 1Password had on screen, once per ssh: the record if its dialog is ever missed.
      if (!seen.looks) listWindows(['1Password']).then(w => this.log.info?.(`[access] ssh ${pid} under ${sessionId || 'no session'}, 1Password windows: ${JSON.stringify(w)}`));
      if (++seen.looks >= SSH_LOOKS) seen.skip = true;
    }
  }

  /** A request shows at once; why it is asked follows when the transcript has it. */
  async add(request, answered = null) {
    const at = new Date().toISOString();
    // Answered while it was being traced: in the history, never waiting.
    const entry = { ...request, reason: null, at, answer: answered, answeredAt: answered ? at : undefined };
    if (!answered) this.pending.set(entry.id, entry);
    this.history.push(entry);
    if (this.history.length > 200) this.history.splice(0, this.history.length - 200);
    this.send('access-request', entry);
    if (answered) return;
    const known = knownCommandReason(request.command);
    if (known) {
      entry.reason = known;
      this.send('access-reason', { id: entry.id, reason: known });
      return;
    }
    if (!request.sessionId || !this.explain) return;
    for (const wait of REASON_RETRIES_MS) {
      if (wait) await new Promise(r => setTimeout(r, wait));
      try { entry.reason = await this.explain(request.sessionId); } catch (err) { this.log.warn?.(`[access] why: ${err.message}`); return; }
      if (entry.reason) {
        this.send('access-reason', { id: entry.id, reason: entry.reason });
        return;
      }
    }
    entry.reason = NO_TOOL_REASON;
    this.send('access-reason', { id: entry.id, reason: entry.reason });
  }

  answer(id, answer) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    entry.answer = answer;
    entry.answeredAt = new Date().toISOString();
    this.send('access-answer', { id, answer, answeredAt: entry.answeredAt });
  }

  /** What is waiting now, and the last requests per session, for a window that (re)loads. */
  snapshot() {
    const perSession = new Map();
    for (const e of this.history) {
      const key = e.sessionId || '';
      const list = perSession.get(key) || [];
      list.push(e);
      if (list.length > HISTORY_LIMIT) list.shift();
      perSession.set(key, list);
    }
    return { pending: [...this.pending.values()], history: [...perSession.values()].flat() };
  }
}

function psTable() {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-axo', 'pid=,ppid=,command='], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(parsePs(err ? '' : stdout)));
  });
}

function pgrep(name) {
  return new Promise((resolve) => {
    // Exit 1 is "none running".
    execFile('/usr/bin/pgrep', ['-x', name], (err, stdout) => resolve(String(stdout || '').split('\n').map(Number).filter(Boolean)));
  });
}

module.exports = { AccessWatch, knownCommandReason, runningToolReason, shortText, parsePrompting, parseResult, parsePs, traceProcess, safeCommand, safeOpCommand, containerOf, describeService, SERVICE_LABELS };
