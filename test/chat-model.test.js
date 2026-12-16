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

const { replyLayout, foldLabel } = require('../public/chat-model');

test('a finished reply shows its last message and folds the steps before it', () => {
  const parts = [
    { kind: 'text', text: 'Let me look.' },
    { kind: 'tools', tools: [{ name: 'Read', summary: 'a.js' }, { name: 'Bash', summary: 'ls' }] },
    { kind: 'text', text: 'Found it, fixing.' },
    { kind: 'tools', tools: [{ name: 'Edit', summary: 'a.js' }] },
    { kind: 'text', text: 'Done: fixed a.js.', final: true },
  ];
  const layout = replyLayout(parts);
  assert.deepEqual(layout.map(b => b.kind), ['fold', 'part']);
  assert.equal(layout[1].part.text, 'Done: fixed a.js.');
  assert.equal(foldLabel(layout[0]), '2 messages · 3 tool calls: 1 Read, 1 Bash, 1 Edit');
});

test('questions stay open between folds; a reply still working has no final message', () => {
  const q = { kind: 'question', questions: [{ question: 'Which?', options: ['A', 'B'] }], answer: null };
  const layout = replyLayout([{ kind: 'text', text: 'Thinking.' }, q, { kind: 'tools', tools: [{ name: 'Read', summary: '' }] }]);
  assert.deepEqual(layout.map(b => b.kind), ['fold', 'part', 'fold']);
  assert.equal(layout[1].part, q);
});

test('an AskUserQuestion becomes a question with the answer the user picked', () => {
  const entries = [
    { type: 'user', uuid: 'u1', message: { content: 'go' } },
    { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] } }] } },
    { type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'User has answered your questions: "Which colour?"="Blue". You can now continue.' }] } },
    { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'text', text: 'Blue it is.' }] } },
  ];
  const [, reply] = chatMessages(entries);
  assert.equal(reply.parts[0].kind, 'question');
  assert.deepEqual(reply.parts[0].questions[0].options.map(o => o.label), ['Red', 'Blue']);
  assert.equal(reply.parts[0].answer, 'Blue');
  assert.equal(reply.parts[1].text, 'Blue it is.');
});

test('a dismissed question has no answer', () => {
  const entries = [
    { type: 'user', uuid: 'u1', message: { content: 'go' } },
    { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [] }] } }] } },
    { type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: "The user doesn't want to proceed with this tool use." }] } },
  ];
  const q = chatMessages(entries)[1].parts[0];
  assert.equal(q.answer, null);
  assert.equal(q.skipped, true);
});

test('the report stays open when a background task brings a later update', () => {
  const parts = [
    { kind: 'tools', tools: [{ name: 'Bash', summary: 'build' }] },
    { kind: 'text', text: 'Report: done, build is running.', final: true },
    { kind: 'text', text: 'Build finished, checking.' },
    { kind: 'tools', tools: [{ name: 'Read', summary: 'log' }] },
    { kind: 'text', text: 'Update: installed.', final: true },
  ];
  const layout = replyLayout(parts);
  assert.deepEqual(layout.map(b => b.kind === 'part' ? b.part.text : 'fold'),
    ['fold', 'Report: done, build is running.', 'fold', 'Update: installed.']);
});

test('end_turn marks the final text; an interrupted reply shows its last text once closed', () => {
  const entries = [
    { type: 'user', uuid: 'u1', message: { content: 'go' } },
    { type: 'assistant', uuid: 'a1', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Looking.' }] } },
    { type: 'assistant', uuid: 'a2', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } },
    { type: 'user', uuid: 'u2', message: { content: 'more' } },
    { type: 'assistant', uuid: 'a3', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Starting.' }] } },
    { type: 'user', uuid: 'u3', message: { content: 'stop' } },
  ];
  const m = chatMessages(entries);
  assert.deepEqual(m[1].parts.map(p => p.final), [false, true]);
  assert.equal(replyLayout(m[3].parts).some(b => b.kind === 'part'), false, 'still open: a step');
  assert.equal(m[3].closed, true);
  assert.equal(replyLayout(m[3].parts, { closed: true })[0].part.text, 'Starting.');
});

const { questionKeys, questionAnswered, parsePermissionPrompt } = require('../public/chat-model');
const opts = (...l) => l.map(label => ({ label, description: '' }));

test('one single-select question is answered with its digit', () => {
  assert.deepEqual(questionKeys([{ options: opts('A', 'B', 'C') }], [{ picks: [1] }]), ['2']);
});

test('typed text goes through Type something else', () => {
  assert.deepEqual(questionKeys([{ options: opts('A', 'B') }], [{ other: 'Paars\n' }]), ['3', 'Paars', '\r']);
});

test('a multi-select question toggles its picks and moves down to Next', () => {
  assert.deepEqual(questionKeys([{ multiSelect: true, options: opts('A', 'B', 'C') }], [{ picks: [2, 0] }]),
    ['1', '3', '\x1b[B'.repeat(4), '\r']);
  assert.deepEqual(questionKeys([{ multiSelect: true, options: opts('A', 'B', 'C') }], [{ picks: [0], other: 'Mango' }]),
    ['1', '4', 'Mango', '\x1b[B', '\r']);
});

test('several questions end on the review screen with Submit', () => {
  const qs = [{ options: opts('A', 'B') }, { multiSelect: true, options: opts('X', 'Y') }];
  assert.deepEqual(questionKeys(qs, [{ picks: [0] }, { picks: [1] }]), ['1', '2', '\x1b[B'.repeat(3), '\r', '1']);
  assert.equal(questionAnswered(qs, [{ picks: [0] }, {}]), false);
  assert.equal(questionAnswered(qs, [{ picks: [0] }, { other: 'z' }]), true);
});

test('a permission menu on the terminal screen is read as a question with its answers', () => {
  const screen = [
    'some earlier output',
    '────────────────────────────────────────',
    'Bash command · unsandboxed',
    'Run shell command',
    '',
    '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    '│ until docker exec db ping; do sleep 3; done',
    '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    '',
    'Do you want to proceed?',
    '❯ 1. Yes',
    '  2. Yes, and don’t ask again for: docker exec *',
    '  3. No',
    '',
    'tab to amend · esc to cancel',
  ];
  const p = parsePermissionPrompt(screen);
  assert.equal(p.title, 'Bash command · unsandboxed');
  assert.equal(p.question, 'Do you want to proceed?');
  assert.deepEqual(p.options, [{ n: 1, label: 'Yes' }, { n: 2, label: 'Yes, and don’t ask again for: docker exec *' }, { n: 3, label: 'No' }]);
  assert.equal(p.selected, 1);
  assert.match(p.context, /docker exec db ping/);
});

test('no permission menu: plain output, a question without answers, or a lone option', () => {
  assert.equal(parsePermissionPrompt(['hello', '1. a list item', '2. another']), null);
  assert.equal(parsePermissionPrompt(['Do you want to proceed?', '', 'tab to amend']), null);
  assert.equal(parsePermissionPrompt(['Do you want to proceed?', '❯ 1. Yes']), null);
  assert.equal(parsePermissionPrompt([]), null);
});
