// Refresh the newest page and any still-active jobs retained on older pages.
// Publication/cancellation can complete after a job leaves the first page.
export async function pollJobList(api, previous, signal) {
  const first = await api('jobs', null, signal);
  const visible = new Set(first.jobs.map(job => job.id));
  const active = previous?.paginated ? previous.jobs.filter(job =>
    !visible.has(job.id) && ['queued', 'running'].includes(job.state)) : [];
  const updates = await Promise.all(active.map(job => api('jobs/' + job.id, null, signal)));
  return {first, updates:updates.map(value => value.job)};
}

export function mergeJobPoll(previous, {first, updates}) {
  if (!previous?.paginated) return first;
  const refreshed = new Map([...updates, ...first.jobs].map(job => [job.id, job]));
  const firstIds = new Set(first.jobs.map(job => job.id));
  return {...previous, jobs:[...first.jobs, ...previous.jobs
    .filter(job => !firstIds.has(job.id)).map(job => refreshed.get(job.id) || job)]};
}

export function appendJobPage(previous, page) {
  const existing = new Set((previous?.jobs || []).map(job => job.id));
  return {...page, jobs:[...(previous?.jobs || []), ...page.jobs.filter(job => !existing.has(job.id))], paginated:true};
}
