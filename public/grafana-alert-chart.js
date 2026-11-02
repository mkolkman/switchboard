// --- An alert's graph ---
// An alert's query in a chart of Switchboard's own (grafana-view.js draws the
// page around it): the series the alert fires on in colour, on request the
// busiest others in grey; for a comparison with an earlier time (X / X offset
// 1w) each series now and then (dotted) in its own units; the rule's
// threshold; when it started firing; a crosshair with every value; drag to
// zoom, double-click to zoom out.
// Depends on: escapeHtml (utils.js).

const ALERT_CHART_COLORS = ['#e06c75', '#e5c07b', '#61afef', '#98c379', '#c678dd', '#56b6c2', '#d19a66', '#f78fb3', '#7f9cf5', '#a3be8c'];
const ALERT_CHART_RANGES = [['1h', 3600], ['6h', 6 * 3600], ['24h', 24 * 3600], ['7d', 7 * 86400]];
// When nothing fires, this many of the busiest series are in colour.
const ALERT_CHART_PRIMARY = 10;
const ALERT_CHART_HEIGHT = 240;
const ALERT_CHART_PAD = { left: 46, right: 14, top: 14, bottom: 24 };
const alertChartAttr = (value) => escapeHtml(String(value ?? '')).replace(/"/g, '&quot;');
let alertChartResize = null; // the ResizeObserver of the chart on screen

/** The labels that tell the series apart, the one with the most values first. */
function alertLabelKeys(series) {
  const values = new Map();
  for (const s of series) for (const [k, v] of Object.entries(s.labels || {})) {
    if (!values.has(k)) values.set(k, new Set());
    values.get(k).add(v);
  }
  for (const [k, set] of values) if (series.some(s => !(k in (s.labels || {})))) set.add(undefined);
  return [...values.entries()].filter(([, set]) => set.size > 1).sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0])).map(([k]) => k);
}

/** A series' name for people: the values of the labels that tell it apart. */
function alertSeriesName(labels, keys) {
  const named = keys.map(k => labels?.[k]).filter(Boolean);
  if (named.length) return named.join(' · ');
  const all = Object.entries(labels || {}).filter(([k]) => k !== 'env' && k !== '__name__').map(([, v]) => v);
  return all.join(' · ') || 'value';
}

/** A number the way the chart shows it: 0, 0.012, 3.4, 27, 1.2k, 3.4M. */
function formatAlertValue(v) {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a === 0) return '0';
  for (const [n, suffix] of [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k']]) {
    if (a >= n) return `${Number((v / n).toPrecision(3))}${suffix}`;
  }
  if (a >= 100) return String(Math.round(v));
  return String(Number(v.toPrecision(a >= 1 ? 3 : 2)));
}

/** About `count` round steps between lo and hi: [lo', ..., hi']. */
function alertNiceTicks(lo, hi, count = 4) {
  if (!(hi > lo)) hi = lo + 1;
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= raw) || 10 * mag;
  const ticks = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
  if (ticks[ticks.length - 1] < hi) ticks.push(Number((ticks[ticks.length - 1] + step).toPrecision(12)));
  return ticks;
}

/** Whether a series is one of the alert's instances: each of its labels is the instance's. */
function alertSeriesIsInstance(labels, instanceLabels) {
  const keys = Object.keys(labels || {});
  return keys.length > 0 && keys.every(k => instanceLabels?.[k] === labels[k]);
}

/**
 * What the chart and its legend show, from the alert and its series:
 * { items, primary, others, compare, unit, scale, condition, firingAt }.
 * An item: { key, name, state, activeAt, color, points, before }.
 */
function alertChartModel(alert, data, { showAll = false } = {}) {
  const series = data?.series || [];
  const keys = alertLabelKeys(series);
  const instances = (alert?.instances || []).filter(i => i.state === 'firing' || i.state === 'pending');
  const scale = data?.compare?.perMinute ? 60 : 1;
  const items = series.map((s) => {
    const inst = instances.find(i => alertSeriesIsInstance(s.labels, i.labels));
    return {
      key: JSON.stringify(Object.entries(s.labels || {}).sort()),
      name: alertSeriesName(s.labels, keys),
      state: inst?.state || null,
      activeAt: inst?.activeAt || null,
      points: (s.points || []).map(([t, v]) => [t, v * scale]),
      before: data?.compare ? (s.before || []).map(([t, v]) => [t, v * scale]) : null,
    };
  });
  const rank = { firing: 0, pending: 1 };
  const alerting = items.filter(i => i.state).sort((a, b) => rank[a.state] - rank[b.state] || String(a.activeAt).localeCompare(String(b.activeAt)) || a.name.localeCompare(b.name));
  const rest = items.filter(i => !i.state);
  const primary = alerting.length ? alerting : rest.slice(0, ALERT_CHART_PRIMARY);
  const others = alerting.length ? rest : rest.slice(ALERT_CHART_PRIMARY);
  primary.forEach((item, n) => { item.color = ALERT_CHART_COLORS[n % ALERT_CHART_COLORS.length]; });
  const firingAt = alerting.map(i => i.activeAt).filter(Boolean).sort()[0] || null;
  return {
    items: showAll ? [...others, ...primary] : primary,
    primary, others, total: data?.total ?? items.length,
    compare: data?.compare || null, unit: scale === 60 ? '/min' : '',
    // A comparison's threshold is on the ratio, not on what the chart shows.
    condition: data?.compare ? null : alert?.condition || null,
    firingAt, start: data?.start, end: data?.end, step: data?.step || 60,
  };
}

