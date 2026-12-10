const test = require('node:test');
const assert = require('node:assert/strict');

const { chatMessages, promptText, toolsLabel, threadOwnEntries, threadsByAnchor } = require('../public/chat-model');

const user = (uuid, content, extra = {}) => ({ type: 'user', uuid, timestamp: uuid, message: { role: 'user', content }, ...extra });
const asst = (uuid, content) => ({ type: 'assistant', uuid, timestamp: uuid, message: { role: 'assistant', content } });

test('chatMessages: prompts, replies with folded tool calls, and the thread anchor', () => {
  const msgs = chatMessages([
    user('1', 'Fix the bug'),
    asst('2', [{ type: 'thinking', thinking: 'hm' }]),
    asst('3', [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Read', input: { file_path: '/a/app.js' } }]),
    user('4', [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }]),
    asst('5', [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }]),
    user('6', [{ type: 'tool_result', tool_use_id: 'y', content: 'ok' }]),
    asst('7', [{ type: 'text', text: 'Fixed.' }]),
    user('8', 'Thanks'),
  ]);
  assert.deepEqual(msgs.map(m => m.role), ['user', 'claude', 'user']);
  const reply = msgs[1];
  assert.equal(reply.anchor, '7');
  assert.deepEqual(reply.parts.map(p => p.kind), ['text', 'tools', 'text']);
  assert.deepEqual(reply.parts[1].tools, [{ name: 'Read', summary: 'app.js' }, { name: 'Bash', summary: 'Run tests' }]);
});

test('promptText shows commands and hides injected context', () => {
  assert.equal(promptText(user('a', '<command-name>/review</command-name><command-args>12</command-args>')), '/review 12');
  assert.equal(promptText(user('a', '<bash-input>ls</bash-input>')), '! ls');
  assert.equal(promptText(user('a', '<local-command-stdout>x</local-command-stdout>')), null);
  assert.equal(promptText(user('a', 'meta', { isMeta: true })), null);
  assert.equal(promptText(user('a', [{ type: 'text', text: 'see' }, { type: 'image' }])), 'see\n[1 image]');
});

test('toolsLabel counts per tool, most used first', () => {
  assert.equal(toolsLabel([{ name: 'Bash' }, { name: 'Read' }, { name: 'Read' }]), '3 tool calls: 2 Read, 1 Bash');
  assert.equal(toolsLabel([{ name: 'Edit' }]), '1 tool call: 1 Edit');
});

test('threads: own entries after the anchor, grouped per anchor', () => {
  assert.deepEqual(threadOwnEntries([{ uuid: 'a' }, { uuid: 'b' }, { uuid: 'c' }], 'b'), [{ uuid: 'c' }]);
  const map = threadsByAnchor([
    { sessionId: 't2', threadParent: 'p', threadAt: 'x', created: '2' },
    { sessionId: 't1', threadParent: 'p', threadAt: 'x', created: '1' },
    { sessionId: 'o', threadParent: 'q', threadAt: 'x', created: '1' },
  ], 'p');
  assert.deepEqual(map.get('x').map(s => s.sessionId), ['t1', 't2']);
});
