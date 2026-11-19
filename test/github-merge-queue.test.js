const test = require('node:test');
const assert = require('node:assert/strict');
const { shapeQueueEntry, orderQueues } = require('../github-tracker');

const REPO = 'MoveLab-Studio/Web';
const node = (number, { labels = ['automerge:opt-in'], labelledAt = '2026-11-01T10:00:00Z', status = null, draft = false } = {}) => ({
  number, title: `PR ${number}`, url: '', isDraft: draft, repository: { nameWithOwner: REPO },
  labels: { nodes: labels.map(name => ({ name })) },
  timelineItems: { nodes: labels.filter(l => l.startsWith('automerge:')).map(name => ({ createdAt: labelledAt, label: { name } })) },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING', contexts: { nodes: status ? [{ __typename: 'StatusContext', context: 'automerge', ...status }] : [] } } } }] },
});

test('the queue reads its place from the labels and its own automerge status', () => {
  assert.equal(shapeQueueEntry(node(1, { labels: ['automerge:opt-in', 'bot: first in queue'] })).place, 'head');
  assert.equal(shapeQueueEntry(node(2, { status: { state: 'PENDING', description: 'Number 2 in the merge queue' } })).text, 'Number 2 in the merge queue');
  assert.equal(shapeQueueEntry(node(3, { labels: ['automerge:opt-in', 'automerge:failed'] })).place, 'failed');
  assert.equal(shapeQueueEntry(node(4, { draft: true })).place, 'outside');
  assert.equal(shapeQueueEntry(node(5, { status: { state: 'PENDING', description: 'Waits until fod-f3 merges' } })).place, 'outside');
  assert.equal(shapeQueueEntry(node(6, { status: { state: 'FAILURE', description: 'CI failed' } })).place, 'failed');
});

test('a repo\'s queue runs head first, then next before opt-in, the first labelled first', () => {
  const [q] = orderQueues([
    node(1, { labelledAt: '2026-11-01T09:00:00Z' }),
    node(2, { labels: ['automerge:next'], labelledAt: '2026-11-03T09:00:00Z' }),
    node(3, { labels: ['automerge:opt-in', 'bot: first in queue'], labelledAt: '2026-11-05T09:00:00Z' }),
    node(4, { labelledAt: '2026-10-30T09:00:00Z' }),
    node(5, { labels: ['automerge:opt-in', 'automerge:failed'] }),
  ].map(shapeQueueEntry));
  assert.deepEqual(q.queued.map(e => e.number), [3, 2, 4, 1]);
  assert.deepEqual(q.failed.map(e => e.number), [5]);
});

const { checksSummary } = require('../github-tracker');
const rollup = (runs, statuses = []) => ({ state: 'FAILURE', contexts: { nodes: [
  ...runs.map(conclusion => ({ __typename: 'CheckRun', status: 'COMPLETED', conclusion })),
  ...statuses.map(([context, state, description]) => ({ __typename: 'StatusContext', context, state, description })),
] } });

test('CI the merge queue cancelled waits its turn, it did not fail', () => {
  const held = checksSummary(rollup(['SUCCESS', 'CANCELLED', 'CANCELLED'], [['automerge', 'PENDING', 'First in the merge queue; waits for CI on #2524']]));
  assert.deepEqual(held, { checks: 'WAITING', checksFailed: 0, checksWait: 'First in the merge queue; waits for CI on #2524' });
  assert.equal(checksSummary(rollup(['CANCELLED'], [['merge-queue/ci', 'PENDING', 'Cancelled while #12 merges']])).checks, 'WAITING');
});

test('a real failure stays a failure, also in the queue', () => {
  assert.equal(checksSummary(rollup(['FAILURE', 'CANCELLED'], [['automerge', 'PENDING', 'Number 2 in the merge queue']])).checks, 'FAILURE');
  assert.equal(checksSummary(rollup(['FAILURE', 'CANCELLED'])).checksFailed, 1);
});

test('a cancel is never red: before the queue says it holds the PR, it is cancelled', () => {
  // The queue cancels first and sets merge-queue/ci after; between the two only the cancels show.
  assert.deepEqual(checksSummary(rollup(['SUCCESS', 'CANCELLED'])), { checks: 'CANCELLED', checksFailed: 0, checksWait: null });
  assert.equal(checksSummary(rollup(['CANCELLED'], [['automerge', 'FAILURE', 'CI failed']])).checks, 'CANCELLED');
});

test('jobs still stopping or starting again are running, the cancelled ones not counted as failed', () => {
  const r = rollup(['CANCELLED', 'CANCELLED']);
  r.contexts.nodes.push({ __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: null });
  assert.deepEqual(checksSummary(r), { checks: 'PENDING', checksFailed: 0, checksWait: null });
});
