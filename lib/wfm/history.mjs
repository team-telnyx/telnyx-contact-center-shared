import Papa from 'papaparse';
import { aligned, fail, hash, instant, number, range, STEP, WfmError, zone } from './domain.mjs';
export const HISTORY_COLUMNS = ['interval_start_utc', 'interval_seconds', 'group_id', 'source_queue_key', 'channel', 'direction', 'offered_count', 'handled_count', 'total_handle_seconds', 'handle_time_basis', 'active_effort_seconds', 'backlog_open_count'];
export const GENESYS_MAPPING = {
  'Interval Start UTC Date': 'interval_start_utc',
  'Queue': 'source_queue_key',
  'Media Type': 'channel',
  'Offered': 'offered_count',
  'Interactions Handled': 'handled_count',
  'Total Handle Time': 'total_handle_seconds'
};
const optional = (v, label) => v == null || v === '' ? null : number(v, label);
export function validateHistory({
  csv,
  rows,
  mapping = {},
  metadata = {},
  kind = 'history'
}, unit, now = new Date()) {
  if (!['history', 'forecast'].includes(kind)) fail('Dataset kind must be history or forecast.');
  if (metadata.handleUnits && !['seconds', 'minutes'].includes(metadata.handleUnits)) fail('Duration units must be seconds or minutes.');
  if (metadata.sourceTimezone) zone(metadata.sourceTimezone);
  if (csv != null) {
    if (typeof csv !== 'string' || Buffer.byteLength(csv) > 8 * 1024 * 1024) fail('CSV exceeds the 8 MiB limit.', 'payload_too_large', 413);
    const parsed = Papa.parse(csv.replace(/^\uFEFF/, ''), {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: h => h.trim()
    });
    if (parsed.errors.length) fail('CSV parsing failed.', 'invalid_csv', 400, {
      errors: parsed.errors.slice(0, 30).map(e => ({
        row: e.row,
        message: e.message
      }))
    });
    rows = parsed.data;
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 100000) fail('Provide between 1 and 100000 interval rows.');
  const targets = Object.values(mapping).filter(v => v && v !== '__ignore');
  if (new Set(targets).size !== targets.length) fail('Map each target column only once.');
  const errors = [],
    warnings = [],
    facts = [],
    seen = new Set();
  for (const [index, source] of rows.entries()) {
    try {
      if (!source || typeof source !== 'object' || Array.isArray(source)) fail('Each interval must be an object.');
      const row = Object.fromEntries(Object.entries(source).filter(([key]) => mapping[key] !== '__ignore').map(([key, value]) => [mapping[key] || key, value]));
      const at = aligned(row.interval_start_utc);
      if (kind === 'history' && Date.parse(at) + STEP > now.getTime()) fail('History must contain complete past intervals.');
      if (Number(row.interval_seconds || 900) !== 900) fail('Only 15-minute observations are accepted; aggregate smaller intervals before import.');
      const mappedGroup = row.group_id ? metadata.groupMap?.[row.group_id] || row.group_id : metadata.defaultGroupId;
      const candidates = unit.config.groups.filter(g => mappedGroup ? g.id === mappedGroup : g.queueId === (metadata.queueMap?.[row.source_queue_key] || row.source_queue_key) && g.channel === (metadata.channelMap?.[row.channel] || String(row.channel || '').toLowerCase()) && g.direction === (row.direction || 'inbound'));
      if (candidates.length !== 1) fail('Map this row to exactly one workload group, including its skills and language.');
      if (mappedGroup && row.channel && (metadata.channelMap?.[row.channel] || String(row.channel).toLowerCase()) !== candidates[0].channel) fail('The mapped workload group uses a different channel.');
      const group = candidates[0],
        key = group.id + '|' + at;
      if (seen.has(key)) fail('Duplicate group and interval.');
      seen.add(key);
      const offered = optional(row.offered_count, 'Offered'),
        handled = optional(row.handled_count, 'Handled');
      const factor = metadata.handleUnits === 'minutes' ? 60 : 1;
      let handle = optional(row.total_handle_seconds, 'Handling time');
      if (handle != null) handle *= factor;
      if (handle == null && row.aht_seconds != null && row.aht_seconds !== '') {
        if (handled == null) fail('AHT requires a handled denominator.');
        handle = number(row.aht_seconds, 'AHT') * handled * factor;
      }
      const basis = row.handle_time_basis || metadata.handleTimeBasis || 'interaction_elapsed';
      if (!['interaction_elapsed', 'active_effort'].includes(basis)) fail('Unknown handling-time basis.');
      let effort = optional(row.active_effort_seconds, 'Active effort');
      if (effort != null) effort *= factor;
      if (effort == null && basis === 'active_effort') effort = handle;
      if (handled === 0 && ((handle || 0) > 0 || (effort || 0) > 0)) fail('Positive handling time requires a matching handled count.');
      if ((handle != null || effort != null) && handled == null) fail('Handling metrics require their handled count.');
      const serviceMetrics = Object.fromEntries(['answered', 'abandoned', 'failed', 'withinTarget', 'unresolved'].map(key => [key, optional(row['service_' + key], 'Service ' + key)]));
      const flags = [];
      if (offered == null) flags.push('missing_volume');
      if (!['voice', 'video'].includes(group.channel) && effort == null) flags.push('missing_active_effort');
      if (handled == null || handle == null) flags.push('missing_handling');
      facts.push({
        groupId: group.id,
        at,
        offered,
        handled,
        handleSeconds: handle,
        effortSeconds: effort,
        backlog: optional(row.backlog_open_count, 'Backlog'),
        serviceMetrics,
        flags
      });
    } catch (e) {
      if (!(e instanceof WfmError)) throw e;
      errors.push({
        row: index + 2,
        message: e.message
      });
    }
  }
  const groups = {};
  for (const f of facts) {
    const x = groups[f.groupId] ||= {
      rows: 0,
      observed: 0,
      missingEffort: 0,
      from: f.at,
      to: f.at
    };
    x.rows++;
    if (f.offered != null) x.observed++;
    if (f.flags.includes('missing_active_effort')) x.missingEffort++;
    if (f.at < x.from) x.from = f.at;
    if (f.at > x.to) x.to = f.at;
  }
  for (const [id, g] of Object.entries(groups)) {
    const expected = (Date.parse(g.to) - Date.parse(g.from)) / STEP + 1;
    g.missingIntervals = expected - g.rows;
    if (g.missingIntervals) warnings.push({
      groupId: id,
      code: 'missing_intervals',
      count: g.missingIntervals
    });
    if (g.missingEffort) warnings.push({
      groupId: id,
      code: 'missing_active_effort',
      count: g.missingEffort
    });
  }
  return {
    facts,
    checksum: hash({
      facts: [...facts].sort((a, b) => a.groupId.localeCompare(b.groupId) || a.at.localeCompare(b.at)),
      metadata,
      kind
    }),
    validation: {
      valid: errors.length === 0,
      rows: rows.length,
      accepted: facts.length,
      rejected: errors.length,
      errors: errors.slice(0, 100),
      warnings,
      groups
    },
    metadata: {
      ...metadata,
      intervalSeconds: 900,
      sourceTimezone: metadata.sourceTimezone || 'UTC',
      accounting: 'arrival time for offered; completion time for handled; missing stays null'
    }
  };
}
export function sampleRows(unit, {
  weeks = Math.max(1, Math.min(8, Math.floor(100000 / (672 * Math.max(1, unit.config.groups.length))))),
  end = new Date()
} = {}) {
  const stop = Math.floor(end.getTime() / 86400000) * 86400000,
    start = stop - weeks * 7 * 86400000,
    rows = [HISTORY_COLUMNS];
  for (let at = start; at < stop; at += STEP) {
    const d = new Date(at),
      minute = d.getUTCHours() * 60 + d.getUTCMinutes();
    for (const [i, g] of unit.config.groups.entries()) {
      const open = d.getUTCDay() > 0 && d.getUTCDay() < 6 && minute >= 480 && minute < 1080;
      const offered = open ? Math.round((8 + i * 3) * (1 + Math.sin((minute - 480) / 600 * Math.PI))) : 0;
      const handled = offered;
      const effort = ['voice', 'video'].includes(g.channel) ? 300 : 120;
      rows.push([d.toISOString(), 900, g.id, g.queueId, g.channel, g.direction, offered, handled, handled * effort, 'active_effort', handled * effort, 0]);
    }
  }
  return rows.slice(1).map(row => Object.fromEntries(HISTORY_COLUMNS.map((key, i) => [key, row[i]])));
}
export function sampleCsv(unit, options) {
  return Papa.unparse(sampleRows(unit, options));
}

