const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePrompting, parseResult, parsePs, traceProcess, safeCommand, safeOpCommand, describeService, AccessWatch } = require('../access-watch');

// As tccd logged them for a real dialog (2026-10-29).
const PROMPTING = 'AUTHREQ_PROMPTING: msgID=15011.574, service=kTCCServiceSystemPolicyAppData, subject=Sub:{ai.doctly.switchboard}Resp:{TCCDProcess: identifier=com.apple.ls, pid=66771, auid=501, euid=501, responsible_path=/Applications/Switchboard.app/Contents/MacOS/Switchboard, binary_path=/bin/ls},';
const RESULT = 'AUTHREQ_RESULT: msgID=15011.574, authValue=0, authReason=2, authVersion=1, desired_auth=0, error=(null),';

test('parsePrompting and parseResult: the dialog, who asked, and the answer', () => {
  assert.deepEqual(parsePrompting(PROMPTING), { msgId: '15011.574', subject: 'ai.doctly.switchboard', service: 'SystemPolicyAppData', pid: 66771 });
  assert.equal(parsePrompting(RESULT), null);
  assert.deepEqual(parseResult(RESULT), { msgId: '15011.574', allowed: false });
  assert.deepEqual(parseResult(RESULT.replace('authValue=0', 'authValue=2')), { msgId: '15011.574', allowed: true });
});

const PS = `
    1     0 /sbin/launchd
  879     1 /Applications/Switchboard.app/Contents/MacOS/Switchboard /Applications/Switchboard.app/Contents/Resources/app.asar/pty-daemon.js --socket x
  900   879 /bin/zsh -l -i -c claude --resume 553fb866-8f1e-495c-82ba-0a7ae210ec0d --mcp-config {}
  901   900 claude --resume 553fb866-8f1e-495c-82ba-0a7ae210ec0d --mcp-config {}
  950   901 /bin/zsh -c source snapshot && eval 'ls ~/Library/Group\\ Containers/2BUA8C4S2C.com.1password'
66771   950 ls -G /Users/me/Library/Group Containers/2BUA8C4S2C.com.1password
  700     1 /Applications/iTerm.app/Contents/MacOS/iTerm2
  710   700 -zsh
  711   710 op read op://Private/Bugsnag/token
`;

test('traceProcess: up the tree to the session whose claude it runs under', () => {
  const table = parsePs(PS);
  assert.deepEqual(traceProcess(table, 66771), { sessionId: '553fb866-8f1e-495c-82ba-0a7ae210ec0d', underApp: true, command: 'ls -G /Users/me/Library/Group Containers/2BUA8C4S2C.com.1password' });
  // An op in a terminal of its own is nobody's in Switchboard.
  assert.deepEqual(traceProcess(table, 711), { sessionId: null, underApp: false, command: 'op read op://Private/Bugsnag/token' });
  assert.equal(traceProcess(table, 711, { appPids: [700] }).underApp, true);
  assert.deepEqual(traceProcess(table, 4242), { sessionId: null, underApp: false, command: '' });
});

test('safeCommand: never the environment ps can run on into, escapes as spaces, cut short', () => {
  assert.equal(safeCommand('/x/op read\\012op://Private/Test/token OP_PLUGIN_ALIASES_SOURCED=1 GITHUB_TOKEN=ghp_secret'), '/x/op read op://Private/Test/token');
  assert.equal(safeCommand('file ~/Library/Containers/com.apple.mail'), 'file ~/Library/Containers/com.apple.mail');
  assert.equal(safeCommand('x'.repeat(400)).length, 300);
});

test('safeOpCommand and describeService: no values, and which app\'s data', () => {
  assert.equal(safeOpCommand('/x/op read\\012op://Private/Test/token password=geheim OP_SESSION=abc'), 'op read op://Private/Test/token');
  assert.equal(safeOpCommand('/opt/homebrew/bin/op read op://Private/Bugsnag/token'), 'op read op://Private/Bugsnag/token');
  assert.equal(safeOpCommand('op item create --category=login title=x password=hunter2 --vault Private'), 'op item create --vault Private');
  assert.equal(describeService('SystemPolicyAppData', 'ls -G /Users/me/Library/Group Containers/2BUA8C4S2C.com.1password'), 'data of another app (2BUA8C4S2C.com.1password)');
  assert.equal(describeService('SystemPolicyDownloadsFolder', 'cat ~/Downloads/x'), 'your Downloads folder');
  assert.equal(describeService('SomethingNew', ''), 'something new');
});

