import { randomUUID } from 'node:crypto';
import { ACTIVITY_CODES, aligned, fail, hash, ids, integer, localParts, range, STEP, text } from './domain.mjs';
import { normalizeSkills } from '../acd/skills.mjs';
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const minutes = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000;
const iso = t => new Date(t).toISOString();
export function effectiveWorkPlan(unit, rule, at) {
  const assignment = rule.workPlanAssignments?.find(a => Date.parse(a.from) <= Date.parse(at) && Date.parse(a.to) > Date.parse(at));
  if (assignment) return unit.config.workPlans.find(p => p.id === assignment.workPlanId);
  if (rule.rotationPlanIds?.length) {
    const day = localParts(at, unit.timezone).date,
      weeks = Math.floor((Date.parse(day) - Date.parse(rule.rotationAnchor)) / 604800000),
      index = (weeks % rule.rotationPlanIds.length + rule.rotationPlanIds.length) % rule.rotationPlanIds.length;
    return unit.config.workPlans.find(p => p.id === rule.rotationPlanIds[index]);
  }
  return unit.config.workPlans.find(p => p.id === rule.workPlanId);
}
export function eligible(agent, group, at) {
  if (!agent || !agent.active) return false;
  const membership = agent.queues?.find(q => q.queueId === group.queueId && q.enabled && (!q.from || q.from <= at) && (!q.to || q.to > at));
  const policy = agent.policies?.find(p => p.queueId === group.queueId && p.channel === group.channel);
  if (!membership || !policy?.enabled || !(policy.maxConcurrent >= 1) || !(policy.weight <= agent.budget)) return false;
  if (group.mode === 'realtime' && !['voice', 'video'].includes(group.channel) && Math.min(policy.maxConcurrent, Math.floor((agent.budget + 1e-9) / policy.weight)) < group.maxConcurrent) return false;
  const skills = normalizeSkills(agent.skills).skills;
  return Object.entries(group.skills).every(([key, level]) => (skills[key] || 0) >= level) && (!group.language || agent.languages?.includes(group.language));
}
function weekKey(at, timezone) {
  const p = localParts(at, timezone),
    day = new Date(p.date + 'T12:00:00Z');
  day.setUTCDate(day.getUTCDate() - p.weekday);
  return day.toISOString().slice(0, 10);
}
function packActivities(rows) {
  const result = [];
  for (const row of rows) {
    const last = result.at(-1);
    if (last && last.end === row.start && last.activity === row.activity && last.groupId === row.groupId && last.paid === row.paid) last.end = row.end;else result.push({
      ...row
    });
  }
  return result;
}
export function normalizeSchedule(input, unit) {
  const period = range(aligned(input.from), aligned(input.to), 42);
  if (!Array.isArray(input.shifts) || input.shifts.length > 10000) fail('A schedule may contain at most 10000 shifts.');
  const shifts = input.shifts.map(s => {
    const span = range(aligned(s.start), aligned(s.end), 2);
    if (span.from < period.from || span.to > period.to) fail('Shifts must fit in the schedule period.');
    if (!unit.config.agents.some(a => a.id === s.agentId)) fail('Unknown agent in schedule.');
    if (!Array.isArray(s.activities) || !s.activities.length || s.activities.length > 100) fail('Each shift requires 1–100 activities.');
    const activities = s.activities.map(a => {
      const r = range(aligned(a.start), aligned(a.end), 2);
      if (!ACTIVITY_CODES.includes(a.activity)) fail('Unknown activity code.');
      if (a.activity === 'on_queue' && !unit.config.groups.some(g => g.id === a.groupId)) fail('On-queue activities require a workload group.');
      const resourceIds = ids(a.resourceIds || [], 'Activity resources', 20);
      if (resourceIds.some(id => !unit.config.activityResources?.some(r => r.id === id))) fail('Unknown activity resource.');
      return {
        id: a.id ? text(a.id, 'Activity ID', 80) : hash([r.from, a.activity]),
        start: r.from,
        end: r.to,
        activity: a.activity,
        groupId: a.activity === 'on_queue' ? a.groupId : null,
        paid: a.paid !== false,
        locked: a.locked === true,
        resourceIds
      };
    }).sort((a, b) => a.start.localeCompare(b.start));
    if (new Set(activities.map(a => a.id)).size !== activities.length) fail('Activity IDs must be unique within a shift.');
    if (activities[0].start !== span.from || activities.at(-1).end !== span.to || activities.some((a, i) => i > 0 && activities[i - 1].end !== a.start)) fail('Activities must cover the entire shift without gaps or overlaps.');
    return {
      id: s.id ? text(s.id, 'Shift ID', 80) : randomUUID(),
      agentId: s.agentId,
      start: span.from,
      end: span.to,
      locked: s.locked === true,
      activities
    };
  });
  if (new Set(shifts.map(s => s.id)).size !== shifts.length) fail('Shift IDs must be unique.');
  return {
    ...period,
    shifts: shifts.sort((a, b) => a.start.localeCompare(b.start) || a.agentId.localeCompare(b.agentId))
  };
}
export function validateSchedule(document, unit, agents, {
  otherShifts = [],
  timeOff = []
} = {}) {
  const errors = [],
    warnings = [],
    all = [...otherShifts, ...document.shifts].sort((a, b) => a.start.localeCompare(b.start));
  const byAgent = new Map();
  for (const shift of all) {
    if (!byAgent.has(shift.agentId)) byAgent.set(shift.agentId, []);
    byAgent.get(shift.agentId).push(shift);
  }
  for (const rule of unit.config.agents) {
    const list = byAgent.get(rule.id) || [],
      weeks = new Map(),
      days = new Set(),
      ownedWeeks = new Set(),
      ownedDates = new Set();
    for (const [index, s] of list.entries()) {
      const owned = document.shifts.includes(s),
        previous = list[index - 1];
      if (previous && overlaps(previous, s) && (owned || document.shifts.includes(previous))) errors.push({
        agentId: rule.id,
        shiftId: s.id,
        code: 'overlap'
      });else if (previous && minutes(previous.end, s.start) < rule.minRestMinutes && (owned || document.shifts.includes(previous))) errors.push({
        agentId: rule.id,
        shiftId: s.id,
        code: 'minimum_rest'
      });
      const p = localParts(s.start, unit.timezone);
      days.add(p.date);
      if (owned) ownedDates.add(p.date);
      for (const a of s.activities) {
        for (let t = Date.parse(a.start); t < Date.parse(a.end); t += STEP) {
          const key = weekKey(iso(t), unit.timezone);
          weeks.set(key, (weeks.get(key) || 0) + (a.paid ? 15 : 0));
          if (owned) ownedWeeks.add(key);
        }
        if (!owned) continue;
        if (a.activity === 'on_queue') {
          const group = unit.config.groups.find(g => g.id === a.groupId),
            agent = agents.find(a => a.id === s.agentId);
          if (!group || !eligible(agent, group, a.start) || !eligible(agent, group, iso(Date.parse(a.end) - 1))) errors.push({
            agentId: rule.id,
            shiftId: s.id,
            code: 'ineligible',
            groupId: a.groupId
          });
        }
      }
      if (!owned) continue;
      if (rule.availability.length && !rule.availability.some(a => a.from <= s.start && a.to >= s.end)) errors.push({
        agentId: rule.id,
        shiftId: s.id,
        code: 'outside_availability'
      });
      if (timeOff.some(a => a.agentId === rule.id && s.activities.some(activity => !['time_off', 'unavailable'].includes(activity.activity) && overlaps({
        start: a.from,
        end: a.to
      }, activity)))) errors.push({
        agentId: rule.id,
        shiftId: s.id,
        code: 'approved_time_off'
      });
      const plan = effectiveWorkPlan(unit, rule, s.start);
      if (plan) {
        if (!plan.days.includes(p.weekday)) errors.push({ agentId: rule.id, shiftId: s.id, code: 'work_plan_day' });
        if (Math.abs(p.minute - plan.startMinute) > plan.startFlexMinutes) errors.push({ agentId: rule.id, shiftId: s.id, code: 'work_plan_start' });
        if (minutes(s.start, s.end) > plan.durationMinutes) errors.push({
          agentId: rule.id,
          shiftId: s.id,
          code: 'maximum_shift_duration'
        });
        for (const required of plan.breaks) {
          const start = Date.parse(s.start) + required.offset * 60000, end = start + required.minutes * 60000,
            count = s.activities.filter(a => a.activity === required.activity && a.paid === required.paid).reduce((sum, a) => sum + Math.max(0, Math.min(end, Date.parse(a.end)) - Math.max(start, Date.parse(a.start))) / 60000, 0);
          if (count < required.minutes && !s.activities.every(a => ['time_off', 'unavailable'].includes(a.activity))) errors.push({
            agentId: rule.id,
            shiftId: s.id,
            code: 'required_break',
            activity: required.activity,
            offset: required.offset,
            requiredMinutes: required.minutes
          });
        }
      }
    }
    for (const [week, value] of weeks) if (value > rule.maxWeeklyMinutes && ownedWeeks.has(week)) errors.push({
      agentId: rule.id,
      code: 'weekly_minutes',
      week,
      minutes: value,
      limit: rule.maxWeeklyMinutes
    });
    const dates = [...days].sort();
    let streak = 0,
      last = null;
    for (const date of dates) {
      const t = Date.parse(date);
      streak = last !== null && t - last === 86400000 ? streak + 1 : 1;
      last = t;
      if (streak > rule.maxConsecutiveDays && [...ownedDates].some(d => Date.parse(d) <= t && Date.parse(d) >= t - (streak - 1) * 86400000)) errors.push({
        agentId: rule.id,
        code: 'consecutive_days',
        date
      });
    }
  }
  for (const resource of unit.config.activityResources || []) {
    const intervals = new Map();
    for (const shift of all.filter(s => !s.planningUnitId || s.planningUnitId === unit.id)) for (const activity of shift.activities) if (activity.resourceIds?.includes(resource.id)) for (let t = Math.max(Date.parse(activity.start), Date.parse(document.from)); t < Math.min(Date.parse(activity.end), Date.parse(document.to)); t += STEP) {
      if (!intervals.has(t)) intervals.set(t, new Set());
      intervals.get(t).add(shift.agentId);
    }
    for (const [at, people] of intervals) if (people.size > resource.capacity) errors.push({
      code: 'resource_capacity',
      resourceId: resource.id,
      at: iso(at),
      attendees: people.size,
      capacity: resource.capacity
    });
  }
  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}
