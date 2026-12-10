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
  return `You suggest quick replies for a chat between a developer and Claude, an AI coding assistant.
Below is the developer's last message and Claude's reply that ends its turn.

Propose at most ${MAX_SUGGESTIONS} short replies the developer would plausibly send next, each a ready-to-send message:
- Only when the reply clearly invites an answer: a question, a choice between options, a proposal awaiting approval, or an obvious next step the developer would ask for (for example "push" after committed work).
- Answer the actual question or offer the actual choices named in the reply. Never generic filler like "Thanks", "OK", "Tell me more" or "Continue".
- Each at most 8 words, in the language of the developer's message, in the developer's terse style.
- No follow-up questions of your own and no requests for more explanation: an answer, an explanation or a report that asks the developer nothing gets an empty list.
- When no reply is clearly called for, return an empty list. An empty list is often the right answer.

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
