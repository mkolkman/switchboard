/**
 * preview-mcp.js: an MCP server, over HTTP on 127.0.0.1, that gives each
 * Claude session two tools: open_preview, which shows a page in the browser
 * beside that session, and show_pr_files, which shows a PR's files in Files
 * changed beside it (a walkthrough's step).
 *
 * Claude Code only shows the model two tools of an IDE server (see
 * mcp-bridge.js), so this one is a server of its own, handed to the session
 * with --mcp-config. One server serves every session; the path names the
 * session, behind a token made at start-up.
 *
 * It also takes the links a session would open in the system browser: the
 * session's BROWSER is a script (browserScript) that sends a prototype page
 * here, to /open, and anything else on to the system browser.
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const SERVER_NAME = 'switchboard';
const TOOL_NAME = 'open_preview';
// What --allowedTools needs, so opening a preview never asks for permission.
const TOOL_ID = `mcp__${SERVER_NAME}__${TOOL_NAME}`;
const PR_FILES_TOOL_NAME = 'show_pr_files';
const PR_FILES_TOOL_ID = `mcp__${SERVER_NAME}__${PR_FILES_TOOL_NAME}`;
const END_TOOL_NAME = 'end_session';
const END_TOOL_ID = `mcp__${SERVER_NAME}__${END_TOOL_NAME}`;

const END_TOOL = {
  name: END_TOOL_NAME,
  description: 'Stop this session and archive it in Switchboard once your current turn ends. '
    + 'Call it only when the work is done and nothing is left for the user to answer or decide, '
    + 'and only in a session Switchboard started on its own (its instructions say so) or when the user asks for it. '
    + 'Write your final report first: the session stops right after the turn, and the report stays readable in the archive.',
  inputSchema: {
    type: 'object',
    properties: { reason: { type: 'string', description: 'Optional: one line on why the session is done' } },
  },
};

/** Told to a session Switchboard started on its own (auto-fix, a schedule). */
const AUTO_SESSION_INSTRUCTIONS = 'Switchboard started this session on its own (an auto-fix or a scheduled task); nobody is watching it. '
  + 'When your work is done and nothing is left for the user, write a short final report and then call end_session, '
  + 'so the session stops and is archived. When you need the user (a decision, an approval, something you could not do), '
  + 'ask them and do not call end_session.';

const TOOLS = [{
  name: TOOL_NAME,
  description: 'Open a web page in the browser panel beside this session in Switchboard, for the user to look at. '
    + 'Use it when you have something to show: a dev server you started (http://localhost:5173), '
    + 'a static HTML file you wrote (its absolute path), or a published claude.ai artifact link. '
    + 'Use it instead of the Artifact tool\'s open action, which opens the system browser. '
    + 'The panel reloads by itself when your turn ends, so open a page once.',
  inputSchema: {
    type: 'object',
    properties: { url: { type: 'string', description: 'An http(s) URL, or the absolute path of a local HTML file' } },
    required: ['url'],
  },
}, {
  name: PR_FILES_TOOL_NAME,
  description: 'Show files of a pull request in Files changed beside this session in Switchboard, for the user to read along. '
    + 'Use it at the start of each step of a PR walkthrough, with that step\'s files in the order you discuss them. '
    + 'The file tree then shows only these files, the first one open; give a file the lines of the code you show '
    + '(in the new version) and the diff scrolls to them and marks them.',
  inputSchema: {
    type: 'object',
    properties: {
      pr: { type: 'string', description: 'The PR: owner/repo#123 or its GitHub URL' },
      step: { type: 'string', description: 'The step\'s title as you name it, e.g. "Stap 3: Adapters"' },
      files: {
        type: 'array',
        description: 'The step\'s files, paths relative to the repository root',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            lines: { type: 'string', description: 'Optional: a line or range in the new version, e.g. "23-31"' },
          },
          required: ['path'],
        },
      },
    },
    required: ['pr', 'files'],
  },
}];

