const test = require('node:test');
const assert = require('node:assert/strict');

const { alertPlatform, alertApps, logQuery, serviceOf, PLATFORMS } = require('../grafana');

test('alerts are told apart by platform and service from their query', () => {
  assert.equal(alertPlatform('rate(mlc_graphql_operation_duration_seconds_count{env="prod"}[15m])'), 'mlc');
  assert.equal(alertPlatform('max by (env) (delta(wnd_orphan_entries[7d]))'), 'nohrd');
  assert.equal(alertPlatform('prometheus_tsdb_storage_blocks_bytes'), null);
  assert.deepEqual(alertApps('wnd_orphan_entries'), ['nohrd-data']);
  assert.deepEqual(alertApps('wna_queue_length + mlc_queue_length'), ['MoveLabConnect', 'nohrd-account']);
});

test('logQuery: the platform\'s apps in prod, the levels, a text it contains; a raw query as it is', () => {
  assert.equal(logQuery({ platform: 'nohrd', levels: ['error', 'warning'] }), '{app=~"nohrd-account|nohrd-data", env="prod", level=~"error|warning"}');
  assert.equal(logQuery({ platform: 'nohrd', app: 'nohrd-data', contains: 'SQLSTATE "40001"' }), '{app=~"nohrd-data", env="prod"} |= "SQLSTATE \\"40001\\""');
  // An app of another platform is ignored, not trusted.
  assert.equal(logQuery({ platform: 'mlc', app: 'rp3' }), '{app=~"MoveLabConnect", env="prod"}');
  assert.equal(logQuery({ platform: 'mlc', raw: '  {app="rp3"} |= "x"  ' }), '{app="rp3"} |= "x"');
  assert.throws(() => logQuery({ platform: 'nope' }), /Unknown platform/);
});

test('every platform names a repo for each of its log apps', () => {
  for (const p of PLATFORMS) for (const app of p.apps) assert.ok(p.repos[app], `${p.id}: ${app}`);
});

test('serviceOf: one service of a platform keeps its own job, app and metric prefix', () => {
  const nohrd = PLATFORMS.find(p => p.id === 'nohrd');
  const data = serviceOf(nohrd, 'nohrd-data');
  assert.deepEqual([data.jobs, data.apps, data.prefix], [['nohrd-data'], ['nohrd-data'], 'wnd']);
  assert.equal(serviceOf(nohrd, ''), nohrd);
  assert.equal(serviceOf(nohrd, 'MoveLabConnect'), nohrd);
});

test('businessQueries: one window back by offset, for the counts', () => {
  const { businessQueries } = require('../grafana');
  const q = businessQueries();
  assert.equal(q['users@7d'], 'sum by (product, kind, window) (business_users{window="7d"} offset 7d)');
  // 30 days back is the edge of Prometheus' retention: the 30-day trend looks 29 days back.
  assert.equal(q['workoutsByType@30d'], 'sum by (product, type, window) (business_workouts{window="30d"} offset 29d)');
  assert.equal(q['strava@7d'], undefined);
});

test('shapeBusiness: per product, now and one window back, app medians only', () => {
  const { shapeBusiness } = require('../grafana');
  const s = (labels, value) => ({ labels, value });
  const products = shapeBusiness({
    users: [s({ product: 'waterrower', kind: 'active', window: '7d' }, 1200), s({ product: 'waterrower', kind: 'accounts', window: 'all' }, 50000)],
    'users@7d': [s({ product: 'waterrower', kind: 'active', window: '7d' }, 1000)],
    workouts: [s({ product: 'waterrower', window: '7d' }, 3000)],
    workoutsByType: [s({ product: 'waterrower', type: 'interval', window: '7d' }, 800)],
    workoutsByChannel: [s({ product: 'nohrd', channel: 'commercial', window: '7d' }, 40)],
    duration: [s({ product: 'waterrower', channel: 'app', type: 'all', window: '7d' }, 1500), s({ product: 'waterrower', channel: 'commercial', type: 'all', window: '7d' }, 600)],
    strava: [s({ product: 'waterrower' }, 4000)],
    training: [s({ product: 'waterrower', kind: 'new_enrollments', window: '7d' }, 30)],
  });
  const wr = products.waterrower;
  assert.deepEqual(wr.users.active['7d'], { now: 1200, before: 1000 });
  assert.equal(wr.accounts, 50000);
  assert.deepEqual(wr.workouts.all['7d'], { now: 3000, before: null });
  assert.deepEqual(wr.workouts.types.interval['7d'], { now: 800, before: null });
  assert.equal(wr.duration.all['7d'], 1500);
  assert.equal(wr.strava, 4000);
  assert.equal(wr.training.new_enrollments['7d'], 30);
  assert.deepEqual(products.nohrd.workouts.channels.commercial['7d'], { now: 40, before: null });
});