test('AccessWatch: a dialog of this app becomes a request, its answer closes it; other apps are ignored', async () => {
  const sent = [];
  const watch = new AccessWatch({ bundleId: 'ai.doctly.switchboard', send: (channel, payload) => sent.push([channel, payload]), log: {} });
  await watch.onLogMessage(PROMPTING.replace('ai.doctly.switchboard', 'com.googlecode.iterm2'));
  assert.equal(sent.length, 0);
  await watch.onLogMessage(PROMPTING);
  assert.equal(sent[0][0], 'access-request');
  assert.equal(sent[0][1].id, 'tcc:15011.574');
  assert.equal(sent[0][1].kind, 'tcc');
  assert.equal(watch.snapshot().pending.length, 1);
  await watch.onLogMessage(RESULT);
  assert.deepEqual([sent[1][0], sent[1][1].id, sent[1][1].answer], ['access-answer', 'tcc:15011.574', 'denied']);
  const snap = watch.snapshot();
  assert.equal(snap.pending.length, 0);
  assert.equal(snap.history[0].answer, 'denied');
});

test('panelBounds: centred just under the dialog, above it when there is no room, else at the top', () => {
  const { panelBounds, PANEL_WIDTH } = require('../access-panel');
  const work = { x: 0, y: 25, width: 1512, height: 957 };
  // The dialog of 2026-10-29: 298 wide at 607,171.
  assert.deepEqual(panelBounds({ x: 607, y: 171, width: 298, height: 286 }, 74, work), { x: 756 - PANEL_WIDTH / 2, y: 171 + 286 + 10, width: PANEL_WIDTH, height: 74 });
  assert.equal(panelBounds({ x: 607, y: 650, width: 298, height: 286 }, 74, work).y, 650 - 10 - 74);
  assert.deepEqual(panelBounds(null, 74, work), { x: (1512 - PANEL_WIDTH) / 2, y: 65, width: PANEL_WIDTH, height: 74 });
  // Never off the screen's side.
  assert.equal(panelBounds({ x: 0, y: 300, width: 100, height: 100 }, 74, work).x, 0);
});

test('runningToolReason: the tool call still running, with what Claude wrote before it', () => {
  const { runningToolReason } = require('../access-watch');
  const user = (content) => ({ type: 'user', message: { content } });
  const assistant = (...content) => ({ type: 'assistant', message: { content } });
  const bash = (id, command, description) => ({ type: 'tool_use', id, name: 'Bash', input: { command, description } });
  const result = (id) => user([{ type: 'tool_result', tool_use_id: id, content: 'ok' }]);
  // Finished calls never count; the running one does, with the text before it.
  assert.deepEqual(runningToolReason([
    user('Look at the Bugsnag errors'),
    assistant(bash('t1', 'ls', 'List files')), result('t1'),
    assistant({ type: 'text', text: 'I need the Bugsnag token to read the errors. Then I list them.' }, bash('t2', 'op read op://Private/Bugsnag/token', 'Read the Bugsnag token')),
  ]), { tool: 'Bash', why: 'I need the Bugsnag token to read the errors. Then I list them.', detail: 'Read the Bugsnag token' });
  // Without text: its own description; a new prompt drops the old text.
  assert.deepEqual(runningToolReason([
    assistant({ type: 'text', text: 'Old reasoning.' }), user('Next question'),
    assistant(bash('t3', 'file x', 'Check the file type')),
  ]), { tool: 'Bash', why: 'Check the file type', detail: '' });
  // Without a description either: the tool and its target.
  assert.equal(runningToolReason([assistant({ type: 'tool_use', id: 't4', name: 'Read', input: { file_path: '/Users/me/Downloads/a.pdf' } })]).why, 'Read /Users/me/Downloads/a.pdf');
  // A ! command typed in the session.
  assert.deepEqual(runningToolReason([user('<bash-input>op vault list</bash-input>')]), { tool: 'bash', why: 'You ran this command yourself.', detail: '' });
  assert.equal(runningToolReason([user('<bash-input>ls</bash-input>'), user('<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>')]), null);
  assert.equal(runningToolReason([]), null);
  // A call cut off long ago is not what runs now.
  const old = { ...assistant(bash('t5', 'sleep 9', 'Wait')), timestamp: '2026-10-29T10:00:00Z' };
  assert.equal(runningToolReason([old], Date.parse('2026-10-29T11:00:00Z')), null);
  assert.equal(runningToolReason([old], Date.parse('2026-10-29T10:05:00Z')).why, 'Wait');
});