/** The last value of a series, or NaN. */
function alertLastValue(points) {
  for (let i = (points || []).length - 1; i >= 0; i--) if (Number.isFinite(points[i][1])) return points[i][1];
  return NaN;
}

/** A series' value at time t, or NaN when it has no point within a step of it. */
function alertValueAt(points, t, step) {
  let lo = 0;
  let hi = (points || []).length - 1;
  if (hi < 0) return NaN;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < t) lo = mid + 1; else hi = mid;
  }
  const near = [points[lo], points[lo - 1]].filter(Boolean).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
  return near && Math.abs(near[0] - t) <= step ? near[1] : NaN;
}

/** Now as a share of then: "0%", "18%", "240%", or '' without a then. */
function alertChangeText(now, then) {
  if (!Number.isFinite(now) || !Number.isFinite(then) || then <= 0) return '';
  const pct = (now / then) * 100;
  return `${pct >= 10 || pct === 0 ? Math.round(pct) : Number(pct.toPrecision(2))}%`;
}

function alertClock(seconds, withDay) {
  const d = new Date(seconds * 1000);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return withDay ? `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}` : time;
}

/** The time-range buttons, and zoom-out while zoomed in. */
function alertChartControlsHtml(chart) {
  return `<div class="gfa-ranges">${ALERT_CHART_RANGES.map(([id]) => `<button type="button" class="gfa-range${!chart.zoom && chart.range === id ? ' active' : ''}" data-alert-range="${id}">${id}</button>`).join('')}
    ${chart.zoom ? '<button type="button" class="gfa-range gfa-range--zoom" data-alert-zoom-out="1">Zoom out</button>' : ''}
    ${chart.loading && chart.data ? '<span class="gh-muted gfa-loading">Loading…</span>' : ''}</div>`;
}

/** The legend: a row per coloured series with its figures now (and then), and the rest behind a button. */
function alertLegendHtml(model, showAll) {
  const compare = model.compare;
  const since = (item) => {
    if (!item.state) return '';
    const t = Date.parse(item.activeAt || '') / 1000;
    return `<span class="gfa-state gfa-state--${item.state}">${item.state === 'firing' ? 'firing' : 'pending'}${Number.isFinite(t) ? ` since ${escapeHtml(alertClock(t, Date.now() / 1000 - t > 20 * 3600))}` : ''}</span>`;
  };
  const head = compare
    ? `<tr><th>Series</th><th class="gfa-num">Now</th><th class="gfa-num">${escapeHtml(compare.offset)} ago</th><th class="gfa-num">Share</th><th></th></tr>`
    : '<tr><th>Series</th><th class="gfa-num">Now</th><th></th></tr>';
  const rows = model.primary.map((item) => {
    const now = alertLastValue(item.points);
    const then = item.before ? alertLastValue(item.before) : NaN;
    const unit = model.unit && Number.isFinite(now) ? `<span class="gh-muted">${model.unit}</span>` : '';
    return `<tr class="gfa-row" data-series="${alertChartAttr(item.key)}">
        <td class="gfa-name"><span class="gfa-swatch" style="background:${item.color}"></span>${escapeHtml(item.name)}</td>
        <td class="gfa-num">${escapeHtml(formatAlertValue(now))}${unit}</td>
        ${compare ? `<td class="gfa-num gh-muted">${escapeHtml(formatAlertValue(then))}</td><td class="gfa-num">${escapeHtml(alertChangeText(now, then))}</td>` : ''}
        <td class="gfa-since">${since(item)}</td></tr>`;
  }).join('');
  const more = model.others.length
    ? `<button type="button" class="ws-ghost gfa-more" data-alert-all="1">${showAll ? 'Hide the others' : `Show ${model.others.length} more${model.total > model.primary.length + model.others.length ? ` (the busiest of ${model.total})` : ''} in grey`}</button>`
    : '';
  return `<table class="gfa-legend">${head}${rows}</table>${more}`;
}

