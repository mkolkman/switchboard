const test = require('node:test');
const assert = require('node:assert/strict');
const { planPullRequests } = require('../project-maps');

const pr = (repo, number, link) => ({ repo, number, link });

test('a PR in another repo that only mentions a ticket is not in its plan', () => {
  const item = { repo: 'o/RP3', number: 1504, pullRequests: [pr('o/RP3', 1510, 'closes'), pr('o/Web', 2633, 'mentions')] };
  assert.deepEqual(planPullRequests(item).map(p => p.number), [1510]);
});

test('a follow-up in the ticket\'s own repo that mentions it is its work, beside the one that closes it', () => {
  const item = { repo: 'o/RP3', number: 7, pullRequests: [pr('o/RP3', 8, 'closes'), pr('o/RP3', 9, 'mentions'), pr('o/Web', 3, 'mentions'), pr('o/Web', 4, 'linked')] };
  assert.deepEqual(planPullRequests(item).map(p => p.number), [8, 9, 4]);
});
