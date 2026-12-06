import { supervisorReportTemplates } from './supervisor-templates.mjs';
// Stable keys travel through MCP; translated prompt text is only presentation.
export const assistantPeriodTemplate = {
  id: 'assistant-period-report',
  prompt: 'Generate one report for <ASSISTANT> during <DATE_RANGE> with total conversations, average and p95 end-user latency, and the most frequent topics.',
};
export const queueReportTemplates = [
  [
    'voice-queue-arrivals',
    'Voice calls entering each queue',
    'How many phone calls entered <QUEUES> during <DATE_RANGE>? Show total queue entries and answered, abandoned, pending and other outcomes as <CHART_TYPE>.',
    'queue_traffic',
    'queue',
    ['answered', 'abandoned', 'pending', 'other'],
    ['voice'],
  ],
  [
    'visit-outcomes',
    'Queue visit outcomes',
    'Compare visit outcomes for <QUEUES> during <DATE_RANGE> using <CHART_TYPE>.',
    'queue_traffic',
    'queue',
    ['answered', 'abandoned', 'pending', 'other'],
  ],
  [
    'answered-daily',
    'Answered visits per day',
    'Show daily answered visits for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'queue_traffic',
    'day',
    ['answered'],
  ],
  [
    'abandonment',
    'Abandonment by queue and day',
    'Break down abandoned visits by queue and day for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'queue_traffic',
    'queue_day',
    ['abandoned'],
  ],
  [
    'channels',
    'Queue traffic by channel',
    'Compare answered and abandoned visits by channel for <QUEUES> during <DATE_RANGE> using <CHART_TYPE>.',
    'queue_traffic',
    'channel',
    ['answered', 'abandoned'],
  ],
  [
    'open-visits',
    'Open visits by queue',
    'Show visits that are still open for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'queue_traffic',
    'queue',
    ['pending'],
  ],
  [
    'other-closed',
    'Other closed visits by channel and day',
    'Show other closed visits by channel and day for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'queue_traffic',
    'channel_day',
    ['other'],
  ],
  [
    'sla-outcomes',
    'SLA met and breached',
    'Compare met and breached SLA measurements for <QUEUES> during <DATE_RANGE> using <CHART_TYPE>.',
    'sla',
    'queue',
    ['met', 'breached'],
  ],
  [
    'daily-breaches',
    'Daily SLA breaches',
    'Show daily SLA breaches for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'sla',
    'day',
    ['breached'],
  ],
  [
    'unserved',
    'Unserved before deadline by channel',
    'Show unserved measurements that ended before the deadline by channel for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'sla',
    'channel',
    ['unserved'],
  ],
  [
    'excluded',
    'Excluded and disabled SLA measurements',
    'Compare excluded and disabled SLA measurements by queue for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'sla',
    'queue',
    ['excluded', 'disabled'],
  ],
  [
    'policy-gaps',
    'SLA policy evidence gaps',
    'Show missing policy and unavailable SLA evidence by queue and day for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'sla',
    'queue_day',
    ['not_configured', 'unavailable'],
  ],
  [
    'pending-sla',
    'Pending SLA measurements',
    'Show pending SLA measurements by channel and day for <QUEUES> during <DATE_RANGE> as <CHART_TYPE>.',
    'sla',
    'channel_day',
    ['pending'],
  ],
].map(([id, title, prompt, dataset, groupBy, metrics, channels]) => ({ id, title, prompt, dataset, groupBy, metrics, channels }));

export const reportTemplates = [assistantPeriodTemplate, ...queueReportTemplates, ...supervisorReportTemplates];

export const periods = {
  today: 'Today',
  last_7_days: 'Last 7 completed days',
  this_week: 'This week',
  last_week: 'Last week',
};
export function calendarRange(start, end) {
  const valid = (value) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
  if (!valid(start) || !valid(end) || start > end || Date.parse(end) - Date.parse(start) >= 366 * 86400000)
    return null;
  return {
    period: 'custom',
    fromDate: start,
    toDateExclusive: new Date(Date.parse(end) + 86400000).toISOString().slice(0, 10),
  };
}
export function reportPeriod(value) {
  if (Object.hasOwn(periods, value)) return { period: value };
  const match = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/.exec(value);
  return match && calendarRange(match[1], match[2]);
}
