export const JOB_PERMISSIONS = Object.freeze({
  import: 'workforce:import',
  native_history: 'workforce:import',
  sample: 'workforce:import',
  forecast: 'workforce:forecast',
  schedule: 'workforce:schedule'
});

export function canCancelJob(job, actorId, can) {
  return actorId != null && String(job.created_by) === String(actorId)
    && ['queued', 'running'].includes(job.status)
    && Object.hasOwn(JOB_PERMISSIONS, job.kind) && can(JOB_PERMISSIONS[job.kind]);
}
