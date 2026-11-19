const test = require('node:test');
const assert = require('node:assert/strict');
const { OpenedPrs } = require('../session-opened-prs');

const use = (id, command) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const result = (id, content) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });

test('a PR the session opened with gh pr create is found from its output', () => {
  const found = new OpenedPrs();
  found.feed(use('a', 'gh pr create --title "Add an RP3 Grafana dashboard" --body-file x.md'));
  found.feed(result('a', 'https://github.com/MoveLab-Studio/MoveLab-Connect-Web/pull/2625\n'));
  assert.deepEqual(found.prs, ['MoveLab-Studio/MoveLab-Connect-Web#2625']);
});

test('gh stack submit opens several, each once, in order', () => {
  const found = new OpenedPrs();
  found.feed(use('s', 'gh stack submit'));
  found.feed(result('s', [{ type: 'text', text: 'Created https://github.com/o/r/pull/11\nCreated https://github.com/o/r/pull/12\nUpdated https://github.com/o/r/pull/11' }]));
  assert.deepEqual(found.prs, ['o/r#11', 'o/r#12']);
});

test('a PR link in any other command or text is not one the session opened', () => {
  const found = new OpenedPrs();
  found.feed(use('v', 'gh pr view 2520'));
  found.feed(result('v', 'https://github.com/o/r/pull/2520'));
  found.feed(JSON.stringify({ type: 'user', message: { content: 'look at https://github.com/o/r/pull/7' } }));
  assert.deepEqual(found.prs, []);
});

test('an example link in a template is no PR', () => {
  const found = new OpenedPrs();
  found.feed(use('h', 'gh pr create --help'));
  found.feed(result('h', 'e.g. https://github.com/owner/repo/pull/123'));
  assert.deepEqual(found.prs, []);
});