test('AccessWatch: a request shows at once, its reason follows once the transcript has it', async () => {
  const sent = [];
  let reads = 0;
  const watch = new AccessWatch({
    bundleId: 'ai.doctly.switchboard', log: {}, send: (channel, payload) => sent.push([channel, payload]),
    // The tool call is not in the transcript on the first read.
    explain: async () => (++reads > 1 ? { tool: 'Bash', why: 'Because.', detail: '' } : null),
  });
  const adding = watch.add({ id: 'op:1', kind: 'op', what: '1Password', sessionId: 's1', command: 'op vault list', pid: 1 });
  assert.equal(sent[0][0], 'access-request');
  await adding;
  assert.equal(reads, 2);
  assert.deepEqual(sent[1], ['access-reason', { id: 'op:1', reason: { tool: 'Bash', why: 'Because.', detail: '' } }]);
});

test('AccessWatch: an answer that comes while the dialog is traced still closes it, and a lost one times out', async () => {
  const sent = [];
  const watch = new AccessWatch({ bundleId: 'ai.doctly.switchboard', log: {}, send: (channel, payload) => sent.push([channel, payload]) });
  // The answer arrives while the process tree is still being read.
  const tracing = watch.onLogMessage(PROMPTING);
  await watch.onLogMessage(RESULT);
  await tracing;
  assert.deepEqual(sent.map(([c, p]) => [c, p.id, p.answer]), [['access-request', 'tcc:15011.574', 'denied']]);
  assert.equal(watch.snapshot().pending.length, 0);
  // One whose answer never shows is let go after ten minutes.
  await watch.add({ id: 'tcc:lost', kind: 'tcc', what: 'x', sessionId: null, command: '', pid: 1 });
  watch.dropStale(Date.now() + 11 * 60 * 1000);
  assert.equal(watch.snapshot().pending.length, 0);
  assert.equal(sent.at(-1)[1].answer, 'unknown');
});

test('AccessWatch: no running tool call after every look means a ! command typed in the session', async () => {
  const sent = [];
  const watch = new AccessWatch({ bundleId: 'x', log: {}, send: (channel, payload) => sent.push([channel, payload]), explain: async () => null });
  await watch.add({ id: 'tcc:9', kind: 'tcc', what: 'x', sessionId: 's1', command: 'ls', pid: 1 });
  assert.equal(sent[1][0], 'access-reason');
  assert.match(sent[1][1].reason.why, /probably a ! command/);
});

test('AccessWatch pollOps: an op under a session waits for 1Password; an ssh only while its dialog is up', async () => {
  const sent = [];
  const logged = [];
  let running = { op: [711, 801], ssh: [900] };
  let dialog = null;
  const table = parsePs(`
  879     1 /Applications/Switchboard.app/Contents/MacOS/Switchboard /x/pty-daemon.js
  901   879 claude --resume 553fb866-8f1e-495c-82ba-0a7ae210ec0d
  711   901 /opt/homebrew/bin/op read op://Private/Bugsnag/token
  801     1 op daemon
  900   901 ssh -o SendEnv=GIT_PROTOCOL git@github.com git-upload-pack 'MoveLab-Studio/x.git'
`);
  const watch = new AccessWatch({
    bundleId: 'x', log: { info: (m) => logged.push(m) }, send: (channel, payload) => sent.push([channel, payload]),
    system: {
      pgrep: async (name) => running[name] || [],
      psTable: async () => table,
      findDialog: async () => dialog,
      listWindows: async () => [{ owner: '1Password', layer: 0, width: 1226, height: 800 }],
    },
  });
  await watch.pollOps(); // first sight: nothing yet
  assert.equal(sent.length, 0);
  await watch.pollOps(); // a poll later: the op waits; the op daemon never; the ssh not without a dialog
  assert.deepEqual(sent.map(([c, p]) => [c, p.id, p.kind]), [['access-request', 'op:711', 'op']]);
  await new Promise(r => setImmediate(r));
  assert.ok(logged.some(m => /ssh 900 under 553fb866.*1Password windows/.test(m)));
  dialog = { owner: '1Password', layer: 3, x: 0, y: 0, width: 480, height: 460 };
  await watch.pollOps(); // the dialog is up: the ssh waits
  assert.equal(sent.at(-1)[1].id, 'ssh:900');
  assert.equal(sent.at(-1)[1].sessionId, '553fb866-8f1e-495c-82ba-0a7ae210ec0d');
  await watch.pollOps(); // still up: still waiting
  assert.equal(sent.at(-1)[0], 'access-request');
  dialog = null;
  await watch.pollOps(); // approved, ssh goes on with git's work: done all the same
  assert.deepEqual([sent.at(-1)[0], sent.at(-1)[1].id, sent.at(-1)[1].answer], ['access-answer', 'ssh:900', 'done']);
  // An ssh that ends while 1Password's dialog still waits: the request stays until the dialog goes.
  running = { op: [711, 801], ssh: [950] };
  table.set(950, { ppid: 901, command: 'ssh git@github.com git-upload-pack x' });
  dialog = { owner: '1Password', layer: 101, x: 0, y: 0, width: 400, height: 370 };
  await watch.pollOps();
  await watch.pollOps();
  assert.equal(sent.at(-1)[1].id, 'ssh:950');
  running = { op: [711, 801], ssh: [] };
  await watch.pollOps();
  await watch.pollOps();
  assert.equal(sent.at(-1)[0], 'access-request');
  dialog = null;
  await watch.pollOps();
  assert.deepEqual([sent.at(-1)[0], sent.at(-1)[1].id, sent.at(-1)[1].answer], ['access-answer', 'ssh:950', 'done']);
  running = { op: [801], ssh: [] };
  await watch.pollOps(); // the op exits: done
  assert.deepEqual([sent.at(-1)[0], sent.at(-1)[1].id], ['access-answer', 'op:711']);
  assert.equal(watch.snapshot().pending.length, 0);
});