/** The URL to load for what the tool was given, or an error to send back. */
function previewTarget(value) {
  const text = String(value || '').trim();
  if (/^https?:\/\//i.test(text)) return { url: text };
  if (/^file:\/\//i.test(text)) return { url: text };
  if (path.isAbsolute(text)) {
    if (!fs.existsSync(text)) return { error: `No file at ${text}` };
    return { url: pathToFileURL(text).href };
  }
  return { error: 'Give an http(s) URL or an absolute file path.' };
}

// Pages that belong beside the session; the rest (sign-ins, docs, GitHub) stays in the system browser.
const PREVIEW_PATTERNS = ['http://localhost*', 'https://localhost*', 'http://127.0.0.1*', 'http://0.0.0.0*', 'http://\\[::1\\]*', 'file://*', 'https://claude.ai/artifact/*', 'https://claude.ai/code/artifact/*'];

const BROWSER_SCRIPT = `#!/bin/sh
# Switchboard: a session's BROWSER. Prototype pages open beside the session,
# everything else in the system browser. Written by preview-mcp.js.
case "$1" in
  ${PREVIEW_PATTERNS.join('|')})
    if [ -n "$SWITCHBOARD_PREVIEW_OPEN" ] && curl -fsS -m 3 -X POST --data-urlencode "url=$1" "$SWITCHBOARD_PREVIEW_OPEN" >/dev/null 2>&1; then
      exit 0
    fi ;;
esac
exec open "$1"
`;

/** Write the BROWSER script into a folder of the app's own; its path. */
function browserScript(dir) {
  const file = path.join(dir, 'switchboard-browser.sh');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== BROWSER_SCRIPT) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, BROWSER_SCRIPT, { mode: 0o755 });
  }
  fs.chmodSync(file, 0o755);
  return file;
}

/** What show_pr_files was given, checked: { pr: 'owner/repo#n', title, files: [{ path, start, end }] } or { error }. */
function prFilesTarget(args) {
  const text = String(args?.pr || '').trim();
  const m = text.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i) || text.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
  if (!m) return { error: 'Give the PR as owner/repo#123 or its GitHub URL.' };
  const files = [];
  for (const f of Array.isArray(args?.files) ? args.files : []) {
    const filePath = String((typeof f === 'string' ? f : f?.path) || '').trim().replace(/^\/+/, '');
    if (!filePath) continue;
    const range = String(f?.lines || '').match(/^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/);
    const start = range ? Number(range[1]) : null;
    const end = range ? Number(range[2] || range[1]) : null;
    files.push({ path: filePath, start: start && end ? Math.min(start, end) : null, end: start && end ? Math.max(start, end) : null });
  }
  if (!files.length) return { error: 'Give at least one file of the PR.' };
  return { pr: `${m[1]}/${m[2]}#${m[3]}`, title: String(args?.step || '').trim().slice(0, 120), files };
}

/** The tool's answer for what the window reported: { shown, queued, missing } or { error }. */
function prFilesReply(step, result) {
  const text = (t) => [{ type: 'text', text: t }];
  if (!result || result.error) return { content: text(result?.error || 'Switchboard has no window to show them in.'), isError: true };
  if (result.queued) {
    return { content: text('Not shown yet: this session is not on screen in Switchboard. The files open beside it as soon as the user opens the session. Mention that to the user and go on.') };
  }
  const missing = result.missing || [];
  const shown = step.files.length - missing.length;
  return { content: text(`Showing ${shown} file${shown === 1 ? '' : 's'} of ${step.pr} beside the session.${missing.length ? ` Not in the PR, so not shown: ${missing.join(', ')}.` : ''}`) };
}

/**
 * One JSON-RPC request in, its response out (null for a notification). A
 * show_pr_files call answers with a promise: it waits for the window.
 */
