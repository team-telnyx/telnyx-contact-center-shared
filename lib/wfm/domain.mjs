import { createHash } from 'node:crypto';
import { RELEASED_CHANNELS, CHANNEL_REGISTRY } from '../acd/channel-registry.mjs';
export class WfmError extends Error {
  constructor(message, code = 'invalid_input', status = 400, details = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
export function fail(message, code, status, details) {
  throw new WfmError(message, code, status, details);
}
export function object(value, label = 'input') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object.`);
  return value;
}
export function array(value = [], label = 'Items', max = 1000) {
  if (!Array.isArray(value) || value.length > max) fail(`${label} must be an array with at most ${max} entries.`);
  return value;
}
export function text(value, label = 'Name', max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`${label} must contain 1–${max} characters.`);
  return value.trim();
}
export function number(value, label, min = 0, max = 1e9, fallback) {
  if (value == null && fallback !== undefined) return fallback;
  if (value === '' || typeof value === 'boolean' || value == null || !Number.isFinite(Number(value)) || Number(value) < min || Number(value) > max) fail(`${label} must be between ${min} and ${max}.`);
  return Number(value);
}
export function integer(value, label, min, max, fallback) {
  const n = number(value, label, min, max, fallback);
  if (!Number.isInteger(n)) fail(`${label} must be an integer.`);
  return n;
}
export function instant(value, label = 'Timestamp') {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) fail(`${label} must be an ISO timestamp with a UTC offset.`);
  return new Date(value).toISOString();
}
export function range(from, to, maxDays = 366) {
  const a = instant(from, 'From'),
    b = instant(to, 'To');
  if (Date.parse(b) <= Date.parse(a) || Date.parse(b) - Date.parse(a) > maxDays * 86400000) fail(`The range must be positive and no longer than ${maxDays} days.`);
  return {
    from: a,
    to: b
  };
}
export function zone(value = 'UTC') {
  try {
    new Intl.DateTimeFormat('en', {
      timeZone: value
    }).format();
    return value;
  } catch {
    fail('Choose a valid IANA timezone.');
  }
}
export function ids(value = [], label = 'IDs', max = 500) {
  if (!Array.isArray(value) || value.length > max) fail(`${label} must be an array with at most ${max} entries.`);
  return [...new Set(value.map(v => text(v, label, 120)))];
}
export function hash(value) {
  const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)])) : v;
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(canonical(value))).digest('hex');
}
export function version(value, current) {
  if (integer(value, 'Version', 1, 1e9) !== current) fail('This record changed. Reload before saving.', 'version_conflict', 409);
}
export const STEP = 900000;
const formatters = new Map();
export function aligned(value) {
  const at = instant(value);
  if (Date.parse(at) % STEP) fail('Intervals must start on a 15-minute boundary.');
  return at;
}
export function localParts(at, timezone) {
  if (!formatters.has(timezone)) formatters.set(timezone, new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23'
  }));
  const p = Object.fromEntries(formatters.get(timezone).formatToParts(new Date(at)).map(x => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday),
    minute: Number(p.hour) * 60 + Number(p.minute)
  };
}
function skills(value = {}) {
  object(value, 'Skills');
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k, 'Skill', 120), integer(v, 'Skill level', 1, 5)]));
}
export const ACTIVITY_CODES = ['on_queue', 'break', 'meal', 'training', 'meeting', 'coaching', 'time_off', 'unavailable'];
export function normalizeUnit(input) {
  object(input);
  const config = object(input.config || {});
  for (const key of ['groups', 'agents', 'workPlans', 'calendar', 'importTemplates', 'activityResources']) if (config[key] != null && !Array.isArray(config[key])) fail(`${key} must be an array.`);
  if (config.importTemplates?.length > 20) fail('Use at most twenty import templates.');
  const groups = (config.groups || []).map(g => {
    object(g);
    if (!RELEASED_CHANNELS.includes(g.channel)) fail('Choose a released channel.');
    const mode = g.mode || (['voice', 'video', 'chat'].includes(g.channel) ? 'realtime' : 'deferred');
    if (!['realtime', 'deferred'].includes(mode)) fail('Unknown service mode.');
    return {
      id: text(g.id, 'Group ID', 80),
      name: text(g.name, 'Group name'),
      queueId: text(g.queueId, 'Queue ID', 120),
      channel: g.channel,
      direction: g.direction === 'outbound' ? 'outbound' : 'inbound',
      skills: skills(g.skills),
      language: typeof g.language === 'string' ? g.language.slice(0, 40) : '',
      mode,
      target: number(g.target, 'Service target', 1, 100, 80),
      answerSeconds: number(g.answerSeconds, 'Answer threshold', 1, 86400, 20),
      deadlineMinutes: number(g.deadlineMinutes, 'Deadline', 15, 10080, 240),
      occupancy: number(g.occupancy, 'Occupancy ceiling', 0.1, 0.95, 0.85),
      shrinkage: number(g.shrinkage, 'Residual unplanned shrinkage', 0, 0.8, 0.1),
      effortSeconds: g.effortSeconds == null ? null : number(g.effortSeconds, 'Effort assumption', 1, 86400),
      maxConcurrent: integer(g.maxConcurrent, 'Concurrency', 1, 100, CHANNEL_REGISTRY[g.channel].capacity.maxParallel || 1),
      initialBacklog: number(g.initialBacklog, 'Initial backlog', 0, 1e7, 0)
    };
  });
  if (groups.length > 100 || new Set(groups.map(g => g.id)).size !== groups.length) fail('Use at most 100 uniquely named workload groups.');
  // A queue/channel/direction/skill route belongs to one group. Skill variants remain distinct.
  const routes = groups.map(g => JSON.stringify([g.queueId, g.channel, g.direction, Object.entries(g.skills).sort(), g.language]));
  if (new Set(routes).size !== routes.length) fail('A route path cannot belong to two workload groups.');
  const agents = (config.agents || []).map(value => {
    const a = object(value, 'Agent');
    return {
      id: text(a.id, 'Agent ID', 120),
      workPlanId: a.workPlanId ? text(a.workPlanId, 'Work plan', 80) : null,
      workPlanAssignments: array(a.workPlanAssignments, 'Dated work-plan assignments', 100).map(value => {
        const assignment = object(value, 'Work-plan assignment');
        return { ...range(assignment.from, assignment.to, 366), workPlanId: text(assignment.workPlanId, 'Work plan', 80), ...(assignment.roundId ? { roundId: text(assignment.roundId, 'Round ID', 80) } : {}) };
      }).sort((a, b) => a.from.localeCompare(b.from)),
      siteId: a.siteId ? text(a.siteId, 'Site ID', 120) : null,
      vendorId: a.vendorId ? text(a.vendorId, 'Vendor ID', 120) : null,
      rotationPlanIds: ids(a.rotationPlanIds || [], 'Rotation plans', 12),
      rotationAnchor: a.rotationAnchor ? text(a.rotationAnchor, 'Rotation anchor', 10) : '2026-01-05',
      availability: array(a.availability, 'Availability windows', 100).map(v => ({
        ...range(object(v).from, v.to, 366)
      })),
      preferredChannels: ids(a.preferredChannels || [], 'Preferred channels', RELEASED_CHANNELS.length),
      preferredStart: integer(a.preferredStart, 'Preferred start', 0, 1439, 540),
      maxWeeklyMinutes: integer(a.maxWeeklyMinutes, 'Weekly minutes', 0, 10080, 2400),
      regularWeeklyMinutes: integer(a.regularWeeklyMinutes, 'Contract paid minutes', 0, 10080, a.maxWeeklyMinutes ?? 2400),
      minRestMinutes: integer(a.minRestMinutes, 'Minimum rest', 0, 2880, 660),
      maxConsecutiveDays: integer(a.maxConsecutiveDays, 'Consecutive days', 1, 14, 5),
      hiredAt: a.hiredAt ? instant(a.hiredAt) : null
    };
  });
  if (agents.length > 1000 || new Set(agents.map(a => a.id)).size !== agents.length) fail('Use at most 1000 unique agents.');
  const plans = (config.workPlans || []).map(value => {
    const p = object(value, 'Work plan');
    return {
      id: text(p.id, 'Work plan ID', 80),
      name: text(p.name),
      days: ids(array(p.days ?? ['0', '1', '2', '3', '4'], 'Weekdays', 7).map(String), 'Weekdays', 7).map(d => integer(d, 'Weekday', 0, 6)),
      startMinute: integer(p.startMinute, 'Start minute', 0, 1439, 540),
      durationMinutes: integer(p.durationMinutes, 'Shift duration', 15, 960, 480),
      startFlexMinutes: integer(p.startFlexMinutes, 'Start flexibility', 0, 240, 0),
      breaks: array(p.breaks, 'Breaks', 30).map(value => {
        const b = object(value, 'Break');
        return {
          offset: integer(b.offset, 'Break offset', 0, 960),
          minutes: integer(b.minutes, 'Break duration', 15, 480),
          activity: ['break', 'meal', 'training', 'meeting', 'coaching', 'unavailable'].includes(b.activity) ? b.activity : 'break',
          paid: b.paid !== false
        };
      })
    };
  });
  if (plans.length > 100 || new Set(plans.map(p => p.id)).size !== plans.length) fail('Use unique work plan IDs.');
  for (const p of plans) {
    if (p.startMinute % 15 || p.durationMinutes % 15 || p.startFlexMinutes % 15) fail('Work plan times must align to 15 minutes.');
    let end = 0;
    for (const b of [...p.breaks].sort((a, b) => a.offset - b.offset)) {
      if (b.offset % 15 || b.minutes % 15 || b.offset < end || b.offset + b.minutes > p.durationMinutes) fail('Breaks must align, fit within the shift and not overlap.');
      end = b.offset + b.minutes;
    }
  }
  for (const a of agents) {
    if (a.workPlanId && !plans.some(p => p.id === a.workPlanId) || a.rotationPlanIds.some(id => !plans.some(p => p.id === id)) || a.workPlanAssignments.some(x => !plans.some(p => p.id === x.workPlanId))) fail('An agent references an unknown work plan.');
    if (a.workPlanAssignments.some((assignment, index) => index > 0 && assignment.from < a.workPlanAssignments[index - 1].to)) fail('Dated work-plan assignments must not overlap.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.rotationAnchor) || !Number.isFinite(Date.parse(a.rotationAnchor))) fail('Use an ISO date for the rotation anchor.');
    if (a.preferredChannels.some(c => !RELEASED_CHANNELS.includes(c))) fail('Unknown preferred channel.');
  }
  for (const a of agents) if (a.regularWeeklyMinutes > a.maxWeeklyMinutes) fail('Contract paid minutes cannot exceed the weekly limit.');
  for (const g of groups) if (['voice', 'video'].includes(g.channel) && g.maxConcurrent !== 1) fail('Voice and video require exclusive agent capacity.');
  const resources = array(config.activityResources, 'Activity resources', 100).map(value => {
    const r = object(value, 'Resource');
    return {
      id: text(r.id, 'Resource ID', 80),
      name: text(r.name),
      capacity: integer(r.capacity, 'Resource capacity', 1, 1000, 1)
    };
  });
  if (new Set(resources.map(r => r.id)).size !== resources.length) fail('Resource IDs must be unique.');
  return {
    name: text(input.name),
    timezone: zone(input.timezone || 'UTC'),
    config: {
      groups,
      agents,
      workPlans: plans,
      businessUnit: String(config.businessUnit || '').slice(0, 160),
      managementUnit: String(config.managementUnit || '').slice(0, 160),
      importTemplates: (config.importTemplates || []).slice(0, 20).map(t => ({
        name: text(t.name),
        mapping: object(t.mapping),
        metadata: object(t.metadata || {})
      })),
      activityResources: resources,
      sandbox: config.sandbox === true,
      timeOffLimit: integer(config.timeOffLimit, 'Time-off limit', 0, 1000, 5),
      activityStates: Object.fromEntries(ACTIVITY_CODES.map(k => [k, ids(config.activityStates?.[k] || (k === 'on_queue' ? ['available', 'busy', 'wrap-up'] : k === 'break' ? ['break'] : []), 'Activity states', 30)])),
      unplannedShrinkageStates: ids(config.unplannedShrinkageStates || [], 'Unplanned shrinkage statuses', 30),
      engagement: normalizeEngagement(config.engagement || {}),
      calendar: (config.calendar || []).map(c => ({
        ...range(c.from, c.to, 366),
        factor: number(c.factor, 'Calendar multiplier', 0, 10, 1),
        reason: text(c.reason)
      }))
    }
  };
}
export function normalizeEngagement(input) {
  object(input, 'Engagement');
  const metrics = array(input.metrics, 'Metrics', 10).map(value => {
    const m = object(value, 'Metric');
    return {
      id: text(m.id, 'Metric ID', 80),
      name: text(m.name),
      weight: number(m.weight, 'Weight', 0, 100, 1),
      target: number(m.target, 'Target', 0.0001, 1e9, 100),
      direction: m.direction === 'lower' ? 'lower' : 'higher',
      minimumSamples: integer(m.minimumSamples, 'Minimum sample', 1, 10000, 1)
    };
  });
  if (metrics.length > 10 || new Set(metrics.map(m => m.id)).size !== metrics.length) fail('Use at most ten unique scorecard metrics.');
  return {
    enabled: input.enabled === true,
    publicRanking: input.publicRanking === true,
    metrics
  };
}
export function unitInScope(unit, scope) {
  if (!scope?.restricted) return true;
  if (scope.clauses) return scope.clauses.some(s => unitInScope(unit, s));
  const groups = unit.config.groups || [],
    agents = unit.config.agents || [];
  // WFM units have no campaign ownership axis; a campaign-only grant cannot widen access.
  if (scope.campaignIds != null && scope.queueIds == null) return false;
  if (scope.queueIds != null && (!groups.length || groups.some(g => !scope.queueIds.includes(g.queueId)))) return false;
  if (scope.channels != null && (!groups.length || groups.some(g => !scope.channels.includes(g.channel)))) return false;
  if (scope.teamAgentIds != null && (!agents.length || agents.some(a => !scope.teamAgentIds.includes(a.id)))) return false;
  if (scope.agentIds != null && agents.some(a => !scope.agentIds.includes(a.id))) return false;
  return true;
}
export function requireUnit(unit, scope) {
  if (!unit || !unitInScope(unit, scope)) fail('Planning unit not found.', 'not_found', 404);
  return unit;
}
export function paging(params) {
  return {
    page: integer(params.get('page') || 1, 'Page', 1, 100000),
    pageSize: integer(params.get('pageSize') || 25, 'Page size', 1, 100)
  };
}
export function pagination(page, pageSize, total) {
  return {
    page,
    pageSize,
    total,
    hasMore: page * pageSize < total
  };
}
