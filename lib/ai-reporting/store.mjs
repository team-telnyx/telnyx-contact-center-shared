import { businessDataset } from './business-catalog.mjs';
import { businessAccess, assertBusinessResultAccess } from './business-access.mjs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail, parseSpec } from './spec.mjs';
import { executeReport } from './execute.mjs';
import { digest, scopeDigest } from './hash.mjs';
export { digest, scopeDigest } from './hash.mjs';
export function uuid(value) { if (!z.string().uuid().safeParse(value).success) throw fail('A valid request or report ID is required.'); return value; }
export const messagesSchema = z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) }).strict()).max(20);
export function parseMessages(value = []) {
  const result = messagesSchema.safeParse(value);
  if (!result.success) throw fail('Conversation must contain up to 20 text messages of up to 4,000 characters.');
  return result.data;
}

// Short reservation transaction; never hold a database transaction during inference.
export async function claimRequest(pool, kind, owner, requestId, requestHash, scopeHash, spec = {}) {
  const table = kind === 'plan' ? 'cc_ai_reporting_plans' : 'cc_ai_reporting_runs';
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,741970))', [owner + ':' + kind]);
    const previous = (await db.query(`SELECT * FROM ${table} WHERE owner_id=$1 AND request_id=$2`, [owner, uuid(requestId)])).rows[0];
    if (previous) {
      if (previous.request_hash !== requestHash || previous.scope_hash !== scopeHash) throw fail('Request ID already used with different content or permissions.', 409);
      if (previous.state !== 'completed') throw fail('This request is pending or failed. Check history or start a new request.', 409);
      await db.query('COMMIT'); return { previous };
    }
    const counts = (await db.query(`SELECT count(*) FILTER(WHERE created_at>now()-interval '1 minute')::int recent,
      count(*) FILTER(WHERE state='running' AND created_at>now()-interval '2 minutes')::int pending
      FROM ${table} WHERE owner_id=$1 AND created_at>now()-interval '2 minutes'`, [owner])).rows[0];
    if (counts.recent >= 10 || counts.pending >= 2) throw fail('Please wait before starting another report request.', 429);
    const id = randomUUID();
    await db.query(`INSERT INTO ${table}(id,owner_id,request_id,request_hash,scope_hash,state${kind === 'run' ? ',spec' : ''})
      VALUES($1,$2,$3,$4,$5,'running'${kind === 'run' ? ',$6::jsonb' : ''})`, [id, owner, requestId, requestHash, scopeHash, ...(kind === 'run' ? [JSON.stringify(spec)] : [])]);
    await db.query('COMMIT'); return { id };
  } catch (e) { await db.query('ROLLBACK'); throw e; } finally { db.release(); }
}
export async function createRun(pool, { owner, scope, scopeHash, copilotScopeHash, spec: input, requestId, reauthorize = async () => {} }) {
  scope={...scope,_reportingOwner:owner};
  const spec = parseSpec(input), reservation = await claimRequest(pool, 'run', owner, requestId, digest(spec), scopeHash, spec);
  if (reservation.previous) { await reauthorize(); await assertBusinessResultAccess(pool,reservation.previous.result,scope); return reservation.previous.result; }
  try {
    const result = { ...await executeReport(pool, spec, scope), runId: reservation.id, ...(copilotScopeHash && {copilotScopeHash}) };
    await reauthorize();
    await assertBusinessResultAccess(pool,result,scope);
    await pool.query("UPDATE cc_ai_reporting_runs SET state='completed',result=$2::jsonb,completed_at=now() WHERE id=$1", [reservation.id, JSON.stringify(result)]);
    return result;
  } catch (e) { await pool.query("UPDATE cc_ai_reporting_runs SET state='failed' WHERE id=$1", [reservation.id]); throw e; }
}
export async function readRun(pool, id, owner, scopeHash) {
  const row = (await pool.query("SELECT * FROM cc_ai_reporting_runs WHERE id=$1 AND owner_id=$2", [uuid(id), owner])).rows[0];
  if (!row) throw fail('Report run not found.', 404);
  if (row.scope_hash !== scopeHash) throw fail('Permissions or team membership changed. Run this report again to view current authorized results.', 403);
  if (row.state !== 'completed') throw fail('This report did not complete. Start a new run.', 409);
  if (row.result.copilotScopeHash) {
    const {reportingAccess,canReportDataset} = await import('./access.mjs');
    const current = await reportingAccess(pool,owner,'reports:ai');
    if (row.result.copilotScopeHash !== current.operationHash || !canReportDataset(current,row.spec.dataset || 'agent_time'))
      throw fail('Supervisor reporting access changed. Run the report again.',403);
  }
  if(businessDataset(row.spec)){const {reportingAccess}=await import('./access.mjs');const access=await reportingAccess(pool,owner);await assertBusinessResultAccess(pool,row.result,access.scope);}
  return row.result;
}
export async function listRuns(pool, owner, scopeHash, after = null) {
  const params = [owner,scopeHash]; let cursor = '';
  if (after) {
    const previous = (await pool.query('SELECT created_at::text,id FROM cc_ai_reporting_runs WHERE id=$1 AND owner_id=$2 AND scope_hash=$3',[uuid(after),owner,scopeHash])).rows[0];
    if (!previous) throw fail('Run history cursor is unavailable.',404);
    params.push(previous.created_at,previous.id); cursor=' AND (created_at,id)<($3::timestamptz,$4::uuid)';
  }
  const rows=(await pool.query(`SELECT id,spec,state,created_at,completed_at FROM cc_ai_reporting_runs WHERE owner_id=$1 AND scope_hash=$2${cursor} ORDER BY created_at DESC,id DESC LIMIT 31`,params)).rows;
  const visible=[];
  for(const row of rows.slice(0,30)){try{if(businessDataset(row.spec)){if(row.state==='completed')await readRun(pool,row.id,owner,scopeHash);else{const {reportingAccess}=await import('./access.mjs');await businessAccess(pool,(await reportingAccess(pool,owner)).scope,row.spec.dataset);}}visible.push(row);}catch(e){if(![403,422].includes(e.status))throw e;}}
  return { runs:visible, next:rows.length>30 ? rows[29].id : null };
}
export async function assertSourceDefinition(pool,row,owner) {
  if(!businessDataset(row.spec))return;
  const {reportingAccess}=await import('./access.mjs');
  const access=await reportingAccess(pool,owner),source=await businessAccess(pool,access.scope,row.spec.dataset);
  if(source.hash!==row.source_policy_hash)throw fail('Source permissions changed. Create a new report under the current scope.',403);
}
export async function listReports(pool,owner,scopeHash){
  const rows=(await pool.query('SELECT id,title,version,created_at,updated_at,spec,source_policy_hash,is_template,tags FROM cc_ai_reporting_reports WHERE owner_id=$1 AND scope_hash=$2 ORDER BY updated_at DESC LIMIT 200',[owner,scopeHash])).rows,reports=[];
  for(const row of rows){try{await assertSourceDefinition(pool,row,owner);const {spec:_spec,source_policy_hash:_hash,...item}=row;reports.push(item);}catch(e){if(![403,422].includes(e.status))throw e;}}
  return {reports};
}
export async function readReport(pool, id, owner, scopeHash) {
  const row=(await pool.query('SELECT * FROM cc_ai_reporting_reports WHERE id=$1 AND owner_id=$2',[uuid(id),owner])).rows[0];
  if (!row) throw fail('Report not found.',404);
  if (row.scope_hash !== scopeHash) throw fail('Reporting permissions changed. Create a new report under your current scope.',403);
  await assertSourceDefinition(pool,row,owner);
  return row;
}
function revisionNumber(value) {
  const version=Number(value);
  if (!Number.isSafeInteger(version) || version<1) throw fail('A valid report revision is required.');
  return version;
}
export async function listRevisions(pool, id, owner, scopeHash, before = null) {
  const report=await readReport(pool,id,owner,scopeHash);
  const values=[report.id,scopeHash], predicate=before ? ` AND version<$${values.push(revisionNumber(before))}` : '';
  const rows=(await pool.query(`SELECT version,title,run_id,restored_from,created_at FROM cc_ai_reporting_report_revisions WHERE report_id=$1 AND scope_hash=$2${predicate} ORDER BY version DESC LIMIT 31`,values)).rows;
  return { revisions:rows.slice(0,30), currentVersion:report.version, next:rows.length>30 ? rows[29].version : null };
}
export async function readRevision(pool, id, version, owner, scopeHash) {
  const report=await readReport(pool,id,owner,scopeHash);
  const revision=(await pool.query('SELECT * FROM cc_ai_reporting_report_revisions WHERE report_id=$1 AND version=$2 AND scope_hash=$3',[report.id,revisionNumber(version),scopeHash])).rows[0];
  if (!revision) throw fail('Report revision not found.',404);
  await assertSourceDefinition(pool,revision,owner);
  return { report,revision };
}
export async function saveReport(pool, owner, body, scopeHash, { restoredFrom = null } = {}) {
  const library=z.object({isTemplate:z.boolean().optional(),tags:z.array(z.string().trim().min(1).max(50)).max(12).optional()}).safeParse({isTemplate:body.isTemplate,tags:body.tags});
  if(!library.success)throw fail('Use up to 12 tags of at most 50 characters.');
  const spec = parseSpec(body.spec), messages = parseMessages(body.messages), runId = body.runId || null;
  if (runId) {
    const run = await readRun(pool, runId, owner, scopeHash);
    if (digest(run.spec) !== digest(spec)) throw fail('Run the current report before saving its result.', 409);
  }
  let sourcePolicyHash=null;
  if(businessDataset(spec)){const {reportingAccess}=await import('./access.mjs');const access=await reportingAccess(pool,owner);sourcePolicyHash=(await businessAccess(pool,access.scope,spec.dataset)).hash;}
  const db=await pool.connect();
  try {
    await db.query('BEGIN');
    let row;
    if (body.id) {
      if (!Number.isInteger(body.version) || body.version < 1) throw fail('The report version is required.');
      const previous=(await db.query('SELECT * FROM cc_ai_reporting_reports WHERE id=$1 AND owner_id=$2 AND scope_hash=$3 FOR UPDATE',[uuid(body.id),owner,scopeHash])).rows[0];
      if (!previous || previous.version !== body.version) throw fail('The report changed or is unavailable. Reload it before saving.',409);
      // Preserve the latest pre-upgrade state too, without inventing old versions.
      await db.query(`INSERT INTO cc_ai_reporting_report_revisions(report_id,version,title,spec,messages,run_id,scope_hash,created_at,source_policy_hash)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,[previous.id,previous.version,previous.title,previous.spec,JSON.stringify(previous.messages),previous.run_id,previous.scope_hash,previous.updated_at,previous.source_policy_hash]);
      row=(await db.query(`UPDATE cc_ai_reporting_reports SET title=$3,spec=$4::jsonb,messages=$5::jsonb,run_id=$6,source_policy_hash=$7,is_template=$8,tags=$9,version=version+1,updated_at=now()
        WHERE id=$1 AND owner_id=$2 RETURNING *`,[body.id,owner,spec.title,JSON.stringify(spec),JSON.stringify(messages),runId,sourcePolicyHash,body.isTemplate??previous.is_template,JSON.stringify(body.tags??previous.tags)])).rows[0];
    } else {
      row=(await db.query(`INSERT INTO cc_ai_reporting_reports(id,owner_id,title,spec,messages,run_id,scope_hash,source_policy_hash,is_template,tags) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10) RETURNING *`,
        [randomUUID(),owner,spec.title,JSON.stringify(spec),JSON.stringify(messages),runId,scopeHash,sourcePolicyHash,body.isTemplate??false,JSON.stringify(body.tags??[])])).rows[0];
    }
    await db.query(`INSERT INTO cc_ai_reporting_report_revisions(report_id,version,title,spec,messages,run_id,scope_hash,restored_from,created_at,source_policy_hash)
      VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10)`,[row.id,row.version,row.title,JSON.stringify(row.spec),JSON.stringify(row.messages),row.run_id,row.scope_hash,restoredFrom,row.updated_at,sourcePolicyHash]);
    await db.query('COMMIT'); return row;
  } catch(error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
}

export async function deleteReport(pool,id,owner,version) {
  uuid(id);revisionNumber(version);
  const db=await pool.connect();
  try {
    await db.query('BEGIN');
    const row=(await db.query('SELECT version FROM cc_ai_reporting_reports WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id,owner])).rows[0];
    if(!row)throw fail('Report not found.',404);
    if(row.version!==Number(version))throw fail('The report changed. Reload it before deleting.',409);
    // Fence active scheduled children before the schedule FK is removed.
    await db.query(`UPDATE cc_ai_reporting_jobs SET cancel_requested=true,
      state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END
      WHERE schedule_id IN (SELECT id FROM cc_ai_reporting_schedules WHERE report_id=$1) AND state IN ('queued','running')`,[id]);
    await db.query('DELETE FROM cc_ai_reporting_reports WHERE id=$1 AND owner_id=$2',[id,owner]);
    await db.query('COMMIT');return {ok:true};
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