/** The chart's svg at this width. */
function alertChartSvg(model, width) {
  const P = ALERT_CHART_PAD;
  const h = ALERT_CHART_HEIGHT;
  const t0 = model.start;
  const t1 = model.end;
  const values = [];
  for (const item of model.items) for (const list of [item.points, item.before || []]) for (const [, v] of list) if (Number.isFinite(v)) values.push(v);
  const cond = model.condition;
  const condValues = cond ? cond.params.slice(0, cond.type.includes('range') ? 2 : 1) : [];
  const dataHi = values.length ? Math.max(...values) : 1;
  // A threshold far above the data would flatten it: then it is drawn only when in view.
  const lo = Math.min(0, ...values);
  const hi = Math.max(dataHi, ...condValues.filter(v => v <= Math.max(dataHi, 1e-9) * 3));
  const ticks = alertNiceTicks(lo, hi > lo ? hi : lo + 1);
  const yLo = ticks[0];
  const yHi = ticks[ticks.length - 1];
  const x = (t) => P.left + ((t - t0) / Math.max(t1 - t0, 1)) * (width - P.left - P.right);
  const y = (v) => P.top + (1 - (v - yLo) / Math.max(yHi - yLo, 1e-12)) * (h - P.top - P.bottom);
  const clampY = (v) => Math.max(P.top, Math.min(h - P.bottom, y(v)));
  const path = (points) => {
    let d = '';
    let last = null;
    for (const [t, v] of points) {
      if (!Number.isFinite(v)) { last = null; continue; }
      d += `${last === null || t - last > model.step * 1.5 ? 'M' : 'L'}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
      last = t;
    }
    return d;
  };
  const withDay = t1 - t0 > 86400 * 1.5;
  const spans = [60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800];
  const maxTicks = Math.max(2, Math.floor((width - P.left - P.right) / 90));
  const span = spans.find(s => (t1 - t0) / s <= maxTicks) || 172800;
  const offset = new Date().getTimezoneOffset() * 60;
  const xTicks = [];
  for (let t = Math.ceil((t0 - offset) / span) * span + offset; t <= t1; t += span) xTicks.push(t);
  let svg = `<svg class="gfa-svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">`;
  for (const v of ticks) svg += `<line class="gfa-grid" x1="${P.left}" x2="${width - P.right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="gfa-axis" x="${P.left - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end">${escapeHtml(formatAlertValue(v))}</text>`;
  for (const t of xTicks) svg += `<text class="gfa-axis" x="${x(t).toFixed(1)}" y="${h - 6}" text-anchor="middle">${escapeHtml(alertClock(t, withDay && span >= 21600))}</text>`;
  if (cond) {
    const [a, b] = condValues;
    const line = (v) => (v >= yLo && v <= yHi ? `<line class="gfa-threshold" x1="${P.left}" x2="${width - P.right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>` : '');
    if ((cond.type === 'outside_range' || cond.type === 'within_range') && Number.isFinite(b)) {
      const top = clampY(Math.max(a, b));
      const bottom = clampY(Math.min(a, b));
      svg += `<rect class="gfa-band gfa-band--${cond.type === 'outside_range' ? 'ok' : 'bad'}" x="${P.left}" width="${width - P.left - P.right}" y="${top.toFixed(1)}" height="${Math.max(0, bottom - top).toFixed(1)}"/>`;
      svg += line(a) + line(b);
    } else if (Number.isFinite(a)) svg += line(a);
  }
  const firing = Date.parse(model.firingAt || '') / 1000;
  if (Number.isFinite(firing) && firing >= t0 && firing <= t1) {
    svg += `<line class="gfa-firing" x1="${x(firing).toFixed(1)}" x2="${x(firing).toFixed(1)}" y1="${P.top - 4}" y2="${h - P.bottom}"/><text class="gfa-firing-t" x="${(x(firing) + 4).toFixed(1)}" y="${P.top + 4}">firing</text>`;
  }
  for (const item of model.items) {
    const key = alertChartAttr(item.key);
    if (!item.color) { svg += `<path class="gfa-line gfa-line--other" data-series="${key}" d="${path(item.points)}"/>`; continue; }
    if (item.before?.length) svg += `<path class="gfa-line gfa-line--then" data-series="${key}" stroke="${item.color}" d="${path(item.before)}"/>`;
    svg += `<path class="gfa-line" data-series="${key}" stroke="${item.color}" d="${path(item.points)}"/>`;
  }
  svg += `<line class="gfa-cross" x1="0" x2="0" y1="${P.top}" y2="${h - P.bottom}" visibility="hidden"/>
    <rect class="gfa-select" x="0" y="${P.top}" width="0" height="${h - P.top - P.bottom}" visibility="hidden"/>
    <rect class="gfa-hit" x="${P.left}" y="0" width="${Math.max(0, width - P.left - P.right)}" height="${h - P.bottom}"/></svg>`;
  return { svg, x, t: (px) => t0 + ((px - P.left) / Math.max(width - P.left - P.right, 1)) * (t1 - t0) };
}

/** The tooltip at time t: every series in view with its value (and then), the highest first. */
function alertTooltipHtml(model, t) {
  const withDay = model.end - model.start > 86400 * 1.5;
  const rows = model.items.map(item => ({ item, v: alertValueAt(item.points, t, model.step), then: item.before ? alertValueAt(item.before, t, model.step) : NaN }))
    .filter(r => Number.isFinite(r.v) || Number.isFinite(r.then))
    .sort((a, b) => (!!b.item.color - !!a.item.color) || (b.v || 0) - (a.v || 0))
    .slice(0, 12);
  return `<div class="gfa-tip-time">${escapeHtml(alertClock(t, withDay))}</div>${rows.map(({ item, v, then }) => `<div class="gfa-tip-row">
      <span class="gfa-swatch" style="background:${item.color || '#6a6a80'}"></span><span class="gfa-tip-name">${escapeHtml(item.name)}</span>
      <span class="gfa-tip-v">${escapeHtml(formatAlertValue(v))}${model.unit && Number.isFinite(v) ? model.unit : ''}</span>
      ${model.compare ? `<span class="gfa-tip-then">${Number.isFinite(then) ? `${escapeHtml(model.compare.offset)} ago ${escapeHtml(formatAlertValue(then))}` : ''}${alertChangeText(v, then) ? ` · ${escapeHtml(alertChangeText(v, then))}` : ''}</span>` : ''}</div>`).join('')}`;
}

/**
 * Draw the chart into el and make it live: the crosshair and tooltip, drag
 * to zoom (onZoom(start, end)), double-click to zoom out (onZoom(null)), and
 * a legend row that lights up its series.
 */
function drawAlertChart(el, model, { onZoom, legend } = {}) {
  if (alertChartResize) alertChartResize.disconnect();
  if (!el) return;
  const paint = () => {
    const width = Math.max(320, Math.floor(el.clientWidth));
    const chart = alertChartSvg(model, width);
    el.innerHTML = `${chart.svg}<div class="gfa-tip" hidden></div>`;
    const svg = el.querySelector('svg');
    const hit = svg.querySelector('.gfa-hit');
    const cross = svg.querySelector('.gfa-cross');
    const select = svg.querySelector('.gfa-select');
    const tip = el.querySelector('.gfa-tip');
    let dragFrom = null;
    const px = (ev) => ev.clientX - svg.getBoundingClientRect().left;
    hit.onmousemove = (ev) => {
      const p = px(ev);
      cross.setAttribute('x1', p); cross.setAttribute('x2', p); cross.setAttribute('visibility', 'visible');
      if (dragFrom !== null) {
        select.setAttribute('x', Math.min(dragFrom, p)); select.setAttribute('width', Math.abs(p - dragFrom)); select.setAttribute('visibility', 'visible');
      }
      tip.innerHTML = alertTooltipHtml(model, chart.t(p));
      tip.hidden = false;
      const left = p + 14 + tip.offsetWidth > width ? p - 14 - tip.offsetWidth : p + 14;
      tip.style.left = `${Math.max(0, left)}px`;
    };
    hit.onmouseleave = () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; if (dragFrom !== null) { dragFrom = null; select.setAttribute('visibility', 'hidden'); } };
    hit.onmousedown = (ev) => { if (ev.button === 0) { dragFrom = px(ev); ev.preventDefault(); } };
    hit.onmouseup = (ev) => {
      if (dragFrom === null) return;
      const a = Math.min(dragFrom, px(ev));
      const b = Math.max(dragFrom, px(ev));
      dragFrom = null;
      select.setAttribute('visibility', 'hidden');
      if (b - a >= 8) onZoom?.(Math.round(chart.t(a)), Math.round(chart.t(b)));
    };
    hit.ondblclick = () => onZoom?.(null);
  };
  paint();
  let lastWidth = el.clientWidth;
  alertChartResize = new ResizeObserver(() => {
    if (!el.isConnected) { alertChartResize.disconnect(); return; }
    if (Math.abs(el.clientWidth - lastWidth) < 2) return;
    lastWidth = el.clientWidth;
    paint();
  });
  alertChartResize.observe(el);
  // A legend row lights up its series and dims the rest.
  for (const row of legend?.querySelectorAll('[data-series]') || []) {
    row.onmouseenter = () => {
      el.classList.add('gfa-focus');
      for (const line of el.querySelectorAll('.gfa-line')) line.classList.toggle('gfa-line--focus', line.dataset.series === row.dataset.series);
    };
    row.onmouseleave = () => {
      el.classList.remove('gfa-focus');
      for (const line of el.querySelectorAll('.gfa-line--focus')) line.classList.remove('gfa-line--focus');
    };
  }
}
