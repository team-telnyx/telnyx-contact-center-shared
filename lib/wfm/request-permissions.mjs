export function requestPublishesSchedule(request, decision) {
  return decision === 'approved' && ['trade', 'opportunity'].includes(request.kind);
}