function handleRpc(msg, sessionId, onOpen, onShowPrFiles = null, { onEndSession = null, isAutoSession = null } = {}) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  if (msg.id === undefined || msg.id === null) return null;
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'Switchboard preview', version: '1.0.0' },
        ...(onEndSession && isAutoSession?.(sessionId) ? { instructions: AUTO_SESSION_INSTRUCTIONS } : {}),
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: [...(onShowPrFiles ? TOOLS : TOOLS.filter(t => t.name === TOOL_NAME)), ...(onEndSession ? [END_TOOL] : [])] });
    case 'tools/call': {
      if (msg.params?.name === PR_FILES_TOOL_NAME && onShowPrFiles) {
        const step = prFilesTarget(msg.params?.arguments);
        if (step.error) return reply({ content: [{ type: 'text', text: step.error }], isError: true });
        // What the window did with it, not that it was sent: shown, waiting, or why not.
        return Promise.resolve(onShowPrFiles(sessionId, step)).catch(err => ({ error: err?.message || String(err) }))
          .then(result => reply(prFilesReply(step, result)));
      }
      if (msg.params?.name === END_TOOL_NAME && onEndSession) {
        const ok = onEndSession(sessionId, String(msg.params?.arguments?.reason || '').slice(0, 200));
        return reply(ok
          ? { content: [{ type: 'text', text: 'Switchboard stops and archives this session when your turn ends. Finish your reply; do not start new work.' }] }
          : { content: [{ type: 'text', text: 'Switchboard has no window to do it in; the session stays open.' }], isError: true });
      }
      if (msg.params?.name !== TOOL_NAME) return fail(-32602, `Unknown tool ${msg.params?.name}`);
      const target = previewTarget(msg.params?.arguments?.url);
      if (target.error) return reply({ content: [{ type: 'text', text: target.error }], isError: true });
      const opened = onOpen(sessionId, target.url);
      return reply({ content: [{ type: 'text', text: opened ? `Opened ${target.url} beside the session.` : 'Switchboard has no window to show it in.' }] });
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

function createPreviewMcpServer({ onOpen, onShowPrFiles = null, onEndSession = null, isAutoSession = null, log, scriptDir }) {
  const token = crypto.randomBytes(16).toString('hex');
  let server = null;
  let port = null;

  async function start() {
    if (server) return port;
    server = http.createServer((req, res) => {
      // From the BROWSER script: url=<page>, form-encoded.
      const open = req.url.match(/^\/open\/([0-9a-f]+)\/([A-Za-z0-9-]+)$/);
      if (open && open[1] === token && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; if (body.length > 1e5) req.destroy(); });
        req.on('end', () => {
          const target = previewTarget(new URLSearchParams(body).get('url'));
          const ok = !target.error && onOpen(open[2], target.url);
          res.writeHead(ok ? 204 : 400).end();
        });
        return;
      }
      const match = req.url.match(/^\/mcp\/([0-9a-f]+)\/([A-Za-z0-9-]+)$/);
      if (!match || match[1] !== token) { res.writeHead(404).end(); return; }
      // Streamable HTTP: no server-sent stream, plain JSON answers.
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
      let body = '';
      req.on('data', chunk => { body += chunk; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        let msg;
        try { msg = JSON.parse(body); } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
          return;
        }
        const list = Array.isArray(msg) ? msg : [msg];
        Promise.all(list.map(m => handleRpc(m, match[2], onOpen, onShowPrFiles, { onEndSession, isAutoSession }))).then((answers) => {
          const out = answers.filter(Boolean);
          if (!out.length) { res.writeHead(202).end(); return; }
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(Array.isArray(msg) ? out : out[0]));
        });
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(); });
    });
    log?.info?.(`[preview-mcp] listening on 127.0.0.1:${port}`);
    return port;
  }

  /** Arguments for the claude command line that give a session the tools. */
  async function launchArgs(sessionId) {
    await start();
    const config = { mcpServers: { [SERVER_NAME]: { type: 'http', url: `http://127.0.0.1:${port}/mcp/${token}/${sessionId}` } } };
    const allowed = [TOOL_ID, ...(onShowPrFiles ? [PR_FILES_TOOL_ID] : []), ...(onEndSession ? [END_TOOL_ID] : [])];
    return ['--mcp-config', JSON.stringify(config), '--allowedTools', allowed.join(' ')];
  }

  /** Environment for a session: its BROWSER sends prototype pages here. */
  async function launchEnv(sessionId) {
    await start();
    if (!scriptDir) return {};
    return {
      // Claude Code opens a new artifact in the system browser by itself, past
      // BROWSER; off, its link in the output opens it beside the session instead.
      CLAUDE_CODE_ARTIFACT_AUTO_OPEN: '0',
      BROWSER: browserScript(scriptDir),
      SWITCHBOARD_PREVIEW_OPEN: `http://127.0.0.1:${port}/open/${token}/${sessionId}`,
    };
  }

  function stop() {
    server?.close();
    server = null;
  }

  return { start, launchArgs, launchEnv, stop };
}

module.exports = { createPreviewMcpServer, handleRpc, previewTarget, prFilesTarget, prFilesReply, browserScript, TOOL_ID, PR_FILES_TOOL_ID, END_TOOL_ID, AUTO_SESSION_INSTRUCTIONS };
