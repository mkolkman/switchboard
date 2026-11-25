const test = require('node:test');
const assert = require('node:assert/strict');
const { planBackground, ticketBackground, withBackground } = require('../public/session-background');

test('a plan\'s session is told its wayfinder map and how to read it', () => {
  const text = planBackground('MoveLab-Studio/MoveLab-Connect-Web#2400', 'RP3 PHP Laravel upgrade');
  assert.match(text, /plan "RP3 PHP Laravel upgrade"/);
  assert.match(text, /gh issue view 2400 -R MoveLab-Studio\/MoveLab-Connect-Web/);
  assert.equal(planBackground('https://github.com/orgs/o/projects/3', 'Board'), null, 'a project board is no issue to read');
  assert.equal(planBackground(null, 'None'), null);
});

test('a ticket\'s session knows the ticket, how to read it, and waits', () => {
  const sd = ticketBackground({ app: 'Support Desk', number: 1654, subject: 'Rower stops', url: 'https://desk/t/1654' }, '/skill', '\n\nAttachments: a.png');
  assert.match(sd, /Support Desk ticket #1654 \("Rower stops"\): https:\/\/desk\/t\/1654/);
  assert.match(sd, /support-desk MCP/);
  assert.match(sd, /Wait for the user's message/);
  assert.ok(sd.endsWith('Attachments: a.png'));
  assert.match(ticketBackground({ number: 5, url: 'u' }, '/skill'), /Help Scout ticket #5.*\n.*Help Scout tools/);
});

test('Claude gets it after its system prompt, Codex as its first message', () => {
  assert.equal(withBackground({ runtime: 'claude' }, 'B').appendSystemPrompt, 'B');
  assert.equal(withBackground({ runtime: 'claude', appendSystemPrompt: 'A' }, 'B').appendSystemPrompt, 'A\n\nB');
  const codex = withBackground({ runtime: 'codex' }, 'B');
  assert.equal(codex.initialPrompt, 'B');
  assert.equal(codex.appendSystemPrompt, undefined);
  assert.equal(withBackground({ runtime: 'codex', initialPrompt: 'Do X' }, 'B').initialPrompt, 'Do X');
  assert.deepEqual(withBackground({ runtime: 'claude' }, null), { runtime: 'claude' });
});