test('AccessWatch pollOps: an op run is done once it starts its command, though it keeps running', async () => {
  const sent = [];
  const table = parsePs(`
  879     1 /Applications/Switchboard.app/Contents/MacOS/Switchboard /x/pty-daemon.js
  901   879 claude --resume 553fb866-8f1e-495c-82ba-0a7ae210ec0d
  720   901 op run --account x -- tofu plan
`);
  const watch = new AccessWatch({
    bundleId: 'x', log: {}, send: (channel, payload) => sent.push([channel, payload]),
    system: { pgrep: async (name) => (name === 'op' ? [720] : []), psTable: async () => table, findDialog: async () => null, listWindows: async () => [] },
  });
  await watch.pollOps();
  await watch.pollOps(); // waits for 1Password
  assert.deepEqual(sent.map(([c, p]) => [c, p.id]), [['access-request', 'op:720']]);
  table.set(730, { ppid: 720, command: 'tofu plan' });
  await watch.pollOps(); // approved: tofu runs under it
  assert.deepEqual([sent.at(-1)[0], sent.at(-1)[1].id, sent.at(-1)[1].answer], ['access-answer', 'op:720', 'done']);
  await watch.pollOps();
  assert.equal(sent.length, 2);
});

test('knownCommandReason: names the SSH check Claude Code runs before updating plugin marketplaces', () => {
  const { knownCommandReason } = require('../access-watch');
  const probe = 'ssh -T -o BatchMode=yes -o ConnectTimeout=2 -o StrictHostKeyChecking=yes git@github.com';
  assert.match(knownCommandReason(probe).why, /plugin marketplaces/);
  assert.equal(knownCommandReason("ssh -o SendEnv=GIT_PROTOCOL git@github.com git-upload-pack 'MoveLab-Studio/x.git'"), null, 'a git fetch is not it');
  assert.equal(knownCommandReason('ssh -T git@github.com'), null, 'typed by hand');
  assert.equal(knownCommandReason(''), null);
});

test('AccessWatch: the marketplace SSH check gets its reason without reading the transcript', async () => {
  const sent = [];
  let asked = 0;
  const watch = new AccessWatch({ bundleId: 'x', log: {}, send: (channel, payload) => sent.push([channel, payload]), explain: async () => { asked++; return null; } });
  await watch.add({ id: 'ssh:5', kind: 'ssh', what: 'x', sessionId: 's1', command: 'ssh -T -o BatchMode=yes -o ConnectTimeout=2 -o StrictHostKeyChecking=yes git@github.com', pid: 5 });
  assert.equal(asked, 0);
  assert.equal(sent[1][0], 'access-reason');
  assert.match(sent[1][1].reason.why, /Claude Code checks whether SSH to GitHub works/);
});
