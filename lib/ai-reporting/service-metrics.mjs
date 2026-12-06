export const queueWaitMetrics = [
  { id: 'waitSecondsP50', label: 'Median queue wait', quantile: 0.5 },
  { id: 'waitSecondsP95', label: '95th percentile queue wait', quantile: 0.95 },
].map((metric) => ({
  ...metric,
  unit: 'seconds',
  aggregation: 'percentile',
  description:
    'Duration of a closed queue visit with valid entry and exit times, including abandoned visits.',
}));

export const handledInteractions = {
  id: 'handledInteractions',
  label: 'Distinct handled interactions',
  unit: 'count',
  aggregation: 'distinct',
  description:
    'Distinct work items with an identifiable agent and a confirmed answer on a segment ending in the period. Group and overall totals are deduplicated independently.',
};

export function quantile(sorted, fraction) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
}
