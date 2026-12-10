'use strict';

// Reply suggestions for the chat view: after Claude ends a turn, Haiku reads
// that reply and proposes 0 to 3 short answers the user may want to send.
// None when the reply does not call for one. One small `claude -p` per reply,
// remembered by the reply's anchor.

const MAX_REPLY_CHARS = 6000;
const MAX_SUGGESTIONS = 3;
const MAX_SUGGESTION_CHARS = 80;

/** The prompt for Haiku: the user's last message and Claude's reply. */
function buildSuggestPrompt({ reply, prompt = '' }) {
  const clip = (s, n) => {
    const t = String(s || '').trim();
    return t.length > n ? `${t.slice(0, n / 2)}\n…\n${t.slice(-n / 2)}` : t;
  };
  return `You propose one-click quick replies in a chat between a developer and Claude, an AI coding assistant.

Step 1. Read Claude's reply below and decide: does it ask the developer something or wait for the developer's decision?
That is the case when it asks a question (yes/no, either/or, "shall I…?", "which one?"), lists options to choose from, or proposes something and waits for approval. A report that says work is committed but not pushed also waits for a decision: "push".
It is NOT the case for an explanation, an answer to the developer's question, or a status report that asks nothing.

Step 2. If it does, give up to ${MAX_SUGGESTIONS} replies that answer exactly that: for a yes/no question both "ja" and "nee" (or "yes"/"no"), for options each option in a few words, for a proposal approve and decline. If it does not, give an empty list.

Rules: each reply at most 6 words, ready to send, in the language of the conversation, terse like a busy developer. Never invent new topics, follow-up questions or filler like "thanks".

Examples:
Reply: "Gecommit als abc123, niet gepusht." -> ["push"]
Reply: "Zal ik ook de tests bijwerken?" -> ["ja", "nee"]
Reply: "Twee opties: A) een timer, B) een MCP-tool. Welke wil je?" -> ["A: timer", "B: MCP-tool"]
Reply: "De API zet stop_reason op end_turn als het model klaar is." -> []
Reply: "Klaar. Alle tests slagen." -> []
Reply: "Volgende vraag: heb je een huisdier?" -> ["ja", "nee"]

Respond with only a JSON array of strings, nothing else.

<developer_message>
${clip(prompt, 2000)}
</developer_message>

<claude_reply>
${clip(reply, MAX_REPLY_CHARS)}
</claude_reply>`;
}

/** Haiku's output → a clean list: strings only, short, no duplicates. */
function parseSuggestions(output) {
  const text = String(output || '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let list;
  try { list = JSON.parse(text.slice(start, end + 1)); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const s = item.replace(/\s+/g, ' ').trim();
    if (!s || s.length > MAX_SUGGESTION_CHARS || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

/**
 * `run(promptText)` resolves with Haiku's stdout. Results and requests in
 * flight are kept by key, so a reply is only ever asked about once.
 */
function createChatSuggester({ run, limit = 200 }) {
  const done = new Map();
  const pending = new Map();
  return {
    async suggest(key, input) {
      if (done.has(key)) return done.get(key);
      if (pending.has(key)) return pending.get(key);
      const p = (async () => {
        let list = [];
        try { list = parseSuggestions(await run(buildSuggestPrompt(input))); } catch { list = []; }
        done.set(key, list);
        if (done.size > limit) done.delete(done.keys().next().value);
        return list;
      })().finally(() => pending.delete(key));
      pending.set(key, p);
      return p;
    },
  };
}

module.exports = { buildSuggestPrompt, parseSuggestions, createChatSuggester, MAX_SUGGESTIONS };
