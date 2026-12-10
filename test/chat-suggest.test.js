'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseSuggestions, buildSuggestPrompt, createChatSuggester } = require('../chat-suggest');

test('parseSuggestions keeps up to three short, distinct strings', () => {
  assert.deepStrictEqual(parseSuggestions('["push", "Push", "ja", 3, "", "nee", "later"]'), ['push', 'ja', 'nee']);
});

test('parseSuggestions finds the array in surrounding text and drops long ones', () => {
  assert.deepStrictEqual(parseSuggestions(`Here: ["ok go", "${'x'.repeat(100)}"] done`), ['ok go']);
});

test('parseSuggestions gives none for an empty list or bad output', () => {
  assert.deepStrictEqual(parseSuggestions('[]'), []);
  assert.deepStrictEqual(parseSuggestions('no idea'), []);
  assert.deepStrictEqual(parseSuggestions('[not json'), []);
});

test('buildSuggestPrompt holds both messages', () => {
  const p = buildSuggestPrompt({ reply: 'Shall I push?', prompt: 'fix it' });
  assert.match(p, /Shall I push\?/);
  assert.match(p, /fix it/);
});

test('the suggester asks once per key, also while a request is out', async () => {
  let calls = 0;
  const s = createChatSuggester({ run: async () => { calls++; return '["ja"]'; } });
  const [a, b] = await Promise.all([s.suggest('k', { reply: 'r' }), s.suggest('k', { reply: 'r' })]);
  assert.deepStrictEqual(a, ['ja']);
  assert.deepStrictEqual(b, ['ja']);
  assert.deepStrictEqual(await s.suggest('k', { reply: 'r' }), ['ja']);
  assert.strictEqual(calls, 1);
});

test('a failed call gives no suggestions', async () => {
  const s = createChatSuggester({ run: async () => { throw new Error('boom'); } });
  assert.deepStrictEqual(await s.suggest('k', { reply: 'r' }), []);
});
