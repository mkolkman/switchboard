const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The chart's helpers run in the renderer's global scope; load them the same way.
const ctx = vm.createContext({ escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') });
vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/grafana-alert-chart.js'), 'utf8'), ctx);
const { alertLabelKeys, alertSeriesName, formatAlertValue, alertNiceTicks, alertChartModel, alertValueAt, alertChangeText } = ctx;

const op = (name, schema, extra = {}) => ({ labels: { env: 'prod', operation_name: name, operation_type: 'query', schema, ...extra }, points: [[0, 0.5], [60, 0.25]], before: [[0, 1], [60, 1]] });

test('alert series are named by the labels that tell them apart, the most varied first', () => {
  const series = [op('AppConfiguration', 'movelab-connect'), op('DashboardQuery', 'waterrower'), op('Bookings', 'movelab-connect')];
  const keys = alertLabelKeys(series);
  assert.deepEqual([...keys], ['operation_name', 'schema']);
  assert.equal(alertSeriesName(series[0].labels, keys), 'AppConfiguration · movelab-connect');
  // One series alone: its labels except env.
  assert.equal(alertSeriesName({ env: 'prod', job: 'snapshot-store' }, []), 'snapshot-store');
  assert.equal(alertSeriesName({}, []), 'value');
});

test('values and axis steps read as people write them', () => {
  assert.deepEqual([0, 0.0123, 3.456, 27.2, 512, 1234, 10737418240].map(formatAlertValue), ['0', '0.012', '3.46', '27.2', '512', '1.23k', '10.7G']);
  assert.equal(formatAlertValue(NaN), '');
  assert.deepEqual([...alertNiceTicks(0, 11)], [0, 5, 10, 15]);
  assert.deepEqual([...alertNiceTicks(0, 0.9)], [0, 0.25, 0.5, 0.75, 1]);
  assert.equal(alertChangeText(0, 38), '0%');
  assert.equal(alertChangeText(2, 11), '18%');
  assert.equal(alertChangeText(5, 0), '');
});

test('the chart model: alerting series in colour, a rate per minute, the rest only on request', () => {
  const alert = {
    instances: [{ state: 'pending', activeAt: '2026-11-02T19:11:20Z', labels: { ...op('DashboardQuery', 'waterrower').labels, alertname: 'x' } },
      { state: 'firing', activeAt: '2026-11-02T18:50:20Z', labels: { ...op('AppConfiguration', 'movelab-connect').labels, alertname: 'x' } }],
    condition: { type: 'outside_range', params: [0.25, 5] },
  };
  const data = { start: 0, end: 60, step: 60, total: 3, compare: { offset: '1w', perMinute: true }, series: [op('Bookings', 'movelab-connect'), op('DashboardQuery', 'waterrower'), op('AppConfiguration', 'movelab-connect')] };
  const model = alertChartModel(alert, data);
  assert.deepEqual(model.primary.map(i => [i.name, i.state]), [['AppConfiguration · movelab-connect', 'firing'], ['DashboardQuery · waterrower', 'pending']]);
  assert.deepEqual(model.others.map(i => i.name), ['Bookings · movelab-connect']);
  assert.equal(model.items.length, 2);
  assert.equal(model.unit, '/min');
  assert.deepEqual([...model.primary[0].points[0]], [0, 30]);
  assert.deepEqual([...model.primary[0].before[0]], [0, 60]);
  assert.equal(model.condition, null, 'a comparison\'s threshold is on the ratio');
  assert.equal(model.firingAt, '2026-11-02T18:50:20Z');
  assert.equal(alertChartModel(alert, data, { showAll: true }).items.length, 3);
  // Without a comparison: the rule's own threshold, values as they are.
  const plain = alertChartModel(alert, { ...data, compare: null });
  assert.equal(plain.condition.type, 'outside_range');
  assert.equal(plain.primary[0].points[0][1], 0.5);
});

test('a series\' value at a time is its nearest point within a step', () => {
  const points = [[0, 1], [60, 2], [120, 3]];
  assert.equal(alertValueAt(points, 70, 60), 2);
  assert.equal(alertValueAt(points, 100, 60), 3);
  assert.ok(Number.isNaN(alertValueAt(points, 300, 60)));
  assert.ok(Number.isNaN(alertValueAt([], 0, 60)));
});
