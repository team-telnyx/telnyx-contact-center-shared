import { aligned, array, fail, integer, localParts, number, range, STEP } from './domain.mjs';
const mean = v => v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
const round = v => v == null ? null : Math.round(v * 1000) / 1000;
function weighted(rows, key, method) {
  const values = rows.filter(r => r[key] != null).slice(-8);
  if (!values.length) return null;
  if (method === 'seasonal_naive') return values.at(-1)[key];
  const total = values.reduce((a, _, i) => a + i + 1, 0),
    recent = values.reduce((s, r, i) => s + r[key] * (i + 1), 0) / total;
  return method === 'ensemble' ? (recent + values.at(-1)[key]) / 2 : recent;
}
function makeIndex(facts, timezone) {
  const index = new Map();
  for (const f of [...facts].sort((a, b) => a.at.localeCompare(b.at))) {
    const p = localParts(f.at, timezone),
      key = `${f.groupId}|${p.weekday}|${p.minute}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(f);
  }
  return index;
}
function predict(index, groupId, at, timezone, method) {
  const p = localParts(at, timezone);
  const rows = (index.get(`${groupId}|${p.weekday}|${p.minute}`) || []).filter(r => r.at < at);
  return {
    rows,
    offered: weighted(rows, 'offered', method)
  };
}
export function accuracy(pairs) {
  const sum = pairs.reduce((a, r) => a + r.actual, 0),
    error = pairs.reduce((a, r) => a + Math.abs(r.predicted - r.actual), 0);
  return {
    observations: pairs.length,
    wape: sum ? round(100 * error / sum) : null,
    bias: sum ? round(100 * pairs.reduce((a, r) => a + r.predicted - r.actual, 0) / sum) : null,
    mae: pairs.length ? round(error / pairs.length) : null,
    peakError: pairs.length ? round(Math.max(...pairs.map(r => Math.abs(r.predicted - r.actual)))) : null
  };
}

// Erlang C uses an Erlang B recurrence to avoid factorial overflow.
export function erlangStaff(arrivals, aht, {
  target = 80,
  answerSeconds = 20,
  occupancy = 0.85
} = {}) {
  if (arrivals <= 0) return 0;
  if (!(aht > 0)) return null;
  const load = arrivals * aht / 900,
    min = Math.max(1, Math.ceil(load / occupancy));
  if (min > 5000) return null;
  let b = 1;
  for (let n = 1; n <= 5000; n++) {
    b = load * b / (n + load * b);
    if (n < min || n <= load) continue;
    const c = b / (1 - load / n + load / n * b),
      service = 1 - c * Math.exp(-(n - load) * answerSeconds / aht);
    if (service >= target / 100) return n;
  }
  return null;
}
export function staffing(group, {
  offered,
  aht,
  effort,
  backlog = 0
}) {
  if (offered == null) return {
    productive: null,
    rostered: null,
    method: 'unavailable',
    warnings: ['missing_volume']
  };
  const exclusive = ['voice', 'video'].includes(group.channel),
    seconds = exclusive ? aht : effort;
  if (seconds == null && offered > 0) return {
    productive: null,
    rostered: null,
    method: 'unavailable',
    warnings: ['missing_effort']
  };
  const effective = seconds || 0;
  let productive = exclusive ? erlangStaff(offered, effective, group) : offered * effective / 900 / group.occupancy;
  if (!exclusive && group.mode === 'realtime' && aht > 0) productive = Math.max(productive, offered * aht / 900 / group.maxConcurrent / group.occupancy);
  if (!exclusive && group.mode === 'deferred') productive += backlog * effective / (group.deadlineMinutes * 60) / group.occupancy;
  return {
    productive: round(productive),
    rostered: productive == null ? null : Math.ceil(productive / (1 - group.shrinkage)),
    method: exclusive ? 'erlang_c' : 'effort_capacity',
    warnings: exclusive ? ['No abandonment model; homogeneous-queue baseline'] : ['Effort capacity estimate; service goals require runtime calibration', ...(!aht && group.mode === 'realtime' ? ['Concurrent-session occupancy is unknown without elapsed handling time'] : [])]
  };
}
export function normalizeForecastAdjustments(input) {
  return array(input.adjustments, 'Adjustments', 1000).map(a => ({
    ...range(a.from, a.to, 366),
    groupId: a.groupId || null,
    volume: number(a.volume, 'Volume multiplier', 0, 10, 1),
    effort: number(a.effort, 'Effort multiplier', 0.1, 10, 1),
    reason: String(a.reason || '').slice(0, 300)
  }));
}
export function applyForecastAdjustments(unit, adjustments, groupId, at, { offered, aht, effort, lower, upper }) {
  let volumeFactor = 1;
  for (const a of adjustments) if ((!a.groupId || a.groupId === groupId) && at >= a.from && at < a.to) {
    volumeFactor *= a.volume;
    if (aht != null) aht *= a.effort;
    if (effort != null) effort *= a.effort;
  }
  for (const c of unit.config.calendar) if (at >= c.from && at < c.to) volumeFactor *= c.factor;
  const scale = value => value == null ? null : value * volumeFactor;
  return { offered: scale(offered), aht, effort, ...(lower !== undefined ? { lower: scale(lower) } : {}), ...(upper !== undefined ? { upper: scale(upper) } : {}) };
}
export function buildForecast(unit, facts, input) {
  const {
    from,
    to
  } = range(aligned(input.from), aligned(input.to), 42);
  if (!unit.config.groups.length) fail('Configure at least one workload group.');
  if ((Date.parse(to) - Date.parse(from)) / STEP * unit.config.groups.length > 100000) fail('Limit the forecast to 100000 group intervals.');
  if (!['auto', 'seasonal_naive', 'weighted_seasonal', 'ensemble', undefined].includes(input.method)) fail('Unknown forecasting method.');
  const history = facts.filter(f => f.at < from).sort((a, b) => a.at.localeCompare(b.at));
  if (!history.length) fail('No historical observations precede the forecast.');
  const index = makeIndex(history, unit.timezone),
    last = history.at(-1).at,
    holdout = new Date(Date.parse(last) - 7 * 86400000).toISOString(),
    selectionStart = new Date(Date.parse(last) - 14 * 86400000).toISOString();
  const selected = {},
    metrics = {};
  for (const g of unit.config.groups) {
    const comparisons = {};
    for (const method of ['seasonal_naive', 'weighted_seasonal', 'ensemble']) {
      const pairs = [];
      for (const f of history.filter(f => f.groupId === g.id && f.at >= selectionStart && f.at < holdout && f.offered != null)) {
        const p = predict(index, g.id, f.at, unit.timezone, method);
        if (p.rows.filter(r => r.offered != null).length >= 2 && p.offered != null) pairs.push({
          actual: f.offered,
          predicted: p.offered
        });
      }
      comparisons[method] = accuracy(pairs);
    }
    selected[g.id] = input.method && input.method !== 'auto' ? input.method : Object.entries(comparisons).sort(([a, x], [b, y]) => (x.mae ?? Infinity) - (y.mae ?? Infinity) || a.localeCompare(b))[0][0];
    const validationPairs = [];
    for (const f of history.filter(f => f.groupId === g.id && f.at >= holdout && f.offered != null)) {
      const p = predict(index, g.id, f.at, unit.timezone, selected[g.id]);
      if (p.rows.filter(r => r.offered != null).length >= 2 && p.offered != null) validationPairs.push({
        actual: f.offered,
        predicted: p.offered
      });
    }
    metrics[g.id] = {
      selected: selected[g.id],
      backtest: comparisons,
      holdout: accuracy(validationPairs),
      validation: 'Model selected on the preceding week; final week held out from selection, with rolling-origin predictions using only earlier observations.'
    };
  }
  const adjustments = normalizeForecastAdjustments(input);
  const intervals = [];
  let missing = 0,
    assumptions = 0;
  for (let t = Date.parse(from); t < Date.parse(to); t += STEP) {
    const at = new Date(t).toISOString();
    for (const g of unit.config.groups) {
      const p = predict(index, g.id, at, unit.timezone, selected[g.id]),
        rows = p.rows.slice(-8),
        handled = rows.reduce((s, r) => s + (r.handled || 0), 0);
      const handleRows = rows.filter(r => r.handleSeconds != null && r.handled != null),
        effortRows = rows.filter(r => r.effortSeconds != null && r.handled != null);
      const denominator = arr => arr.reduce((s, r) => s + r.handled, 0),
        duration = (arr, key) => denominator(arr) ? arr.reduce((s, r) => s + r[key], 0) / denominator(arr) : null;
      let aht = duration(handleRows, 'handleSeconds'),
        effort = duration(effortRows, 'effortSeconds'),
        offered = p.offered;
      const flags = [];
      if (effort == null && g.effortSeconds != null) {
        effort = g.effortSeconds;
        flags.push('manual_effort_assumption');
        assumptions++;
      }
      if (aht == null && ['voice', 'video'].includes(g.channel) && g.effortSeconds != null) {
        aht = g.effortSeconds;
        flags.push('manual_aht_assumption');
        assumptions++;
      }
      const values = rows.map(r => r.offered).filter(v => v != null),
        avg = mean(values),
        sd = values.length > 1 ? Math.sqrt(values.reduce((s, v) => s + (v - avg) ** 2, 0) / (values.length - 1)) : null;
      let lower = offered == null || sd == null ? null : Math.max(0, offered - 1.645 * sd),
        upper = offered == null || sd == null ? null : offered + 1.645 * sd;
      ({ offered, aht, effort, lower, upper } = applyForecastAdjustments(unit, adjustments, g.id, at, { offered, aht, effort, lower, upper }));
      if (offered == null) {
        flags.push('missing_seasonal_history');
        missing++;
      }
      const capacity = staffing(g, {
        offered,
        aht,
        effort,
        backlog: t < Date.parse(from) + g.deadlineMinutes * 60000 ? g.initialBacklog : 0
      });
      intervals.push({
        groupId: g.id,
        at,
        offered: round(offered),
        aht: round(aht),
        effort: round(effort),
        lower: round(lower),
        upper: round(upper),
        ...capacity,
        flags,
        sampleCount: values.length,
        handledObservations: handled
      });
    }
  }
  return {
    intervals,
    summary: {
      from,
      to,
      intervalSeconds: 900,
      metrics,
      missingIntervals: missing,
      assumedIntervals: assumptions,
      peakRostered: Math.max(0, ...intervals.map(r => r.rostered || 0)),
      offered: round(intervals.reduce((s, r) => s + (r.offered || 0), 0)),
      volumeComplete: missing === 0,
      capacityComplete: intervals.every(r => r.productive != null),
      uncertainty: 'Empirical 90% spread, not a calibrated prediction interval',
      method: 'Seasonal baseline selection, including a two-model ensemble',
      capacityScope: 'Standalone group requirements; use joint schedule allocation for shared agents'
    }
  };
}
export function capacityScenarios(forecast, unit, input) {
  const horizon = integer(input.weeks, 'Weeks', 1, 104, 26),
    growth = number(input.weeklyGrowth, 'Weekly growth', -0.5, 1, 0),
    attrition = number(input.weeklyAttrition, 'Attrition', 0, 0.5, 0),
    hours = number(input.weeklyHours, 'Weekly paid hours', 1, 80, 40);
  const baseMinutes = forecast.intervals.reduce((s, r) => s + (r.rostered || 0) * 15, 0),
    spanWeeks = (Date.parse(forecast.summary.to) - Date.parse(forecast.summary.from)) / 604800000;
  const baseFte = baseMinutes / (spanWeeks * hours * 60),
    hires = array(input.hires, 'Hiring cohorts', 100);
  return Array.from({
    length: Math.floor(horizon)
  }, (_, week) => {
    const required = baseFte * (1 + growth) ** week,
      existing = unit.config.agents.reduce((s, a) => s + a.regularWeeklyMinutes / (hours * 60), 0) * (1 - attrition) ** week;
    const trained = hires.reduce((s, h) => s + (week >= number(h.week, 'Hire week', 0, 104) + number(h.trainingWeeks, 'Training weeks', 0, 52, 2) ? number(h.count, 'Hires', 0, 10000) : 0), 0);
    return {
      week,
      requiredFte: round(required),
      availableFte: round(existing + trained),
      gapFte: round(existing + trained - required)
    };
  });
}
