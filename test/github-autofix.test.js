const test = require('node:test');
const assert = require('node:assert/strict');

const { autofixProblems, autofixEligible, planAutofix, recordAutofixAttempt } = require('../public/github-autofix');

function item({ number = 1, author = 'mike', draft = false, state = 'OPEN', checks = 'SUCCESS', failed = 0, mergeable = 'MERGEABLE', labels = [], head = 'h1' } = {}) {
  return {
    repo: 'o/r', number, author, mergeable, labels,
    pullRequests: [{ repo: 'o/r', number, state, isDraft: draft, checks, checksFailed: failed, headOid: head }],
  };
}

test('problems: failed CI once all checks are done, and conflicts (also the autorebase label), conflict first', () => {
  assert.deepEqual(autofixProblems(item()), []);
  assert.deepEqual(autofixProblems(item({ checks: 'FAILURE', failed: 1 })), ['ci']);
  // Still running, or held by the merge queue: not yet.
  assert.deepEqual(autofixProblems(item({ checks: 'PENDING', failed: 1 })), []);
  assert.deepEqual(autofixProblems(item({ checks: 'WAITING', failed: 1 })), []);
  assert.deepEqual(autofixProblems(item({ mergeable: 'CONFLICTING' })), ['conflict']);
  assert.deepEqual(autofixProblems(item({ labels: ['autorebase:non-rebaseable'] })), ['conflict']);
  assert.deepEqual(autofixProblems(item({ mergeable: 'CONFLICTING', checks: 'FAILURE', failed: 2 })), ['conflict', 'ci']);
});

test('only your own open PRs that are not drafts', () => {
  assert.equal(autofixEligible(item(), 'mike'), true);
  assert.equal(autofixEligible(item({ author: 'Mike' }), 'mike'), true);
  assert.equal(autofixEligible(item({ author: 'lars' }), 'mike'), false);
  assert.equal(autofixEligible(item({ draft: true }), 'mike'), false);
  assert.equal(autofixEligible(item({ state: 'MERGED' }), 'mike'), false);
  const plan = planAutofix({ items: [item({ author: 'lars', checks: 'FAILURE', failed: 1 }), item({ number: 2, draft: true, mergeable: 'CONFLICTING' })], me: 'mike' });
  assert.deepEqual(plan.start, []);
});

test('starts a session per broken PR, the conflict before CI', () => {
  const plan = planAutofix({ items: [item({ checks: 'FAILURE', failed: 1, mergeable: 'CONFLICTING' }), item({ number: 2 })], me: 'mike' });
  assert.deepEqual(plan.start, [{ key: 'o/r#1', kind: 'conflict', head: 'h1' }]);
});

test('one try per head commit, at most three per problem, and reset once the problem is gone', () => {
  const broken = item({ checks: 'FAILURE', failed: 1 });
  let attempts = recordAutofixAttempt({}, 'o/r#1', 'ci', 'h1');
  let plan = planAutofix({ items: [broken], attempts });
  assert.deepEqual(plan.start, []);
  assert.equal(plan.statuses['o/r#1'].state, 'tried');
  // The session pushed: a new commit, a new try.
  plan = planAutofix({ items: [item({ checks: 'FAILURE', failed: 1, head: 'h2' })], attempts });
  assert.deepEqual(plan.start, [{ key: 'o/r#1', kind: 'ci', head: 'h2' }]);
  attempts = recordAutofixAttempt(recordAutofixAttempt(attempts, 'o/r#1', 'ci', 'h2'), 'o/r#1', 'ci', 'h3');
  plan = planAutofix({ items: [item({ checks: 'FAILURE', failed: 1, head: 'h4' })], attempts });
  assert.deepEqual(plan.start, []);
  assert.equal(plan.statuses['o/r#1'].state, 'gaveup');
  // CI running again keeps the count; green clears it.
  assert.deepEqual(planAutofix({ items: [item({ checks: 'PENDING', head: 'h4' })], attempts }).attempts, attempts);
  assert.deepEqual(planAutofix({ items: [item({ head: 'h4' })], attempts }).attempts, {});
  // A conflict is gone only once GitHub says it merges, not while it computes.
  const conflicts = recordAutofixAttempt({}, 'o/r#1', 'conflict', 'h1');
  assert.deepEqual(planAutofix({ items: [item({ mergeable: 'UNKNOWN' })], attempts: conflicts }).attempts, conflicts);
  assert.deepEqual(planAutofix({ items: [item()], attempts: conflicts }).attempts, {});
  // A PR no longer in the list (merged, closed) is forgotten.
  assert.deepEqual(planAutofix({ items: [], attempts }).attempts, {});
});

