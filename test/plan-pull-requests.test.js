const test = require('node:test');
const assert = require('node:assert/strict');
const { planPullRequests } = require('../project-maps');

const pr = (repo, number, link) => ({ repo, number, link });

test('a PR elsewhere that only mentions a ticket is not in its plan', () => {
  const item = { repo: 'o/RP3', number: 1504, pullRequests: [pr('o/RP3', 1510, 'closes'), pr('o/Web', 2633, 'mentions')] };
  assert.deepEqual(planPullRequests(item).map(p => p.number), [1510]);
  const alone = { repo: 'o/RP3', number: 1504, pullRequests: [pr('o/Web', 2633, 'mentions')] };
  assert.deepEqual(planPullRequests(alone), []);
});

test('without linked PRs a mention in the ticket\'s own repo is its work', () => {
  const item = { repo: 'o/RP3', number: 7, pullRequests: [pr('o/RP3', 9, 'mentions'), pr('o/Web', 3, 'mentions')] };
  assert.deepEqual(planPullRequests(item).map(p => p.number), [9]);
});