const { comparisonOf, keepAlertSeries, ruleCondition, ruleQuery } = require('../grafana');

test('comparisonOf: a query of X against X a while back gives X and the offset', () => {
  const x = 'sum by (env, operation_name) (rate(mlc_graphql_operation_duration_seconds_count{env="prod"}[15m]))';
  const c = comparisonOf(`${x} / (sum by (env, operation_name) (rate(mlc_graphql_operation_duration_seconds_count{env="prod"}[15m] offset 1w)) > 0)`);
  assert.deepEqual(c, { numerator: x, offset: '1w', offsetSeconds: 604800, perMinute: true });
  // A ratio of two different things, or no ratio at all, is no comparison.
  assert.equal(comparisonOf('sum(increase(mlc_http_requests_total{status=~"5.."}[10m])) / (sum(increase(mlc_http_requests_total[10m])) >= 20)'), null);
  assert.equal(comparisonOf('up{job="snapshot-store"}'), null);
  assert.equal(comparisonOf('a{x="1/2"} offset 1d'), null);
});

test('keepAlertSeries: every alerting series, then the busiest others', () => {
  const s = (name, peak) => ({ labels: { operation_name: name }, points: [[0, peak]] });
  const kept = keepAlertSeries([s('quiet', 0), s('busy', 9), s('firing', 0), s('mid', 3)], [{ operation_name: 'firing', env: 'prod' }], 2);
  assert.deepEqual(kept.map(k => k.labels.operation_name), ['firing', 'busy', 'mid']);
});

test('ruleCondition: the threshold of the rule\'s condition', () => {
  const rule = { condition: 'C', data: [{ refId: 'A', model: { expr: 'x' } }, { refId: 'C', model: { type: 'threshold', conditions: [{ evaluator: { type: 'outside_range', params: [0.25, 5] } }] } }] };
  assert.deepEqual(ruleCondition(rule), { type: 'outside_range', params: [0.25, 5] });
  assert.equal(ruleCondition({ condition: 'B', data: [{ refId: 'B', model: { type: 'math' } }] }), null);
});

test('ruleQuery: the data query the rule\'s condition rests on, through reduce and math', () => {
  const data = [
    { refId: 'A', datasourceUid: 'prom', model: { expr: 'a' } },
    { refId: 'B', datasourceUid: 'prom', model: { expr: 'b' } },
    { refId: 'C', datasourceUid: '__expr__', model: { type: 'threshold', expression: 'B' } },
  ];
  assert.equal(ruleQuery({ condition: 'C', data }), 'b');
  const chain = [
    { refId: 'A', datasourceUid: 'prom', model: { expr: 'a' } },
    { refId: 'R', datasourceUid: '__expr__', model: { type: 'reduce', expression: 'A' } },
    { refId: 'M', datasourceUid: '__expr__', model: { type: 'math', expression: '$R > 0' } },
  ];
  assert.equal(ruleQuery({ condition: 'M', data: chain }), 'a');
  // Without a reference to follow: the first data query.
  assert.equal(ruleQuery({ condition: 'X', data }), 'a');
  assert.equal(ruleQuery({ condition: 'C', data: [] }), null);
});
