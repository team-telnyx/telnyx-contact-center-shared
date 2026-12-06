// Restrict a preferred source to the workload groups and dates it actually covers.
export function sourcePrecedence(dataset) {
  if (!dataset || dataset.status !== 'committed') return [];
  return Object.entries(dataset.validation?.groups || {}).flatMap(([groupId, group]) => {
    const from = Date.parse(group.from), last = Date.parse(group.to);
    if (!(group.rows > 0) || !Number.isFinite(from) || !Number.isFinite(last) || last < from) return [];
    return [{ groupId, datasetId: dataset.id, from: new Date(from).toISOString(), to: new Date(last + 900000).toISOString() }];
  });
}
