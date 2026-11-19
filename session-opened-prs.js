// The pull requests a Claude session opened itself, read from its transcript:
// the PR links in the output of its `gh pr create` and `gh stack submit`
// commands. A session that opened a PR and went back to its trunk, or opened
// it in another repo, keeps that PR as its context (session-context.js), where
// the branch it is on now would not lead to it.

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const OPENS_PRS = /\bgh\s+(?:pr\s+create|stack\s+(?:submit|push))\b/;
const PR_LINK = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
// Example links in help texts and templates.
const PLACEHOLDER_OWNER = /^(owner|org|user|example|your[-_]?(org|user|name))\//i;

/** The text of a tool result, whatever shape its content has. */
function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(c => (typeof c === 'string' ? c : c?.text || '')).join('\n');
  return '';
}

/**
 * Feeds transcript lines one by one; `prs` holds the "owner/repo#n" keys
 * found so far, in the order they were opened, once each.
 */
class OpenedPrs {
  constructor() {
    this.commands = new Set(); // tool_use ids of commands that open PRs
    this.prs = [];
  }

  feed(line) {
    // Most lines are neither: skip them before parsing.
    const opens = OPENS_PRS.test(line);
    const result = this.commands.size > 0 && line.includes('tool_result') && line.includes('/pull/');
    if (!opens && !result) return;
    let entry;
    try { entry = JSON.parse(line); } catch { return; }
    for (const item of Array.isArray(entry?.message?.content) ? entry.message.content : []) {
      if (item?.type === 'tool_use' && OPENS_PRS.test(String(item.input?.command || ''))) this.commands.add(item.id);
      if (item?.type === 'tool_result' && this.commands.has(item.tool_use_id)) {
        for (const m of resultText(item.content).matchAll(PR_LINK)) {
          const key = `${m[1]}#${m[2]}`;
          if (!PLACEHOLDER_OWNER.test(key) && !this.prs.includes(key)) this.prs.push(key);
        }
      }
    }
  }
}

/** The PRs a transcript file shows its session opened. */
async function openedPrsInFile(file) {
  const found = new OpenedPrs();
  await feedFile(found, file);
  return found.prs;
}

async function feedFile(found, file) {
  const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) found.feed(line);
}

/**
 * The PRs a session and its subagents opened: its transcript, then each file
 * in "<transcript>/subagents" (an orchestrating session lets them open the PRs).
 * Each subagent counts on its own, since its tool ids are its own.
 */
async function sessionOpenedPrsIn(transcript) {
  const prs = [];
  const add = (list) => { for (const k of list) if (!prs.includes(k)) prs.push(k); };
  add(await openedPrsInFile(transcript));
  const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  let files = [];
  try { files = (await fs.promises.readdir(dir)).filter(f => f.endsWith('.jsonl')).map(f => path.join(dir, f)); } catch {}
  for (const file of files) add(await openedPrsInFile(file));
  return prs;
}

/** When any of a session's transcripts last changed: what a cache of its opened PRs is checked against. */
async function transcriptsChangedAt(transcript) {
  let at = 0;
  try { at = (await fs.promises.stat(transcript)).mtimeMs; } catch { return 0; }
  const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  // Each file's own time: a subagent writing on changes its file, not the folder.
  let files = [];
  try { files = (await fs.promises.readdir(dir)).filter(f => f.endsWith('.jsonl')); } catch {}
  for (const f of files) {
    try { at = Math.max(at, (await fs.promises.stat(path.join(dir, f))).mtimeMs); } catch {}
  }
  return at;
}

module.exports = { OpenedPrs, openedPrsInFile, sessionOpenedPrsIn, transcriptsChangedAt };
