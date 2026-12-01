const test = require('node:test');
const assert = require('node:assert/strict');
const { applyGrafanaSnoozes, GRAFANA_SNOOZE_CHOICES } = require('../public/grafana-snooze');

const alert = (uid, state) => ({ uid, state });

test('a snoozed firing alert reads snoozed until its time is up', () => {
  const alerts = [alert('a', 'firing'), alert('b', 'firing')];
  const kept = applyGrafanaSnoozes(alerts, { a: { until: 2000 } }, 1000);
  assert.deepEqual(alerts.map(a => a.state), ['snoozed', 'firing']);
  assert.equal(alerts[0].realState, 'firing');
  assert.deepEqual(Object.keys(kept), ['a']);
});

test('a snooze whose time is up ends, and the alert fires again', () => {
  const alerts = [alert('a', 'firing')];
  assert.deepEqual(applyGrafanaSnoozes(alerts, { a: { until: 1000 } }, 1000), {});
  assert.equal(alerts[0].state, 'firing');
});

test('"until it resolves" ends once the alert is quiet', () => {
  const firing = [alert('a', 'pending')];
  assert.deepEqual(Object.keys(applyGrafanaSnoozes(firing, { a: { until: null } }, 1000)), ['a']);
  assert.equal(firing[0].state, 'snoozed');
  assert.deepEqual(applyGrafanaSnoozes([alert('a', 'normal')], { a: { until: null } }, 1000), {});
});

test('a timed snooze on a quiet alert waits for it, and one missing from a read keeps running', () => {
  const quiet = [alert('a', 'normal')];
  assert.deepEqual(Object.keys(applyGrafanaSnoozes(quiet, { a: { until: 5000 }, gone: { until: 5000 } }, 1000)), ['a', 'gone']);
  assert.equal(quiet[0].state, 'normal');
});

test('reapplying to marked alerts uses their own state', () => {
  const alerts = [alert('a', 'firing')];
  applyGrafanaSnoozes(alerts, { a: { until: 2000 } }, 1000);
  assert.equal(applyGrafanaSnoozes(alerts, { a: { until: 2000 } }, 1500).a.until, 2000);
});

test('"until tomorrow 9:00" lands on the next day at nine', () => {
  const now = new Date(2026, 11, 1, 22, 30).getTime();
  const d = new Date(GRAFANA_SNOOZE_CHOICES[2].until(now));
  assert.deepEqual([d.getDate(), d.getHours(), d.getMinutes()], [2, 9, 0]);
});
