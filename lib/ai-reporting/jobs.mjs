import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { parseSpec, fail } from './spec.mjs';
import { uuid, digest, readRun } from './store.mjs';
import { reportingAccess, assertSpecAccess, assertResultAccess } from './access.mjs';
import { executeReport } from './execute.mjs';

const publicColumns=`id,kind,spec->>'title' title,state,phase,attempts,error,run_id,format,formats,widget,schedule_id,scheduled_for,created_at,completed_at,cancel_requested`;
const jobSchema=z.object({requestId:z.string().uuid(),kind:z.enum(['run','export']),spec:z.unknown().optional(),runId:z.string().uuid().optional(),format:z.enum(['pdf','csv','xlsx']).optional(),widget:z.string().max(40).default('all')}).strict();
export async function enqueueJob(pool,owner,scopeHash,input) {
  const parsed=jobSchema.safeParse(input);if(!parsed.success)throw fail('Choose a valid background report or export.');
  const body=parsed.data,access=await reportingAccess(pool,owner,body.kind==='export'?'reports:export':'reports:read');
  if(access.scopeHash!==scopeHash)throw fail('Your reporting access changed. Reload the page.',403);
  let spec;
  if(body.kind==='export'){
    if(!body.runId||!body.format)throw fail('Choose a completed run and export format.');
    const result=await readRun(pool,body.runId,owner,scopeHash);await assertResultAccess(pool,result,access.scope);spec=result.spec;
    if(!['all','report'].includes(body.widget)&&!spec.charts.includes(body.widget))throw fail('This visualization is not in the report.');
  }else{spec=parseSpec(body.spec);await assertSpecAccess(pool,spec,access.scope);}
  const hash=digest({...body,spec}),db=await pool.connect();
  try{
    await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,741972))',[owner]);
    const existing=(await db.query(`SELECT ${publicColumns},request_hash,scope_hash FROM cc_ai_reporting_jobs WHERE owner_id=$1 AND request_id=$2`,[owner,body.requestId])).rows[0];
    if(existing){
      if(existing.request_hash!==hash||existing.scope_hash!==scopeHash)throw fail('Request ID already used with different content or permissions.',409);
      await db.query('COMMIT');delete existing.request_hash;delete existing.scope_hash;return existing;
    }
    const {rows:[count]}=await db.query(`SELECT count(*) FILTER(WHERE state IN ('queued','running'))::int pending,
      count(*) FILTER(WHERE created_at>now()-interval '1 minute')::int recent FROM cc_ai_reporting_jobs WHERE owner_id=$1`,[owner]);
    if(count.pending>=4||count.recent>=10)throw fail('Please wait before starting another background report.',429);
    const row=(await db.query(`INSERT INTO cc_ai_reporting_jobs(id,owner_id,request_id,request_hash,scope_hash,kind,spec,run_id,format,widget)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${publicColumns}`,
    [randomUUID(),owner,body.requestId,hash,scopeHash,body.kind,spec,body.kind==='export'?body.runId:null,body.kind==='export'?body.format:null,body.widget])).rows[0];
    await db.query('COMMIT');return row;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
