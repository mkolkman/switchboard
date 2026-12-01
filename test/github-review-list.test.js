const test = require('node:test');
const assert = require('node:assert/strict');
const { stillReviewing, reviewList } = require('../github-tracker');

const asked = (login) => ({ nodes: [{ requestedReviewer: { login } }] });

test('a PR you only commented on is still yours to review', () => {
  assert.equal(stillReviewing({ requests: asked('MKolkman'), mine: { nodes: [{ state: 'COMMENTED' }] } }, 'mkolkman'), true);
});

test('a PR you approved or requested changes on is done', () => {
  assert.equal(stillReviewing({ requests: asked('mkolkman'), mine: { nodes: [{ state: 'COMMENTED' }, { state: 'APPROVED' }] } }, 'mkolkman'), false);
  assert.equal(stillReviewing({ requests: asked('mkolkman'), mine: { nodes: [{ state: 'CHANGES_REQUESTED' }] } }, 'mkolkman'), false);
});

test('a PR you commented on unasked is not yours to review', () => {
  assert.equal(stillReviewing({ requests: asked('someone'), mine: { nodes: [{ state: 'COMMENTED' }] } }, 'mkolkman'), false);
  assert.equal(stillReviewing({ mine: { nodes: [{ state: 'COMMENTED' }] } }, 'mkolkman'), false);
});

test('the review list holds each PR once, newest first', () => {
  const pr = (n, at) => ({ number: n, updatedAt: at, repository: { nameWithOwner: 'o/r' } });
  assert.deepEqual(reviewList([pr(1, '2026-01-01')], [pr(1, '2026-01-01'), pr(2, '2026-02-01')]).map(p => p.number), [2, 1]);
});
