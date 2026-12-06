import { aligned, fail, hash, localParts, number, range, STEP } from './domain.mjs';
import { accuracy, capacityScenarios } from './forecast.mjs';
import { nativeHistory } from './history.mjs';
import { readForecast, readUnit, readSimulation, serialize } from './store.mjs';
const iso = value => new Date(value).toISOString();
export function adherence(activities, actuals, mapping, {
  graceSeconds = 60,
  now = Date.now()
} = {}) {
  const rows = activities.map(a => {
    const start = Date.parse(a.starts_at),
      end = Math.min(Date.parse(a.ends_at), now),
      duration = Math.max(0, (end - start) / 1000),
      allowed = mapping[a.activity] || [];
    const relevant = actuals.filter(r => r.user_id === a.agent_id && Date.parse(r.started_at) < end && Date.parse(r.ended_at) > start);
    // Sweep boundaries so overlapping status records never inflate observed time.
    const points = [...new Set([start, end, ...relevant.flatMap(r => [Math.max(start, Date.parse(r.started_at)), Math.min(end, Date.parse(r.ended_at))])])].sort((a, b) => a - b);
    let observed = 0,
      matched = 0;
    const mismatches = [];
    for (let i = 1; i < points.length; i++) {
      const seconds = (points[i] - points[i - 1]) / 1000,
        cover = relevant.filter(r => Date.parse(r.started_at) <= points[i - 1] && Date.parse(r.ended_at) >= points[i]);
      if (!cover.length) continue;
      observed += seconds;
      if (cover.some(r => allowed.map(v => v.toLowerCase()).includes(String(r.status).toLowerCase()))) matched += seconds;else mismatches.push({
        from: iso(points[i - 1]),
        to: iso(points[i])
      });
    }
    const mismatch = Math.max(0, observed - matched),
      outOfAdherence = mismatch > graceSeconds ? mismatch : 0;
    return {
      agentId: a.agent_id,
      activity: a.activity,
      from: iso(a.starts_at),
      to: iso(a.ends_at),
      scheduledSeconds: duration,
      observedSeconds: observed,
      unknownSeconds: Math.max(0, duration - observed),
      outOfAdherenceSeconds: allowed.length ? outOfAdherence : null,
      adherence: allowed.length && observed ? 100 * (observed - outOfAdherence) / observed : null,
      mapped: allowed.length > 0,
      mismatches
    };
  });
  const totals = rows.reduce((a, r) => ({
    scheduledSeconds: a.scheduledSeconds + r.scheduledSeconds,
    observedSeconds: a.observedSeconds + r.observedSeconds,
    unknownSeconds: a.unknownSeconds + r.unknownSeconds,
    outOfAdherenceSeconds: a.outOfAdherenceSeconds + (r.outOfAdherenceSeconds || 0)
  }), {
    scheduledSeconds: 0,
    observedSeconds: 0,
    unknownSeconds: 0,
    outOfAdherenceSeconds: 0
  });
  return {
    rows,
    totals,
    definition: 'Observed status against published activities; missing telemetry stays unknown. Grace applies per activity. Explanations do not rewrite telemetry.'
  };
}
export function laborSummary(activities, actuals, unit, period, now = Date.now()) {
  const stop = Math.min(Date.parse(period.to), now),
    start = Date.parse(period.from),
    states = unit.config.activityStates.on_queue.map(s => s.toLowerCase()),
    fromLocal = localParts(period.from, unit.timezone),
    toLocal = localParts(period.to, unit.timezone);
  const weeks = new Map();
  for (const activity of activities.filter(a => a.data.paid)) for (let t = Date.parse(activity.starts_at); t < Date.parse(activity.ends_at);) {
    const next = Math.min(t + 900000, Date.parse(activity.ends_at)),
      local = localParts(t, unit.timezone),
      monday = new Date(Date.parse(local.date + 'T00:00:00Z') - local.weekday * 86400000).toISOString().slice(0, 10),
      key = activity.agent_id + '|' + monday;
    if (!weeks.has(key)) weeks.set(key, {
      agentId: activity.agent_id,
      week: monday,
      plannedPaidMinutes: 0
    });
    weeks.get(key).plannedPaidMinutes += (next - t) / 60000;
    t = next;
  }
  const overtime = [...weeks.values()].map(row => {
    const end = new Date(Date.parse(row.week + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10),
      complete = (fromLocal.date < row.week || fromLocal.date === row.week && fromLocal.minute === 0) && toLocal.date >= end,
      contract = unit.config.agents.find(a => a.id === row.agentId)?.regularWeeklyMinutes;
    return {
      ...row,
      contractMinutes: contract ?? null,
      completeWeek: complete,
      plannedOvertimeMinutes: complete && contract != null ? Math.max(0, row.plannedPaidMinutes - contract) : null
    };
  });
  const conformance = unit.config.agents.map(agent => {
    const scheduled = activities.filter(a => a.agent_id === agent.id && a.activity === 'on_queue').reduce((sum, a) => sum + Math.max(0, Math.min(Date.parse(a.ends_at), stop) - Math.max(Date.parse(a.starts_at), start)) / 60000, 0);
    const intervals = actuals.filter(a => a.user_id === agent.id && states.includes(String(a.status).toLowerCase())).map(a => [Math.max(start, Date.parse(a.started_at)), Math.min(stop, Date.parse(a.ended_at))]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    let end = -Infinity,
      seconds = 0;
    for (const [a, b] of intervals) {
      seconds += Math.max(0, b - Math.max(a, end)) / 1000;
      end = Math.max(end, b);
    }
    return {
      agentId: agent.id,
      scheduledOnQueueMinutes: scheduled,
      observedOnQueueMinutes: seconds / 60,
      conformance: scheduled ? 100 * seconds / (scheduled * 60) : null
    };
  });
  return {
    conformance,
    overtime,
    definition: 'Conformance compares observed on-queue status duration anywhere in the elapsed range with scheduled on-queue duration. It is not payroll attendance. Planned overtime is calculated only for complete local weeks above contractual paid minutes; partial weeks remain unknown.'
  };
}
export function createAnalytics(store) {
  const db = store.pool;
  return {
    async overview(unitId, scope) {
      const unit = await readUnit(db, unitId, scope);
      const row = (await db.query(`SELECT
    (SELECT count(*)::int FROM wfm_datasets WHERE unit_id=$1 AND status='committed') datasets,
    (SELECT count(*)::int FROM wfm_forecasts WHERE unit_id=$1) forecasts,
    (SELECT count(*)::int FROM wfm_forecasts WHERE unit_id=$1 AND status='approved') approved_forecasts,
    (SELECT count(*)::int FROM wfm_schedules WHERE unit_id=$1) schedules,
    (SELECT count(*)::int FROM wfm_schedules WHERE unit_id=$1 AND published_revision>0) published,
    (SELECT count(*)::int FROM wfm_requests WHERE unit_id=$1 AND status='pending') pending_requests,
    (SELECT count(*)::int FROM wfm_jobs WHERE unit_id=$1 AND status IN ('queued','running')) pending_jobs`, [unitId])).rows[0];
      return {
        ...row,
        agents: unit.config.agents.length,
        groups: unit.config.groups.length,
        sandbox: unit.config.sandbox,
        latestForecast: serialize((await db.query('SELECT id,name,status,summary,created_at FROM wfm_forecasts WHERE unit_id=$1 ORDER BY created_at DESC,summary->>\'to\' DESC,id DESC LIMIT 1', [unitId])).rows[0]),
        latestSchedule: serialize((await db.query('SELECT id,name,from_at,to_at,published_revision,updated_at FROM wfm_schedules WHERE unit_id=$1 ORDER BY updated_at DESC,to_at DESC,published_revision DESC,id DESC LIMIT 1', [unitId])).rows[0])
      };
    },
    async intraday(unitId, input, scope) {
      const unit = await readUnit(db, unitId, scope),
        period = range(aligned(input.from), aligned(input.to), 7),
        forecast = input.forecastId ? await readForecast(db, input.forecastId, unitId) : null;
      const simulation = await readSimulation(db, unit);
      const completeTo = new Date(Math.min(Date.parse(period.to), Math.floor(Date.now() / STEP) * STEP)).toISOString();
      const actual = simulation ? { facts: (simulation.facts || []).filter(f => f.at >= period.from && f.at < completeTo) } : completeTo > period.from ? await nativeHistory(db, unit, {
        from: period.from,
        to: completeTo
      }) : {
        facts: []
      };
      const supplied = simulation ? simulation.activities.filter(a => a.activity === 'on_queue' && a.starts_at < period.to && a.ends_at > period.from) : (await db.query("SELECT group_id,starts_at,ends_at FROM wfm_agent_calendar WHERE unit_id=$1 AND activity='on_queue' AND starts_at<$3 AND ends_at>$2", [unitId, period.from, period.to])).rows;
      const actualMap = new Map(actual.facts.map(f => [f.groupId + '|' + f.at, f]));
      const intervals = (forecast?.intervals || actual.facts.map(f => ({
        at: f.at,
        groupId: f.groupId
      }))).filter(f => f.at >= period.from && f.at < period.to).map(f => {
        const a = actualMap.get(f.groupId + '|' + f.at);
        return {
          at: f.at,
          groupId: f.groupId,
          forecast: f.offered ?? null,
          actual: a?.offered ?? null,
          required: f.rostered ?? null,
          scheduled: supplied.filter(s => s.group_id === f.groupId && iso(s.starts_at) <= f.at && iso(s.ends_at) > f.at).length,
          complete: f.at < completeTo,
          backlog: a?.backlog ?? null,
          service: a?.serviceMetrics ?? null
        };
      });
      const pairs = intervals.filter(r => r.actual != null && r.forecast != null).map(r => ({
        actual: r.actual,
        predicted: r.forecast
      }));
      const actualTotal = pairs.reduce((s, r) => s + r.actual, 0),
        planned = pairs.reduce((s, r) => s + r.predicted, 0),
        factor = planned ? Math.max(0.5, Math.min(2, actualTotal / planned)) : null;
      return {
        intervals,
        accuracy: accuracy(pairs),
        completeTo,
        reforecastSuggestion: factor == null ? null : {
          factor,
          reason: 'Observed-to-forecast volume ratio; review before applying to a new forecast scenario.'
        },
        freshness: new Date().toISOString(),
        source: simulation ? 'Simulated development traffic and sandbox schedule coverage' : unit.config.sandbox ? 'Native actuals are not synthetic demo traffic' : 'Native ACD queue visits and completed segments'
      };
    },
    async report(unitId, input, scope) {
      const unit = await readUnit(db, unitId, scope),
        period = range(input.from, input.to, 31),
        graceSeconds = number(input.graceSeconds, 'Grace seconds', 0, 900, 60);
      const simulation = await readSimulation(db, unit);
      const activities = (simulation ? simulation.activities.filter(a => a.starts_at < period.to && a.ends_at > period.from) : (await db.query('SELECT * FROM wfm_agent_calendar WHERE unit_id=$1 AND starts_at<$3 AND ends_at>$2', [unitId, period.from, period.to])).rows).map(serialize).map(a => ({
        ...a,
        starts_at: a.starts_at < period.from ? period.from : a.starts_at,
        ends_at: a.ends_at > period.to ? period.to : a.ends_at
      }));
      const agentIds = unit.config.agents.map(a => a.id),
        actuals = simulation ? simulation.statuses.filter(a => a.started_at < period.to && a.ended_at > period.from) : (await db.query('SELECT user_id,status,started_at,ended_at FROM cc_agent_status_intervals WHERE user_id=ANY($1) AND started_at<$3 AND ended_at>$2', [agentIds, period.from, period.to])).rows;
      const live = simulation ? [] : (await db.query('SELECT agent_id,manual_status,status_started_at,presence,workflow_state FROM acd_agent_state WHERE agent_id=ANY($1)', [agentIds])).rows;
      const now = Date.now();
      for (const s of live) if (Date.parse(s.status_started_at) < now) actuals.push({
        user_id: s.agent_id,
        status: s.presence === 'offline' ? 'offline' : s.workflow_state === 'handling' ? 'busy' : s.workflow_state === 'wrapup' ? 'wrap-up' : s.manual_status,
        started_at: s.status_started_at,
        ended_at: new Date(now)
      });
      const adherenceResult = adherence(activities, actuals, unit.config.activityStates, {
        graceSeconds,
        now
      });
      const explanations = (await db.query("SELECT id,agent_id,data,decision FROM wfm_requests WHERE unit_id=$1 AND kind='explanation' AND status='approved' AND data->>'from'<$3 AND data->>'to'>$2", [unitId, period.from, period.to])).rows;
      for (const row of adherenceResult.rows) {
        const intervals = [];
        for (const gap of row.mismatches) for (const explanation of explanations.filter(e => e.agent_id === row.agentId && e.data.activity === row.activity)) {
          const start = Math.max(Date.parse(gap.from), Date.parse(explanation.data.from)),
            end = Math.min(Date.parse(gap.to), Date.parse(explanation.data.to));
          if (end > start) intervals.push([start, end]);
        }
        intervals.sort((a, b) => a[0] - b[0]);
        let end = -Infinity,
          excused = 0;
        for (const [a, b] of intervals) {
          excused += Math.max(0, b - Math.max(a, end)) / 1000;
          end = Math.max(end, b);
        }
        row.excusedSeconds = Math.min(row.outOfAdherenceSeconds || 0, excused);
        row.adjustedAdherence = row.mapped && row.observedSeconds ? 100 * (row.observedSeconds - (row.outOfAdherenceSeconds - row.excusedSeconds)) / row.observedSeconds : null;
      }
      const paid = activities.filter(a => a.data.paid).reduce((s, a) => s + (Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60000, 0),
        offQueue = activities.filter(a => a.data.paid && a.activity !== 'on_queue').reduce((s, a) => s + (Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60000, 0);
      const rounds = (await db.query("SELECT id,name,kind,result FROM wfm_rounds WHERE unit_id=$1 AND status='finalized' AND kind IN ('work_plan','schedule_set') ORDER BY created_at DESC LIMIT 20", [unitId])).rows;
      const classifiedStates = unit.config.unplannedShrinkageStates || [],
        onQueue = activities.filter(a => a.activity === 'on_queue'),
        classified = classifiedStates.length ? adherence(onQueue, actuals, {
          on_queue: classifiedStates
        }, {
          graceSeconds: 0,
          now
        }) : null;
      const classifiedSeconds = classified?.rows.reduce((s, r) => s + r.observedSeconds - (r.outOfAdherenceSeconds || 0), 0) || 0,
        onQueueSeconds = adherenceResult.rows.filter(r => r.activity === 'on_queue').reduce((s, r) => s + r.observedSeconds, 0);
      return {
        ...period,
        simulated: !!simulation,
        labor: laborSummary(activities, actuals, unit, period, now),
        adherence: adherenceResult,
        approvedExplanations: explanations,
        plannedPaidMinutes: paid,
        plannedOffQueueMinutes: offQueue,
        plannedShrinkage: paid ? offQueue / paid : null,
        unplannedShrinkage: classified && onQueueSeconds ? classifiedSeconds / onQueueSeconds : null,
        shrinkageDefinition: 'Unplanned shrinkage uses explicitly classified statuses during observed on-queue schedule time. Unknown telemetry stays separate.',
        limitations: ['Unknown telemetry is excluded from adherence, not treated as absence.', 'Approved explanations adjust only their overlapping observed deviations; raw adherence stays unchanged.'],
        allocationFairness: rounds.map(r => ({
          id: r.id,
          name: r.name,
          allocated: r.result.allocations?.length || 0,
          unassigned: r.result.unassigned?.length || 0,
          firstPreference: r.result.allocations?.filter(a => a.preferenceRank === 1).length || 0
        }))
      };
    },
    async capacity(unitId, input, scope) {
      const unit = await readUnit(db, unitId, scope),
        forecast = await readForecast(db, input.forecastId, unitId);
      if (!forecast.summary.capacityComplete) fail('Capacity scenarios require complete effort and demand.');
      return {
        weeks: capacityScenarios(forecast, unit, input),
        assumptions: 'Standalone rostered group requirements including residual shrinkage, contractual paid hours, stated growth, attrition and training delays. Scheduled breaks and skill pooling need a separate schedule simulation.'
      };
    }
  };
}
export function csvExport(rows) {
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const escape = value => {
    let s = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  return [keys.map(escape).join(','), ...rows.map(row => keys.map(k => escape(row[k])).join(','))].join('\r\n');
}
export function calendarExport(items) {
  const escape = v => String(v).replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll(',', '\\,').replaceAll(';', '\\;'),
    date = v => iso(v).replaceAll('-', '').replaceAll(':', '').replace(/\.\d{3}Z$/, 'Z'),
    // Legacy rows derive the same identity that normalizeSchedule assigns.
    uid = a => a.schedule_id && a.data?.shiftId ? hash([a.schedule_id, a.data.shiftId, a.data.activityId || hash([iso(a.starts_at), a.activity])]).slice(0, 40) : a.id;
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Contact Center//Workforce//EN', ...items.flatMap(a => ['BEGIN:VEVENT', `UID:${uid(a)}@cc-workforce`, `DTSTAMP:${date(new Date())}`, `DTSTART:${date(a.starts_at)}`, `DTEND:${date(a.ends_at)}`, `SUMMARY:${escape(a.activity)}`, `SEQUENCE:${a.revision}`, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
}