export function scheduleCoverage(document, forecast) {
  const supplied = new Map();
  for (const s of document.shifts) for (const a of s.activities) if (a.activity === 'on_queue') for (let t = Date.parse(a.start); t < Date.parse(a.end); t += STEP) {
    const key = a.groupId + '|' + iso(t);
    supplied.set(key, (supplied.get(key) || 0) + 1);
  }
  const intervals = forecast.intervals.filter(f => f.at >= document.from && f.at < document.to).map(f => ({
    at: f.at,
    groupId: f.groupId,
    required: f.rostered,
    scheduled: supplied.get(f.groupId + '|' + f.at) || 0,
    gap: f.rostered == null ? null : (supplied.get(f.groupId + '|' + f.at) || 0) - f.rostered
  }));
  return {
    intervals,
    uncoveredMinutes: intervals.reduce((s, r) => s + Math.max(0, -(r.gap || 0)) * 15, 0),
    unknownIntervals: intervals.filter(r => r.required == null).length,
    allocation: 'Each agent contributes to one workload group per interval; digital concurrency is a routing eligibility ceiling, never additional agent time.'
  };
}
export function generateSchedule(unit, agents, forecast, input, context = {}) {
  const period = range(aligned(input.from || forecast.summary.from), aligned(input.to || forecast.summary.to), 42);
  if (Date.parse(period.from) < Date.parse(forecast.summary.from) || Date.parse(period.to) > Date.parse(forecast.summary.to)) fail('Schedule period must fit the forecast.');
  if (!unit.config.agents.some(a => a.workPlanId || a.rotationPlanIds?.length || a.workPlanAssignments?.length)) fail('Assign agents and work plans before schedule generation.');
  const fixed = normalizeSchedule({
    ...period,
    shifts: input.lockedShifts || []
  }, unit);
  const fixedCheck = validateSchedule(fixed, unit, agents, context);
  if (!fixedCheck.valid) fail('Locked commitments violate workforce rules.', 'infeasible_locked_commitments', 409, fixedCheck);
  const document = {
      ...period,
      shifts: [...fixed.shifts]
    },
    needs = new Map(forecast.intervals.map(r => [r.groupId + '|' + r.at, r.rostered || 0]));
  const consume = s => {
    for (const a of s.activities) if (a.activity === 'on_queue') for (let t = Date.parse(a.start); t < Date.parse(a.end); t += STEP) {
      const key = a.groupId + '|' + iso(t);
      needs.set(key, (needs.get(key) || 0) - 1);
    }
  };
  fixed.shifts.forEach(consume);
  const diagnostics = [],
    days = new Map();
  for (let t = Date.parse(period.from); t < Date.parse(period.to); t += STEP) {
    const p = localParts(iso(t), unit.timezone);
    if (!days.has(p.date)) days.set(p.date, []);
    days.get(p.date).push({
      t,
      ...p
    });
  }
  // Scarce specialists are assigned first. No agent can be counted twice across channels.
  const rules = [...unit.config.agents].sort((a, b) => unit.config.groups.filter(g => eligible(agents.find(x => x.id === a.id), g, period.from)).length - unit.config.groups.filter(g => eligible(agents.find(x => x.id === b.id), g, period.from)).length || a.id.localeCompare(b.id));
  for (const [date, times] of days) for (const rule of rules) {
    const agent = agents.find(a => a.id === rule.id);
    if (document.shifts.some(s => s.agentId === rule.id && localParts(s.start, unit.timezone).date === date)) continue;
    const candidates = times.map(t => ({ ...t, plan: effectiveWorkPlan(unit, rule, iso(t.t)) })).filter(t => t.plan?.days.includes(t.weekday) && Math.abs(t.minute - t.plan.startMinute) <= t.plan.startFlexMinutes);
    let best = null, hasDemand = false, demandFreeCandidate = false;
    for (const candidate of candidates) {
      const plan = candidate.plan, end = candidate.t + plan.durationMinutes * 60000;
      if (end > Date.parse(period.to)) continue;
      const activities = [];
      let score = 0;
      for (let t = candidate.t; t < end; t += STEP) {
        const offset = (t - candidate.t) / 60000,
          b = plan.breaks.find(b => offset >= b.offset && offset < b.offset + b.minutes),
          at = iso(t);
        if (b) {
          activities.push({
            start: at,
            end: iso(t + STEP),
            activity: b.activity,
            groupId: null,
            paid: b.paid
          });
          continue;
        }
        const groups = unit.config.groups.filter(g => eligible(agent, g, at)).sort((a, b) => (needs.get(b.id + '|' + at) || 0) - (needs.get(a.id + '|' + at) || 0) || Number(rule.preferredChannels.includes(b.channel)) - Number(rule.preferredChannels.includes(a.channel)) || a.id.localeCompare(b.id));
        const group = groups[0];
        if (group) score += Math.max(0, needs.get(group.id + '|' + at) || 0);
        activities.push({
          start: at,
          end: iso(t + STEP),
          activity: group ? 'on_queue' : 'unavailable',
          groupId: group?.id || null,
          paid: true
        });
      }
      if (score <= 0) {
        demandFreeCandidate = true;
        continue;
      }
      hasDemand = true;
      const shift = {
        id: randomUUID(),
        agentId: rule.id,
        start: iso(candidate.t),
        end: iso(end),
        locked: false,
        activities: packActivities(activities)
      };
      const check = validateSchedule({
        ...period,
        shifts: [shift]
      }, {
        ...unit,
        config: {
          ...unit.config,
          agents: [rule]
        }
      }, [agent], {
        ...context,
        otherShifts: [...(context.otherShifts || []), ...document.shifts].filter(s => s.agentId === rule.id)
      });
      const preference = Math.abs(candidate.minute - rule.preferredStart) / 1440;
      if (check.valid && (!best || score - preference > best.score)) best = {
        shift,
        score: score - preference
      };
    }
    if (best) {
      document.shifts.push(best.shift);
      consume(best.shift);
    } else diagnostics.push({
      agentId: rule.id,
      date,
      code: !hasDemand && demandFreeCandidate ? 'no_uncovered_demand' : 'no_feasible_shift'
    });
  }
  return {
    ...document,
    diagnostics,
    coverage: scheduleCoverage(document, forecast),
    solver: 'Deterministic greedy allocation with hard-rule validation; no claim of optimality.'
  };
}
export function allocateBids(round, bids, unit) {
  const quotas = new Map(round.data.options.map(o => [o.id, integer(o.quota, 'Quota', 0, 1000)])),
    allocations = [],
    unassigned = [],
    unassignedDetails = [];
  const eligibleIds = round.data.agentIds || unit.config.agents.map(a => a.id);
  const ranked = [...bids].filter(b => eligibleIds.includes(b.agent_id)).sort((a, b) => {
    if (round.data.policy === 'seniority') {
      const date = id => (round.data.policySnapshot?.agents || unit.config.agents).find(a => a.id === id)?.hiredAt || '9999';
      return date(a.agent_id).localeCompare(date(b.agent_id)) || a.agent_id.localeCompare(b.agent_id);
    }
    return String(a.updated_at).localeCompare(String(b.updated_at)) || a.agent_id.localeCompare(b.agent_id);
  });
  for (const bid of ranked) {
    const choice = bid.preferences.find(id => (quotas.get(id) || 0) > 0 && (!round.data.options.find(o => o.id === id).agentIds?.length || round.data.options.find(o => o.id === id).agentIds.includes(bid.agent_id)));
    if (choice) {
      quotas.set(choice, quotas.get(choice) - 1);
      allocations.push({
        agentId: bid.agent_id,
        optionId: choice,
        preferenceRank: bid.preferences.indexOf(choice) + 1
      });
    } else {
      unassigned.push(bid.agent_id);
      unassignedDetails.push({ agentId: bid.agent_id, reason: 'no_available_preference' });
    }
  }
  const participants = new Set(ranked.map(b => b.agent_id));
  for (const agentId of [...new Set(eligibleIds)].sort()) if (!participants.has(agentId)) {
    unassigned.push(agentId);
    unassignedDetails.push({ agentId, reason: 'no_bid' });
  }
  return {
    allocations,
    unassigned,
    unassignedDetails,
    unused: Object.fromEntries(quotas),
    policy: round.data.policy,
    tieBreaker: 'Stable agent ID',
    publication: 'Allocation requires explicit schedule publication.'
  };
}
export function scorecards(unit, observations, {
  from,
  to,
  agentId
} = {}) {
  if (!unit.config.engagement.enabled) return [];
  return unit.config.agents.filter(a => !agentId || a.id === agentId).map(a => {
    const metrics = unit.config.engagement.metrics.map(m => {
      const rows = observations.filter(o => o.agent_id === a.id && o.metric === m.id && (!from || String(o.day).slice(0, 10) >= from) && (!to || String(o.day).slice(0, 10) < to));
      const samples = rows.reduce((s, r) => s + r.sample_size, 0),
        value = samples ? rows.reduce((s, r) => s + r.value * r.sample_size, 0) / samples : null;
      const points = samples < m.minimumSamples ? null : Math.min(120, 100 * (m.direction === 'higher' ? value / m.target : value === 0 ? 1.2 : m.target / value));
      return {
        ...m,
        samples,
        value,
        points
      };
    });
    const valid = metrics.filter(m => m.points != null),
      weight = valid.reduce((s, m) => s + m.weight, 0);
    return {
      agentId: a.id,
      metrics,
      score: weight ? Math.round(valid.reduce((s, m) => s + m.points * m.weight, 0) / weight) : null,
      eligible: metrics.length > 0 && metrics.every(m => m.points != null)
    };
  });
}
