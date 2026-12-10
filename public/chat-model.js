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
   *   { role: 'claude', uuid, at, lastAt, anchor, parts: [{ kind: 'text', text } | { kind: 'tools', tools: [{ name, summary }] }] }
   * anchor is the uuid of the reply's last assistant entry: where a thread branches off.
   */
  function chatMessages(entries) {
    const out = [];
    let reply = null;
    for (const entry of entries || []) {
      if (!entry || entry.isSidechain) continue;
      const prompt = promptText(entry);
      if (prompt !== null) {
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
          reply.parts.push({ kind: 'text', text: block.text.trim() });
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

  const api = { chatMessages, promptText, toolSummary, toolsLabel, threadOwnEntries, threadsByAnchor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