test('one live session per PR, three at once, and skipped or switched off PRs start nothing', () => {
  const broken = (number) => item({ number, checks: 'FAILURE', failed: 1 });
  let plan = planAutofix({ items: [broken(1)], live: { 'o/r#1': { sessionId: 's1', kind: 'ci', state: 'working' } } });
  assert.deepEqual(plan.start, []);
  assert.deepEqual(plan.statuses['o/r#1'], { state: 'running', kind: 'ci', text: 'Auto-fixing CI', sessionId: 's1' });
  plan = planAutofix({ items: [broken(1)], live: { 'o/r#1': { sessionId: 's1', kind: 'ci', state: 'needs' } } });
  assert.equal(plan.statuses['o/r#1'].state, 'needs');
  // A finished session no longer holds its PR.
  plan = planAutofix({ items: [broken(1)], live: { 'o/r#1': { sessionId: 's1', kind: 'ci', state: 'idle' } } });
  assert.equal(plan.start.length, 1);

  const live = { 'o/r#7': { state: 'working', kind: 'ci' }, 'o/r#8': { state: 'working', kind: 'ci' } };
  plan = planAutofix({ items: [broken(1), broken(2)], live });
  assert.deepEqual(plan.start.map(s => s.key), ['o/r#1']);
  assert.equal(plan.statuses['o/r#2'].state, 'queued');

  plan = planAutofix({ items: [broken(1)], skipped: { 'o/r#1': 'no local clone of o/r' } });
  assert.deepEqual(plan.start, []);
  assert.equal(plan.statuses['o/r#1'].text, 'Auto-fix skipped: no local clone of o/r');
  assert.deepEqual(planAutofix({ items: [broken(1)], enabled: false }).start, []);
});

test('autofixWaitReason: leaves a PR alone while another session works on it', () => {
  const { autofixWaitReason } = require('../public/github-autofix');
  const now = Date.parse('2026-12-07T12:00:00Z');
  const old = '2026-12-07T10:00:00Z';
  assert.equal(autofixWaitReason({ createdAt: old, headCommittedAt: old }, { others: 1, now }), 'a session works on this PR');
  assert.equal(autofixWaitReason({ createdAt: old, headCommittedAt: old }, { others: 2, now }), '2 sessions work on this PR');
});

test('autofixWaitReason: waits after the PR is opened and after a push', () => {
  const { autofixWaitReason, AUTOFIX_SETTLE_OPENED_MS, AUTOFIX_SETTLE_PUSHED_MS } = require('../public/github-autofix');
  const now = Date.parse('2026-12-07T12:00:00Z');
  const ago = (ms) => new Date(now - ms).toISOString();
  const old = ago(2 * 3600 * 1000);
  assert.equal(autofixWaitReason({ createdAt: ago(AUTOFIX_SETTLE_OPENED_MS - 1000), headCommittedAt: old }, { now }), 'the PR was just opened');
  assert.equal(autofixWaitReason({ createdAt: old, headCommittedAt: ago(AUTOFIX_SETTLE_PUSHED_MS - 1000) }, { now }), 'new commits were just pushed');
  assert.equal(autofixWaitReason({ createdAt: ago(AUTOFIX_SETTLE_OPENED_MS + 1000), headCommittedAt: ago(AUTOFIX_SETTLE_PUSHED_MS + 1000) }, { now }), null);
  assert.equal(autofixWaitReason({}, { now }), null);
});
