import { aligned, fail, ids, integer, range, STEP } from './domain.mjs';
import { scheduleCoverage } from './scheduling.mjs';
export function placeActivity(document, input) {
  const period = range(aligned(input.from), aligned(input.to), 1),
    agents = ids(input.agentIds, 'Attendees', 1000);
  if (!agents.length || !['break', 'meal', 'training', 'meeting', 'coaching', 'time_off'].includes(input.activity)) fail('Choose attendees and a supported activity.');
  const updated = structuredClone(document),
    placed = [];
  for (const agentId of agents) {
    const shift = updated.shifts.find(s => s.agentId === agentId && s.start <= period.from && s.end >= period.to);
    if (!shift || shift.locked) fail('Every attendee needs an unlocked shift covering the entire activity.', 'activity_conflict', 409, {
      agentId
    });
    const pieces = shift.activities.filter(a => a.start < period.to && a.end > period.from);
    if (!pieces.length || pieces.some(a => a.locked || a.activity !== 'on_queue')) fail('The activity conflicts with a break, locked commitment or other activity.', 'activity_conflict', 409, {
      agentId
    });
    const activities = [];
    for (const a of shift.activities) {
      if (a.end <= period.from || a.start >= period.to) activities.push(a);else {
        if (a.start < period.from) activities.push({
          ...a,
          end: period.from
        });
        if (a.end > period.to) activities.push({
          ...a,
          id: a.start < period.from ? undefined : a.id,
          start: period.to
        });
      }
    }
    activities.push({
      start: period.from,
      end: period.to,
      activity: input.activity,
      groupId: null,
      paid: input.paid !== false,
      locked: input.locked === true,
      resourceIds: ids(input.resourceIds || [], 'Activity resources', 20)
    });
    shift.activities = activities.sort((a, b) => a.start.localeCompare(b.start));
    placed.push(shift.id);
  }
  return {
    document: updated,
    placed
  };
}
export function proposeActivity(document, forecast, input) {
  const period = range(aligned(input.from), aligned(input.to), 7),
    duration = integer(input.minutes, 'Activity minutes', 15, 480, 30);
  if (duration % 15) fail('Activity duration must align to 15 minutes.');
  const agents = ids(input.agentIds, 'Attendees', 100);
  if (!agents.length) fail('Select 1–100 attendees for time proposals.');
  const before = scheduleCoverage(document, forecast),
    coverage = new Map(before.intervals.map(r => [r.groupId + '|' + r.at, r])),
    slots = [];
  const byAgent = new Map(agents.map(id => [id, document.shifts.filter(s => s.agentId === id)]));
  for (let t = Date.parse(period.from); t + duration * 60000 <= Date.parse(period.to); t += STEP) {
    const from = new Date(t).toISOString(),
      to = new Date(t + duration * 60000).toISOString(),
      losses = new Map();
    let feasible = true;
    for (const agentId of agents) {
      const shift = byAgent.get(agentId).find(s => s.start <= from && s.end >= to && !s.locked);
      if (!shift) {
        feasible = false;
        break;
      }
      for (let at = t; at < t + duration * 60000; at += STEP) {
        const instant = new Date(at).toISOString(),
          a = shift.activities.find(a => a.start <= instant && a.end > instant);
        if (!a || a.locked || a.activity !== 'on_queue') {
          feasible = false;
          break;
        }
        const key = a.groupId + '|' + instant;
        losses.set(key, (losses.get(key) || 0) + 1);
      }
      if (!feasible) break;
    }
    if (!feasible) continue;
    let additional = 0,
      unknown = 0;
    for (const [key, lost] of losses) {
      const c = coverage.get(key);
      if (c?.required == null) {
        unknown++;
        continue;
      }
      additional += (Math.max(0, c.required - c.scheduled + lost) - Math.max(0, c.required - c.scheduled)) * 15;
    }
    slots.push({
      from,
      to,
      additionalUncoveredMinutes: additional,
      totalUncoveredMinutes: before.uncoveredMinutes + additional,
      unknownIntervals: unknown
    });
  }
  return slots.sort((a, b) => a.additionalUncoveredMinutes - b.additionalUncoveredMinutes || a.from.localeCompare(b.from)).slice(0, 10);
}
