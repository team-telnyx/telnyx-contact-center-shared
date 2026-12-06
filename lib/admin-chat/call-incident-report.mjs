import { distribution, milliseconds, pages } from './incident-cohorts.mjs';

const badCauses = new Set([
  'USER_BUSY',
  'NO_USER_RESPONSE',
  'NO_ANSWER',
  'CALL_REJECTED',
  'UNALLOCATED_NUMBER',
  'INVALID_NUMBER_FORMAT',
  'DESTINATION_OUT_OF_ORDER',
  'NETWORK_OUT_OF_ORDER',
  'NORMAL_TEMPORARY_FAILURE',
  'RECOVERY_ON_TIMER_EXPIRE',
  'NORMAL_CIRCUIT_CONGESTION',
  'SUBSCRIBER_ABSENT',
  'ORIGINATOR_CANCEL',
]);
const cleanPhone = (v) => String(v ?? '').replace(/^\+/, '');
const inRange = (v, a) => Date.parse(v) >= Date.parse(a.from) && Date.parse(v) < Date.parse(a.to);
const truthy = (v) => v === true || v === 'true' || v === 'Y' || v === 1;
const sipFailure = (v) => /^[4-6]\d\d$/.test(String(v));
function group(values) {
  const counts = new Map();
  for (const v of values) counts.set(v ?? 'unknown', (counts.get(v ?? 'unknown') || 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .map(([value, count]) => ({ value, count }));
}

async function carrierRecords(read, type, a, context) {
  const rows = new Map();
  // Fetch either side of the number independently. A loopback appears only once per source.
  for (const end of a.number ? ['cli', 'cld'] : [null]) {
    const query = {
      'filter[record_type]': type,
      'filter[started_at][gte]': a.from,
      'filter[started_at][lt]': a.to,
      sort: 'started_at',
    };
    if (end) query['filter[' + end + ']'] = a.number;
    for await (const batch of pages(read, '/detail_records', query, context))
      for (const r of batch) {
        if (!inRange(r.started_at, a) || (end && cleanPhone(r[end]) !== cleanPhone(a.number))) continue;
        if (r.record_type && r.record_type !== type) throw Error('Unexpected CDR record type');
        if (!r.id && !r.uuid) throw Error('Missing CDR identity');
        rows.set(r.id || r.uuid, r);
      }
  }
  return [...rows.values()];
}
export async function callIncidentReport(db, read, a, context = {}) {
  const [control, sip, local] = await Promise.all([
    carrierRecords(read, 'call-control', a, context),
    carrierRecords(read, 'sip-trunking', a, context),
    db.query(
      `SELECT w.id,w.provider_session_id,w.state,w.terminal_reason,w.created_at,
      EXISTS(SELECT 1 FROM acd_segments s WHERE s.work_item_id=w.id AND s.kind='queue_wait') AS queued,
      EXISTS(SELECT 1 FROM acd_segments s WHERE s.work_item_id=w.id AND s.kind='agent' AND s.answered_at IS NOT NULL AND s.agent_id IS NOT NULL) AS agent_answered
      FROM acd_work_items w WHERE w.channel='voice' AND w.created_at >= $1 AND w.created_at < $2
      AND ($3::text IS NULL OR ltrim(w.cc_address,'+')=$3 OR ltrim(w.customer_address,'+')=$3)`,
      [a.from, a.to, a.number ? cleanPhone(a.number) : null],
    ),
  ]);
  const sessions = new Map();
  function add(key) {
    if (!sessions.has(key)) sessions.set(key, { control: [], sip: [], work: [] });
    return sessions.get(key);
  }
  let unlinkedCdrs = 0;
  for (const [type, rows] of [
    ['control', control],
    ['sip', sip],
  ])
    for (const r of rows) {
      if (!r.telnyx_session_id) {
        unlinkedCdrs++;
        continue;
      }
      add(r.telnyx_session_id)[type].push(r);
    }
  for (const w of local.rows) add(w.provider_session_id || 'work/' + w.id).work.push(w);
  const stats = {
    sessionsWithId: 0,
    localWorkWithoutSession: 0,
    incidentSessions: 0,
    incidentWithoutObservedAnswer: 0,
    failedLegWithConnectedCall: 0,
    abandonedInQueue: 0,
    observedConnection: 0,
    unknown: 0,
  };
  const failures = [],
    setup = [],
    buckets = { lastStage: [], sipStatus: [], hangupCause: [], route: [], country: [], utcHour: [] };
  for (const [key, facts] of sessions) {
    const cdr = [...facts.sip, ...facts.control].sort(
      (l, r) => Date.parse(l.started_at) - Date.parse(r.started_at),
    );
    const human = facts.work.some((w) => w.agent_answered),
      queued = facts.work.some((w) => w.queued);
    const connected =
      human || cdr.some((r) => truthy(r.connected) || Number.isFinite(Date.parse(r.answered_at)));
    const abandoned = facts.work.some((w) => w.state === 'abandoned');
    const bad = cdr.filter(
      (r) =>
        sipFailure(r.sip_invite_failure_status) ||
        badCauses.has(r.hangup_cause) ||
        (r.telnyx_error_code && !['0', 'none'].includes(String(r.telnyx_error_code).toLowerCase())),
    );
    const failed = bad.length > 0 || abandoned || facts.work.some((w) => w.state === 'failed');
    if (key.startsWith('work/')) stats.localWorkWithoutSession++;
    else stats.sessionsWithId++;
    if (connected) stats.observedConnection++;
    const start = cdr[0]?.started_at || facts.work[0]?.created_at;
    const answered = cdr
      .map((r) => r.answered_at)
      .filter((t) => Number.isFinite(Date.parse(t)))
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    const elapsed = milliseconds(start, answered);
    if (elapsed != null) setup.push(elapsed);
    if (!failed) {
      if (!connected) stats.unknown++;
      continue;
    }
    const field = bad[0] || cdr[0] || {};
    const stage = human
      ? 'agent_answered'
      : queued
        ? 'in_queue'
        : connected
          ? 'carrier_connected'
          : bad.length
            ? 'carrier_attempt'
            : 'contact_center';
    const hour = new Date(start).getUTCHours();
    stats.incidentSessions++;
    if (abandoned) stats.abandonedInQueue++;
    if (!connected) stats.incidentWithoutObservedAnswer++;
    else if (bad.length) stats.failedLegWithConnectedCall++;
    const reason = field.hangup_cause || facts.work.find((w) => w.terminal_reason)?.terminal_reason;
    const dimensions = {
      lastStage: stage,
      sipStatus: field.sip_invite_failure_status || null,
      hangupCause: reason,
      route: field.route || field.connection_name || field.connection_id,
      country: field.country_iso || field.country_code,
      utcHour: hour,
    };
    for (const [name, value] of Object.entries(dimensions)) buckets[name].push(value);
    failures.push({ sessionOrWorkId: key, ...dimensions, connected, abandoned, startedAt: start });
  }
  failures.sort(
    (a, b) =>
      Date.parse(b.startedAt) - Date.parse(a.startedAt) || a.sessionOrWorkId.localeCompare(b.sessionOrWorkId),
  );
  const offset = a.offset || 0,
    total = sessions.size;
  return {
    from: a.from,
    to: a.to,
    number: a.number,
    unit: 'Distinct Telnyx sessions plus local work without a session ID. An incident includes any explicit failed leg or local abandonment/failure.',
    observed: total,
    ...stats,
    incidentRate: total ? stats.incidentSessions / total : null,
    setupLatency: distribution(setup),
    evidence: {
      callControlRecords: control.length,
      sipRecords: sip.length,
      localWorkItems: local.rows.length,
      excludedRecordsWithoutSessionId: unlinkedCdrs,
    },
    by: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, group(v)])),
    incidents: failures.slice(offset, offset + 25),
    nextOffset: offset + 25 < failures.length ? offset + 25 : null,
  };
}