export async function listJobs(pool,owner,scopeHash,after=null) {
  const values=[owner,scopeHash];let predicate='';
  if(after){
    const cursor=(await pool.query('SELECT created_at::text,id FROM cc_ai_reporting_jobs WHERE id=$1 AND owner_id=$2 AND scope_hash=$3',[uuid(after),owner,scopeHash])).rows[0];
    if(!cursor)throw fail('Background job cursor is unavailable.',404);
    values.push(cursor.created_at,cursor.id);predicate=' AND (created_at,id)<($3::timestamptz,$4::uuid)';
  }
  const rows=(await pool.query(`SELECT ${publicColumns} FROM cc_ai_reporting_jobs WHERE owner_id=$1 AND scope_hash=$2${predicate} ORDER BY created_at DESC,id DESC LIMIT 31`,values)).rows;
  return {jobs:rows.slice(0,30),next:rows.length>30?rows[29].id:null};
}
export async function readJob(pool,id,owner,scopeHash) {
  const row=(await pool.query(`SELECT ${publicColumns},scope_hash FROM cc_ai_reporting_jobs WHERE id=$1 AND owner_id=$2`,[uuid(id),owner])).rows[0];
  if(!row)throw fail('Background job not found.',404);
  if(row.scope_hash!==scopeHash)throw fail('Your reporting access changed. Reload the page.',403);
  delete row.scope_hash;
  row.artifacts=(await pool.query('SELECT format,expires_at,octet_length(bytes) size FROM cc_ai_reporting_artifacts WHERE job_id=$1 AND expires_at>now()',[id])).rows;
  return row;
}
export async function cancelJob(pool,id,owner,scopeHash) {
  await readJob(pool,id,owner,scopeHash);
  await pool.query(`UPDATE cc_ai_reporting_jobs SET cancel_requested=true,
    state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,phase=CASE WHEN state='queued' THEN 'cancelled' ELSE phase END
    WHERE id=$1 AND state IN ('queued','running')`,[id]);
  return readJob(pool,id,owner,scopeHash);
}
export async function downloadArtifact(pool,id,format,owner,scopeHash) {
  const job=await readJob(pool,id,owner,scopeHash);
  if(job.state!=='completed'||!job.run_id)throw fail('This background job has no completed output.',409);
  const access=await reportingAccess(pool,owner,'reports:export');
  if(access.scopeHash!==scopeHash)throw fail('Your reporting access changed. Reload the page.',403);
  await assertResultAccess(pool,await readRun(pool,job.run_id,owner,scopeHash),access.scope);
  const artifact=(await pool.query('SELECT bytes,content_type FROM cc_ai_reporting_artifacts WHERE job_id=$1 AND format=$2 AND expires_at>now()',[id,format])).rows[0];
  if(!artifact)throw fail('The export expired or is unavailable. Generate it again.',404);
  return artifact;
}
export async function claimJob(pool) {
  await pool.query("DELETE FROM cc_ai_reporting_artifacts WHERE expires_at<=now()");
  await pool.query(`UPDATE cc_ai_reporting_jobs SET state=CASE WHEN cancel_requested THEN 'cancelled' WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
    error=CASE WHEN attempts>=3 THEN 'The worker stopped repeatedly. Start a new job.' ELSE error END,lease_token=NULL,lease_until=NULL
    WHERE state='running' AND lease_until<now()`);
  const db=await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(741973)');
    const active=(await db.query("SELECT count(*)::int n FROM cc_ai_reporting_jobs WHERE state='running'")).rows[0].n;
    if(active>=2){await db.query('COMMIT');return null;}
    const row=(await db.query(`WITH candidate AS (SELECT id FROM cc_ai_reporting_jobs WHERE state='queued' AND NOT cancel_requested
      ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE cc_ai_reporting_jobs j SET state='running',phase='authorizing',attempts=attempts+1,lease_token=$1,lease_until=now()+interval '45 seconds'
      FROM candidate c WHERE j.id=c.id RETURNING j.*`,[randomUUID()])).rows[0]||null;
    await db.query('COMMIT');return row;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
export async function jobAuthorization(pool,job) {
  const permission=job.schedule_id?'reports:schedule':job.kind==='export'?'reports:export':'reports:read';
  const access=await reportingAccess(pool,job.owner_id,permission);
  if(access.scopeHash!==job.scope_hash)throw fail('Reporting permissions changed while this job was queued.',403);
  if(job.schedule_id){
    const s=(await pool.query('SELECT enabled,operation_hash FROM cc_ai_reporting_schedules WHERE id=$1',[job.schedule_id])).rows[0];
    if(!s?.enabled||s.operation_hash!==access.operationHash)throw fail('The schedule is paused or its permissions changed.',403);
  }else if(job.scheduled_for)throw fail('The schedule was deleted.',403);
  return access;
}
export async function performJob(pool,id,token,{execute=executeReport,exporter}={}) {
  const job=(await pool.query("SELECT * FROM cc_ai_reporting_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND NOT cancel_requested AND lease_until>now()",[id,token])).rows[0];
  if(!job)return false;
  try{
    const access=await jobAuthorization(pool,job);
    const phase=async value=>{
      const r=await pool.query("UPDATE cc_ai_reporting_jobs SET phase=$3 WHERE id=$1 AND lease_token=$2 AND state='running' AND NOT cancel_requested AND lease_until>now()",[id,token,value]);
      if(!r.rowCount)throw fail('Background job cancelled or reassigned.',409);
    };
    await phase('querying');
    const result=job.kind==='export'?await readRun(pool,job.run_id,job.owner_id,job.scope_hash)
      :{...await execute(pool,job.spec,access.scope,job.scheduled_for||new Date(),{background:true}),runId:job.id};
    const formats=job.kind==='export'?[job.format]:job.formats,artifacts=[];
    if(formats.length){
      const exportAccess=await reportingAccess(pool,job.owner_id,'reports:export');
      await assertResultAccess(pool,result,exportAccess.scope);await phase('exporting');
      const render=exporter||(await import('./exports.mjs')).exportReport;
      for(const format of formats){
        const artifact=await render(result,format,job.widget,{background:true});
        if(artifact.bytes.length>50*1024*1024)throw fail('The generated file exceeds 50 MB. Narrow the report.',422);
        artifacts.push({...artifact,format});
      }
    }
    const current=await jobAuthorization(pool,job);
    await assertResultAccess(pool,result,current.scope);
    if(formats.length)await assertResultAccess(pool,result,(await reportingAccess(pool,job.owner_id,'reports:export')).scope);
    await phase('saving');
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const locked=(await db.query("SELECT id FROM cc_ai_reporting_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND NOT cancel_requested AND lease_until>now() FOR UPDATE",[id,token])).rows[0];
      if(!locked)throw fail('Background job cancelled or reassigned.',409);
      if(job.kind==='run')await db.query(`INSERT INTO cc_ai_reporting_runs(id,owner_id,request_id,request_hash,scope_hash,state,spec,result,completed_at)
        VALUES($1,$2,$1,$3,$4,'completed',$5,$6,now())`,[id,job.owner_id,digest(result.spec),job.scope_hash,result.spec,JSON.stringify(result)]);
      for(const a of artifacts)await db.query('INSERT INTO cc_ai_reporting_artifacts(job_id,format,content_type,bytes) VALUES($1,$2,$3,$4)',[id,a.format,a.type,a.bytes]);
      await db.query("UPDATE cc_ai_reporting_jobs SET state='completed',phase='completed',run_id=$3,completed_at=now(),lease_until=NULL WHERE id=$1 AND lease_token=$2",[id,token,result.runId]);
      await db.query('COMMIT');return true;
    }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  }catch(e){
    await pool.query(`UPDATE cc_ai_reporting_jobs SET state=CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END,
      phase='finished',error=$3,completed_at=now(),lease_until=NULL WHERE id=$1 AND lease_token=$2 AND state='running'`,
    [id,token,e.status?e.message:'Background reporting failed. Retry or narrow the report.']);
    return false;
  }
}
