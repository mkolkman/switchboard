const test = require('node:test');
const assert = require('node:assert/strict');
const { githubStackGroups, githubStackPlace, githubStackProgress, githubStackEntryState, githubPlanGroups } = require('../public/github-stacks');
const { shapeStack } = require('../github-tracker');

const REPO = 'MoveLab-Studio/Web';
const stack = shapeStack({
  number: 7, size: 3, baseRefName: 'main',
  entries: { nodes: [
    { position: 3, pullRequest: { number: 30, title: 'Top', state: 'OPEN', isDraft: true } },
    { position: 1, pullRequest: { number: 10, title: 'Bottom', state: 'MERGED' } },
    { position: 2, pullRequest: { number: 20, title: 'Middle', state: 'OPEN', latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', author: { __typename: 'Bot', login: 'movelabbot' } }] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } } },
  ] },
}, REPO);
const pr = (number, withStack = true) => ({ repo: REPO, number, stack: withStack ? stack : null });

test('a stack is read bottom up, with its base and each PR\'s checks', () => {
  assert.deepEqual(stack.entries.map(e => e.number), [10, 20, 30]);
  assert.equal(stack.base, 'main');
  assert.equal(stack.entries[1].checks, 'SUCCESS');
  assert.equal(stack.entries[1].review, null, 'a bot\'s approval is no review');
  assert.equal(shapeStack(null, REPO), null);
});

test('the PRs of one stack are drawn together, top first, where the first of them was', () => {
  const rows = githubStackGroups([pr(1, false), pr(20), pr(2, false), pr(30)]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].item.number, 1);
  assert.deepEqual(rows[1].items.map(i => i.number), [30, 20]);
  assert.equal(rows[2].item.number, 2);
});

test('a stack with one PR in the list stays a plain row', () => {
  const rows = githubStackGroups([pr(20), pr(1, false)]);
  assert.deepEqual(rows.map(r => r.item?.number), [20, 1]);
});

test('a PR knows what it sits on and what sits on it', () => {
  const place = githubStackPlace(stack, 20);
  assert.equal(place.below.number, 10);
  assert.equal(place.above.number, 30);
  assert.equal(githubStackPlace(stack, 10).below, null);
  assert.equal(githubStackPlace(stack, 99), null);
});

test('progress counts merged PRs and names the one that lands next', () => {
  const p = githubStackProgress(stack);
  assert.deepEqual([p.total, p.merged, p.open, p.closed, p.next.number], [3, 1, 2, 0, 20]);
  assert.deepEqual(stack.entries.map(githubStackEntryState), ['merged', 'open', 'draft']);
});

test('the PRs of one plan are drawn together where the first of them was, in their order', () => {
  const map = { key: 'o/r#1', title: 'Map' };
  const planOf = (i) => (i.n % 2 ? map : null);
  const rows = githubPlanGroups([{ n: 2 }, { n: 1 }, { n: 4 }, { n: 3 }, { n: 5 }], planOf);
  assert.deepEqual(rows.map(r => r.plan ? `plan:${r.items.map(i => i.n).join(',')}` : r.item.n), [2, 'plan:1,3,5', 4]);
  assert.deepEqual(githubPlanGroups([{ n: 1 }, { n: 2 }], planOf).map(r => r.item.n), [1, 2]);
  // One stack of several PRs is a plan's block too.
  assert.equal(githubPlanGroups([{ n: 1, prs: 3 }], planOf, i => i.prs || 1)[0].plan, map);
});
