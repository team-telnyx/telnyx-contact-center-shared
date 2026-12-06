import { agentScopeSql } from '../authz/scope.mjs';
import { effectiveAgentStatusSql } from '../acd/agent-state.mjs';
import { aggregateTime, parseSpec, fail, REPORT_NOTES } from './spec.mjs';

export async function readAgents(db, scope, spec = { agentIds: [], teamIds: [] }) {
  const values = [], where = agentScopeSql(scope, 'u.id', values);
  where.push(`(EXISTS(SELECT 1 FROM acd_agent_state a WHERE a.agent_id=u.id) OR EXISTS(SELECT 1 FROM cc_agent_status_intervals i WHERE i.user_id=u.id))`);
  if (spec.agentIds.length) { values.push(spec.agentIds); where.push(`u.id=ANY($${values.length}::text[])`); }
  if (spec.teamIds.length) { values.push(spec.teamIds); where.push(`u.agent_groups && $${values.length}::text[]`); }
  const rows = (await db.query(`SELECT u.id,COALESCE(NULLIF(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username,u.id) name,
    COALESCE(u.agent_groups,'{}') team_ids FROM users u WHERE ${where.join(' AND ')} ORDER BY name,u.id LIMIT 1001`, values)).rows;
  if (rows.length > 1000) throw fail('Select a smaller team or agent set (maximum 1,000 agents).', 422);
  if (spec.agentIds.some(id => !rows.some(r => r.id === id))) throw fail('One or more selected agents are unavailable in this scope.', 403);
  return rows;
}
export async function readTeams(db, agents) {
  const ids = [...new Set(agents.flatMap(a => a.team_ids))];
  return (await db.query('SELECT id,name FROM agent_groups WHERE id=ANY($1::text[]) ORDER BY name', [ids])).rows;
}
export async function resolveWindow(db, spec, now = new Date()) {
  const { rows: [r] } = await db.query(`WITH local AS (SELECT ($1::timestamptz AT TIME ZONE $2)::date today), bounds AS (
    SELECT CASE $3 WHEN 'today' THEN today WHEN 'this_week' THEN date_trunc('week',today)::date
      WHEN 'last_week' THEN date_trunc('week',today)::date-7 WHEN 'last_7_days' THEN today-7 ELSE $4::date END start,
    CASE $3 WHEN 'last_week' THEN date_trunc('week',today)::date WHEN 'last_7_days' THEN today ELSE COALESCE(CASE WHEN $3='custom' THEN $5::date END,today+1) END finish FROM local)
    SELECT start::text "fromDate",finish::text "toDateExclusive",start::timestamp AT TIME ZONE $2 AS "from",
    LEAST(finish::timestamp AT TIME ZONE $2,$1::timestamptz) AS "to",finish::timestamp AT TIME ZONE $2 AS "requestedTo" FROM bounds`,
  [now.toISOString(), spec.timezone, spec.period, spec.fromDate || null, spec.toDateExclusive || null]);
  if (!r || !(r.to > r.from) || r.to - r.from > 367 * 86400000) throw fail('Choose a past or current reporting window up to 366 days.');
  return { fromDate: r.fromDate, toDateExclusive: r.toDateExclusive, from: r.from.toISOString(), to: r.to.toISOString(), requestedTo: r.requestedTo.toISOString(), timezone: spec.timezone, asOf: now.toISOString() };
}
export async function withReportingSnapshot(pool, read, {background=false} = {}) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query(background ? "SET LOCAL statement_timeout = '120000ms'" : "SET LOCAL statement_timeout = '15000ms'");
    const result = await read(db);
    await db.query('COMMIT');
    return result;
  } catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
}

export async function readAgentTime(db, spec, scope, now, {background=false} = {}) {
    const recordLimit=background ? 1000000 : 200000, groupLimit=background ? 50000 : 10000;
    const window = await resolveWindow(db, spec, now), agents = await readAgents(db, scope, spec);
    const teams = await readTeams(db, agents);
    if (spec.teamIds.some(id => !teams.some(t => t.id === id))) throw fail('One or more selected teams are unavailable in this scope.', 403);
    const days = (await db.query(`SELECT d::date::text date,GREATEST(d AT TIME ZONE $3,$4::timestamptz) AS "from",
      LEAST((d+interval '1 day') AT TIME ZONE $3,$5::timestamptz) AS "to"
      FROM generate_series($1::date::timestamp,($2::date-1)::timestamp,interval '1 day') d
      WHERE d AT TIME ZONE $3 < $5::timestamptz ORDER BY d`, [window.fromDate, window.toDateExclusive, spec.timezone, window.from, window.to])).rows;
    if ((spec.groupBy === 'agent_day' ? agents.length * days.length : spec.groupBy === 'agent' ? agents.length : days.length) > groupLimit)
      throw fail(background ? 'This report exceeds 50,000 groups. Narrow the selection.' : 'This report exceeds 10,000 groups. Choose fewer agents, a shorter period, or another grouping.', 422);
    const ids = agents.map(a => a.id);
    const intervals = (await db.query(`SELECT user_id,status,status_type,started_at,ended_at,false is_open FROM cc_agent_status_intervals
      WHERE user_id=ANY($1::text[]) AND started_at<$3 AND ended_at>$2
      UNION ALL SELECT a.agent_id,${effectiveAgentStatusSql('a')},CASE WHEN a.workflow_state='idle' THEN COALESCE(s.type,'active') ELSE 'active' END,
      a.status_started_at,$3::timestamptz,true FROM acd_agent_state a LEFT JOIN cc_user_statuses s ON s.id=a.status_id
      WHERE a.agent_id=ANY($1::text[]) AND a.status_started_at<$3 LIMIT $4`, [ids, window.from, window.to, recordLimit+1])).rows;
    if (intervals.length > recordLimit) throw fail('Too many status intervals. Narrow the period or agent selection.', 422);
    const coverage = (await db.query(`SELECT min(started_at) first,max(ended_at) last,count(*)::int intervals
      FROM cc_agent_status_intervals WHERE user_id=ANY($1::text[])`, [ids])).rows[0];
    const result = aggregateTime(agents, intervals, days, spec);
    return { schemaVersion: 1, metricVersion: 'agent-status-time-v1', spec, window, ...result, sourceAgentIds: ids,
      coverage: { ...coverage, first: coverage.first?.toISOString() || null, last: coverage.last?.toISOString() || null, openIntervals: intervals.filter(r => r.is_open).length,
        basis: REPORT_NOTES.basis },
      warnings: [
        ...(result.totals.unknown > 0 ? [REPORT_NOTES.unknown] : []),
        ...(result.overlapSeconds > 0 ? [REPORT_NOTES.overlap] : []),
        ...(spec.teamIds.length ? [REPORT_NOTES.teams] : []),
        REPORT_NOTES.busy,
      ] };
}
export async function executeAgentTime(pool, input, scope, now = new Date()) {
  return withReportingSnapshot(pool, db => readAgentTime(db, parseSpec(input), scope, now));
}