// Both legs of a transfer remain represented: demand is counted per queue visit,
// handling on the completing agent segment. ACD segments do not measure digital focus.
export async function nativeHistory(db, unit, input) {
  const {
    from,
    to
  } = range(input.from, input.to, 366);
  if (Date.parse(to) > Date.now()) fail('Native history must end in the past.');
  if ((Date.parse(to) - Date.parse(from)) / STEP * unit.config.groups.length > 100000) fail('Narrow the date range or workload groups to 100000 intervals.');
  const out = [];
  const checked = new Set();
  for (const g of unit.config.groups) {
    const candidates = unit.config.groups.filter(x => x.queueId === g.queueId && x.channel === g.channel && x.direction === g.direction);
    const route = g.queueId + '|' + g.channel + '|' + g.direction;
    if (!checked.has(route)) {
      const combinations = (await db.query(`SELECT r.skills,r.language,count(*)::int segments FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id LEFT JOIN wfm_segment_routes r ON r.segment_id=s.id
        WHERE s.queue_id=$3 AND w.channel=$4 AND w.direction=$5 AND ((s.kind='queue_wait' AND s.started_at < $2 AND (s.started_at >= $1 OR s.ended_at >= $1 OR s.ended_at IS NULL)) OR (s.kind='agent' AND COALESCE(s.wrapup_ended_at,s.ended_at)>=$1 AND COALESCE(s.wrapup_ended_at,s.ended_at)<$2)) GROUP BY r.skills,r.language`, [from, to, g.queueId, g.channel, g.direction])).rows;
      const legacyQueueAggregate = candidates.length === 1 && !Object.keys(g.skills).length && !g.language;
      const unmapped = combinations.filter(r => r.skills == null ? !legacyQueueAggregate : candidates.filter(c => hash(c.skills) === hash(r.skills) && c.language === r.language).length !== 1);
      if (unmapped.length) fail('Some queue visits lack a unique historical skill/language mapping. Use a queue-level group or import externally grouped history for older visits.', 'unmapped_native_routes', 409, {
        queueId: g.queueId,
        unmapped
      });
      checked.add(route);
    }
    const predicate = candidates.length === 1 && !Object.keys(g.skills).length && !g.language
      ? '(r.skills=$6::jsonb AND r.language=$7 OR r.segment_id IS NULL)'
      : '(r.skills=$6::jsonb AND r.language=$7)';
    const data = await db.query(`WITH traffic AS (
      SELECT s.started_at AS at, 1 AS offered, 0 AS handled, 0::float8 AS seconds
      FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id LEFT JOIN wfm_segment_routes r ON r.segment_id=s.id
      WHERE s.kind='queue_wait' AND s.queue_id=$3 AND w.channel=$4 AND w.direction=$5 AND s.started_at >= $1 AND s.started_at < $2
        AND ${predicate}
      UNION ALL
      SELECT COALESCE(s.wrapup_ended_at,s.ended_at),0,1,
        GREATEST(0,EXTRACT(EPOCH FROM (COALESCE(s.wrapup_ended_at,s.ended_at)-s.answered_at)))::float8
      FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id LEFT JOIN wfm_segment_routes r ON r.segment_id=s.id
      WHERE s.kind='agent' AND s.queue_id=$3 AND w.channel=$4 AND w.direction=$5 AND s.answered_at IS NOT NULL
        AND COALESCE(s.wrapup_ended_at,s.ended_at)>=$1 AND COALESCE(s.wrapup_ended_at,s.ended_at)<$2
        AND ${predicate}
    ) SELECT date_bin(interval '15 minutes',at,timestamptz '2000-01-01') AS at,
      SUM(offered)::float8 offered,SUM(handled)::float8 handled,SUM(seconds)::float8 seconds FROM traffic GROUP BY 1`, [from, to, g.queueId, g.channel, g.direction, JSON.stringify(g.skills), g.language]);
    const service = (await db.query(`WITH visits AS (
      SELECT s.started_at,s.ended_at,s.outcome,COALESCE(s.answered_at,s.ended_at) answered_at
      FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id LEFT JOIN wfm_segment_routes r ON r.segment_id=s.id
      WHERE s.kind='queue_wait' AND s.queue_id=$3 AND w.channel=$4 AND w.direction=$5 AND s.started_at<$2 AND ${predicate}
    ), cohorts AS (
      SELECT date_bin(interval '15 minutes',started_at,timestamptz '2000-01-01') at,
        count(*) FILTER(WHERE outcome='answered' AND ended_at<=$2)::int answered,
        count(*) FILTER(WHERE outcome='abandoned' AND ended_at<=$2)::int abandoned,
        count(*) FILTER(WHERE outcome='failed' AND ended_at<=$2)::int failed,
        count(*) FILTER(WHERE outcome='answered' AND ended_at<=$2 AND EXTRACT(EPOCH FROM(answered_at-started_at))<=$8)::int within_target,
        count(*) FILTER(WHERE ended_at IS NULL OR ended_at>$2 OR outcome IS NULL)::int unresolved
      FROM visits WHERE started_at>=$1 GROUP BY 1
    ) SELECT b.at,c.answered,c.abandoned,c.failed,c.within_target,c.unresolved,
      (SELECT count(*)::int FROM visits v WHERE v.started_at<b.at+interval '15 minutes' AND (v.ended_at IS NULL OR v.ended_at>b.at+interval '15 minutes')) backlog
      FROM generate_series($1::timestamptz,$2::timestamptz-interval '15 minutes',interval '15 minutes') b(at) LEFT JOIN cohorts c USING(at)`, [from, to, g.queueId, g.channel, g.direction, JSON.stringify(g.skills), g.language, g.mode === 'deferred' ? g.deadlineMinutes * 60 : g.answerSeconds])).rows;
    const serviceIndex = new Map(service.map(r => [new Date(r.at).toISOString(), r]));
    const index = new Map(data.rows.map(r => [new Date(r.at).toISOString(), r]));
    for (let t = Date.parse(aligned(from)); t < Date.parse(aligned(to)); t += STEP) {
      const at = new Date(t).toISOString(),
        r = index.get(at),
        metrics = serviceIndex.get(at);
      out.push({
        interval_start_utc: at,
        interval_seconds: 900,
        group_id: g.id,
        offered_count: r?.offered || 0,
        handled_count: r?.handled || 0,
        total_handle_seconds: r?.seconds || 0,
        handle_time_basis: 'interaction_elapsed',
        active_effort_seconds: ['voice', 'video'].includes(g.channel) ? r?.seconds || 0 : '',
        backlog_open_count: metrics?.backlog || 0,
        service_answered: metrics?.answered || 0,
        service_abandoned: metrics?.abandoned || 0,
        service_failed: metrics?.failed || 0,
        service_withinTarget: metrics?.within_target || 0,
        service_unresolved: metrics?.unresolved || 0
      });
    }
  }
  return validateHistory({
    rows: out,
    metadata: {
      source: 'native',
      from,
      to,
      effortEvidence: 'Voice/video segment duration only; digital active effort unavailable',
      serviceDefinition: 'Arrival cohort outcomes known at extraction end; withinTarget means human answer within the group threshold. Backlog is waiting queue visits at interval end, excluding active work.'
    }
  }, unit);
}
export function mergeFacts(datasets, rules = []) {
  if (!Array.isArray(rules) || rules.length > 1000) fail('Use at most 1000 source-precedence ranges.');
  rules = rules.map(r => {
    const from = instant(r.from),
      to = instant(r.to);
    if (from >= to || !datasets.some(d => d.id === r.datasetId && d.facts.some(f => f.groupId === r.groupId))) fail('Source precedence must reference a group present in the selected dataset and a positive range.');
    return {
      ...r,
      from,
      to
    };
  });
  for (const [i, a] of rules.entries()) if (rules.slice(i + 1).some(b => a.groupId === b.groupId && a.from < b.to && b.from < a.to)) fail('Source-precedence ranges for a workload group must not overlap.');
  const chosen = new Map(),
    overlaps = [];
  for (const dataset of datasets) {
    for (const f of dataset.facts) {
      const rule = rules.find(r => r.groupId === f.groupId && f.at >= r.from && f.at < r.to);
      if (rule && rule.datasetId !== dataset.id) continue;
      const key = f.groupId + '|' + f.at;
      if (chosen.has(key)) overlaps.push(key);else chosen.set(key, {
        ...f,
        datasetId: dataset.id
      });
    }
  }
  if (overlaps.length) fail('History sources overlap. Define explicit source ownership for these intervals.', 'source_overlap', 409, {
    overlaps: overlaps.slice(0, 20)
  });
  return [...chosen.values()].sort((a, b) => a.at.localeCompare(b.at) || a.groupId.localeCompare(b.groupId));
}
