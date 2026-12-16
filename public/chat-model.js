// --- Chat tab: a transcript as a conversation ---
// Turns Claude transcript entries into chat messages: the user's prompts, and
// per reply Claude's text with its tool calls folded into one line per run.
// Pure functions; chat-view.js draws them. Loaded in the renderer as globals
// and by the tests through require.

(function (root) {
  const SHORT = 70;

  function clip(text, n = SHORT) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  const baseName = (p) => String(p || '').split('/').filter(Boolean).pop() || '';

  /** One short line about what a tool call did, e.g. "app.js" for a Read. */
  function toolSummary(name, input) {
    const i = input || {};
    if (i.file_path || i.notebook_path) return baseName(i.file_path || i.notebook_path);
    if (name === 'Bash') return clip(i.description || i.command);
    if (i.pattern) return clip(i.pattern);
    if (i.url) return clip(i.url);
    if (i.query) return clip(i.query);
    if (i.description) return clip(i.description);
    if (i.prompt) return clip(i.prompt);
    return '';
  }

  function textOf(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.filter(b => b && b.type === 'text').map(b => b.text || '').join('\n');
  }

  function hasToolResult(content) {
    return Array.isArray(content) && content.some(b => b && b.type === 'tool_result');
  }

  function imageCount(content) {
    return Array.isArray(content) ? content.filter(b => b && b.type === 'image').length : 0;
  }

  /**
   * What the user typed, as shown in the chat, or null when the entry is not a
   * prompt (tool results, injected context, command output).
   */
  function promptText(entry) {
    if (!entry || entry.type !== 'user' || entry.isMeta || entry.isCompactSummary || entry.isSidechain) return null;
    const content = entry.message && entry.message.content;
    if (hasToolResult(content)) return null;
    let text = textOf(content).trim();
    const images = imageCount(content);
    const command = text.match(/<command-name>([^<]*)<\/command-name>/);
    if (command) {
      const args = (text.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1] || '';
      return (command[1].trim() + (args.trim() ? ' ' + args.trim() : '')).trim();
    }
    const bash = text.match(/^<bash-input>([\s\S]*?)<\/bash-input>/);
    if (bash) return '! ' + bash[1].trim();
    if (text.startsWith('<') || text.startsWith('Caveat:')) return null;
    if (/^\[Request interrupted by user/.test(text)) return null;
    if (!text && !images) return null;
    if (images) text = (text ? text + '\n' : '') + `[${images} image${images > 1 ? 's' : ''}]`;
    return text;
  }

  /**
   * The conversation as messages:
   *   { role: 'user', uuid, at, text }
   *   { role: 'claude', uuid, at, lastAt, anchor, parts: [{ kind: 'text', text } | { kind: 'tools', tools: [{ name, summary }] }
   *     | { kind: 'question', id, questions: [{ question, header, multiSelect, options: [{ label, description }] }], answer }] }
   * A question is Claude asking the user (AskUserQuestion); answer is what they picked, once they did.
   * anchor is the uuid of the reply's last assistant entry: where a thread branches off.
   */
  function chatMessages(entries) {
    const out = [];
    let reply = null;
    const questions = new Map(); // tool_use id → its question part
    for (const entry of entries || []) {
      if (!entry || entry.isSidechain) continue;
      if (entry.type === 'user' && hasToolResult(entry.message && entry.message.content)) {
        for (const b of entry.message.content) {
          const q = b && b.type === 'tool_result' && questions.get(b.tool_use_id);
          if (!q) continue;
          // Dismissed (the user typed a message instead): no answer to show.
          const text = typeof b.content === 'string' ? b.content : textOf(b.content);
          if (b.is_error || /^The user doesn't want to proceed/.test(text.trim())) q.skipped = true;
          else q.answer = answerText(b.content);
        }
        continue;
      }
      const prompt = promptText(entry);
      if (prompt !== null) {
        // The user wrote again: the reply before it is over, finished or not.
        if (reply) reply.closed = true;
        reply = null;
        out.push({ role: 'user', uuid: entry.uuid, at: entry.timestamp, text: prompt });
        continue;
      }
      if (entry.type !== 'assistant') continue;
      const content = entry.message && entry.message.content;
      if (!Array.isArray(content)) continue;
      if (!reply) {
        reply = { role: 'claude', uuid: entry.uuid, at: entry.timestamp, lastAt: entry.timestamp, anchor: entry.uuid, parts: [] };
        out.push(reply);
      }
      reply.lastAt = entry.timestamp || reply.lastAt;
      reply.anchor = entry.uuid || reply.anchor;
      for (const block of content) {
        if (!block) continue;
        if (block.type === 'text' && block.text && block.text.trim()) {
          // end_turn marks the message that ends a turn: a report, not a step.
          // A later turn (after a background task) ends with one of its own.
          reply.parts.push({ kind: 'text', text: block.text.trim(), final: entry.message.stop_reason === 'end_turn' });
        } else if (block.type === 'tool_use' && block.name === 'AskUserQuestion') {
          const q = { kind: 'question', id: block.id, answer: null, questions: ((block.input && block.input.questions) || []).map(x => ({
            question: String(x.question || ''), header: String(x.header || ''), multiSelect: !!x.multiSelect,
            options: (x.options || []).filter(o => o && o.label).map(o => ({ label: String(o.label), description: String(o.description || '') })),
          })) };
          if (block.id) questions.set(block.id, q);
          reply.parts.push(q);
        } else if (block.type === 'tool_use') {
          const last = reply.parts[reply.parts.length - 1];
          const tool = { name: block.name || 'tool', summary: toolSummary(block.name, block.input) };
          if (last && last.kind === 'tools') last.tools.push(tool);
          else reply.parts.push({ kind: 'tools', tools: [tool] });
        }
      }
    }
    // A reply with nothing to show yet (only thinking) is left out.
    return out.filter(m => m.role === 'user' || m.parts.length);
  }

  /** The user's pick from an AskUserQuestion result, without the wrapper text. */
  function answerText(content) {
    const text = (typeof content === 'string' ? content : textOf(content)).trim();
    const picks = [...text.matchAll(/"[^"]*"="([^"]*)"/g)].map(m => m[1]);
    if (picks.length) return picks.join(' · ');
    return clip(text.replace(/^User has answered your questions?:\s*/i, ''), 300);
  }

  /**
   * How a reply shows: questions to the user and every message that ended a
   * turn (stop_reason end_turn: the report, and each later update after a
   * background task) stay open; every run of steps in between becomes one
   * fold. Read from the transcript, not from timing. A reply cut off (the user
   * interrupted, so no end_turn) shows its last message once it is closed.
   * Returns [{ kind: 'part', part } | { kind: 'fold', parts, texts, tools }].
   */
  function replyLayout(parts, { closed = false } = {}) {
    const list = parts || [];
    let finalAt = -1;
    if (closed && !list.some(p => p.kind === 'text' && p.final)) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === 'text') { finalAt = i; break; }
    }
    const out = [];
    let fold = null;
    list.forEach((p, i) => {
      if (p.kind === 'question' || (p.kind === 'text' && p.final) || i === finalAt) { fold = null; out.push({ kind: 'part', part: p }); return; }
      if (!fold) { fold = { kind: 'fold', parts: [], texts: 0, tools: [] }; out.push(fold); }
      fold.parts.push(p);
      if (p.kind === 'text') fold.texts++;
      else fold.tools.push(...p.tools);
    });
    return out;
  }

  /** "2 messages · 12 tool calls: 4 Read, 3 Bash" for a fold. */
  function foldLabel(fold) {
    const bits = [];
    if (fold.texts) bits.push(fold.texts === 1 ? '1 message' : `${fold.texts} messages`);
    if (fold.tools.length) bits.push(toolsLabel(fold.tools));
    return bits.join(' · ');
  }

  /** "12 tool calls: 4 Read, 3 Bash, …" for a run of tool calls. */
  function toolsLabel(tools) {
    const counts = new Map();
    for (const t of tools) counts.set(t.name, (counts.get(t.name) || 0) + 1);
    const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${c} ${n}`);
    const head = tools.length === 1 ? '1 tool call' : `${tools.length} tool calls`;
    return `${head}: ${parts.slice(0, 4).join(', ')}${parts.length > 4 ? ', …' : ''}`;
  }

  /** A thread's own entries: what comes after the message it branched off. */
  function threadOwnEntries(entries, atUuid) {
    const list = entries || [];
    const i = list.findIndex(e => e && e.uuid === atUuid);
    return i < 0 ? list : list.slice(i + 1);
  }

  /** Threads per anchor uuid of a parent, oldest first. */
  function threadsByAnchor(sessions, parentId) {
    const map = new Map();
    for (const s of sessions || []) {
      if (s.threadParent !== parentId || !s.threadAt) continue;
      if (!map.has(s.threadAt)) map.set(s.threadAt, []);
      map.get(s.threadAt).push(s);
    }
    for (const list of map.values()) list.sort((a, b) => String(a.created).localeCompare(String(b.created)));
    return map;
  }

  /**
   * The keys that answer an AskUserQuestion in Claude Code's terminal menu,
   * one chunk per write. answers[i] is { picks: [option index], other: text }.
   * Measured against the menu: a digit picks an option (and moves on) in a
   * single-select question and toggles it in a multi-select one; the digit
   * after the last option is "Type something else", which takes typed text.
   * A multi-select question ends on Next / Submit below that, reached with ↓.
   * With more than one question a review screen follows: 1 submits.
   */
  function questionKeys(questions, answers) {
    const keys = [];
    (questions || []).forEach((q, i) => {
      const a = (answers && answers[i]) || {};
      const n = q.options.length;
      const other = String(a.other || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
      const picks = [...new Set(a.picks || [])].filter(k => k >= 0 && k < n).sort((x, y) => x - y);
      if (!q.multiSelect) {
        if (other) keys.push(String(n + 1), other, '\r');
        else keys.push(String((picks[0] ?? 0) + 1));
        return;
      }
      for (const k of picks) keys.push(String(k + 1));
      if (other) keys.push(String(n + 1), other);
      // The cursor stays on the first option, or sits on the typed one.
      keys.push('\x1b[B'.repeat(other ? 1 : n + 1), '\r');
    });
    if ((questions || []).length > 1) keys.push('1');
    return keys;
  }

  /** Whether every question has an answer to send. */
  function questionAnswered(questions, answers) {
    return (questions || []).every((q, i) => {
      const a = (answers && answers[i]) || {};
      return (a.picks && a.picks.length > 0) || !!String(a.other || '').trim();
    });
  }

  /**
   * The permission menu a terminal shows ("Do you want to proceed?" with numbered answers), from the
   * screen's lines, or null. These menus are not in the transcript, so the chat reads them off the
   * screen. { title, context, question, options: [{ n, label }], selected } where `context` is what
   * the menu is about (the command, the edit) and `selected` the option under the cursor.
   */
  function parsePermissionPrompt(lines) {
    const rows = (lines || []).map(l => String(l || '').replace(/\s+$/, ''));
    const option = (l) => /^\s*(?:[❯>›]\s*)?(\d+)\.\s+(\S.*)$/.exec(l);
    // The last question on screen that is followed by 1., 2., ...
    for (let q = rows.length - 1; q >= 0; q--) {
      const ask = /^\s*(Do you want to\b.*\?)\s*$/.exec(rows[q]);
      if (!ask) continue;
      const options = [];
      let selected = null;
      for (let i = q + 1; i < rows.length; i++) {
        if (!rows[i].trim()) { if (options.length) break; continue; }
        const m = option(rows[i]);
        if (!m || Number(m[1]) !== options.length + 1) break;
        if (/^\s*[❯>›]/.test(rows[i])) selected = options.length + 1;
        options.push({ n: Number(m[1]), label: m[2].trim() });
      }
      if (options.length < 2) return null;
      // Above the question: up to the line of dashes or box that opens the dialog.
      const context = [];
      for (let i = q - 1; i >= 0 && context.length < 25; i--) {
        if (/^[\s─━]{8,}$/.test(rows[i]) && context.some(l => l.trim())) break;
        if (/^[\s╌╍┄┅┈┉-]{8,}$/.test(rows[i])) continue; // the dotted frame round a command
        context.unshift(rows[i].replace(/^\s*[│|]\s?/, ''));
      }
      while (context.length && !context[0].trim()) context.shift();
      while (context.length && !context[context.length - 1].trim()) context.pop();
      const title = (context.find(l => l.trim()) || '').trim();
      return { title, context: context.slice(1).join('\n').replace(/^\n+/, ''), question: ask[1], options, selected };
    }
    return null;
  }

  const api = { parsePermissionPrompt, questionKeys, questionAnswered, chatMessages, promptText, toolSummary, toolsLabel, replyLayout, foldLabel, threadOwnEntries, threadsByAnchor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
