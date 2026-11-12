const test = require('node:test');
const assert = require('node:assert/strict');

process.env.GH_TOKEN = 'test-token';
const tracker = require('../github-tracker');

/** Records the REST calls instead of sending them. */
function captureFetch(t, reply = {}) {
  const calls = [];
  const real = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(opts.method === 'DELETE' ? null : JSON.stringify(reply), { status: opts.method === 'DELETE' ? 204 : 200 });
  };
  t.after(() => { global.fetch = real; });
  return calls;
}

test('a comment you may change carries what editing it needs', () => {
  assert.deepEqual(tracker.commentRef('issue', { databaseId: 7, viewerCanUpdate: true, viewerCanDelete: false }), { type: 'issue', id: 7, canEdit: true, canDelete: false });
  assert.equal(tracker.commentRef('review', { databaseId: 7, viewerCanUpdate: false, viewerCanDelete: false }), null);
  assert.equal(tracker.commentRef('review', { viewerCanUpdate: true }), null);
});

test('editing and deleting go to the endpoint of the kind of comment', async (t) => {
  const calls = captureFetch(t);
  await tracker.updateComment('o', 'r', { type: 'issue', id: 5 }, ' new text ');
  await tracker.updateComment('o', 'r', { type: 'review', id: 6 }, 'x');
  await tracker.deleteComment('o', 'r', { type: 'review', id: 6 });
  assert.deepEqual(calls.map(c => [c.method, c.url, c.body]), [
    ['PATCH', 'https://api.github.com/repos/o/r/issues/comments/5', { body: 'new text' }],
    ['PATCH', 'https://api.github.com/repos/o/r/pulls/comments/6', { body: 'x' }],
    ['DELETE', 'https://api.github.com/repos/o/r/pulls/comments/6', null],
  ]);
});

test('an empty edit or an unknown comment is refused before GitHub is asked', async (t) => {
  const calls = captureFetch(t);
  await assert.rejects(tracker.updateComment('o', 'r', { type: 'issue', id: 5 }, '  '));
  await assert.rejects(tracker.deleteComment('o', 'r', { type: 'commit', id: 5 }));
  await assert.rejects(tracker.deleteComment('o', 'r', { type: 'issue', id: '5/../../x' }));
  assert.equal(calls.length, 0);
});

test('a comment on several lines sends where it starts', async (t) => {
  const calls = captureFetch(t, { id: 1 });
  await tracker.createReviewComment('o', 'r', 3, { body: 'b', path: 'a.js', line: 12, side: 'RIGHT', startLine: 9, startSide: 'RIGHT', commitId: 'abc' });
  await tracker.createReviewComment('o', 'r', 3, { body: 'b', path: 'a.js', line: 12, side: 'RIGHT', startLine: 12, startSide: 'RIGHT', commitId: 'abc' });
  assert.equal(calls[0].body.start_line, 9);
  assert.equal(calls[0].body.start_side, 'RIGHT');
  assert.equal(calls[0].body.line, 12);
  assert.equal('start_line' in calls[1].body, false);
});
