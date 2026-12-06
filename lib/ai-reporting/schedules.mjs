import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readReport, uuid, digest } from './store.mjs';
import { parseSpec, fail } from './spec.mjs';
import { reportingAccess, assertSpecAccess } from './access.mjs';

const scheduleSchema=z.object({id:z.string().uuid().optional(),version:z.number().int().positive().optional(),
  reportId:z.string().uuid(),reportVersion:z.number().int().positive(),cadence:z.enum(['daily','weekly']),
  timezone:z.string().max(100).refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true;}catch{return false;}}),
  localTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),weekday:z.number().int().min(1).max(7),
  formats:z.array(z.enum(['pdf','csv','xlsx'])).max(3),enabled:z.boolean(),
}).strict();

// PostgreSQL resolves a nonexistent wall time by advancing across the DST gap,
// and an ambiguous wall time to the standard-time occurrence. One run per date.
export async function scheduleTimes(db,schedule,after=new Date()) {
  const {rows:[row]}=await db.query(`WITH days AS (
    SELECT d::date AS calendar_date FROM generate_series(($1::timestamptz AT TIME ZONE $2)::date-8,
      ($1::timestamptz AT TIME ZONE $2)::date+8,interval '1 day') d), times AS (
    SELECT (calendar_date+$3::time) AT TIME ZONE $2 AS run_at FROM days WHERE $4='daily' OR extract(isodow FROM calendar_date)=$5)
    SELECT min(run_at) FILTER(WHERE run_at>$1) next,max(run_at) FILTER(WHERE run_at<=$1) previous FROM times`,
  [after,schedule.timezone,schedule.local_time||schedule.localTime,schedule.cadence,schedule.weekday]);
  return row;
}
export async function listSchedules(pool,owner,scopeHash) {
  return {schedules:(await pool.query(`SELECT id,report_id,report_version,spec->>'title' title,cadence,timezone,local_time,weekday,
    formats,enabled,next_at,version,last_error,created_at FROM cc_ai_reporting_schedules
    WHERE owner_id=$1 AND scope_hash=$2 ORDER BY created_at DESC LIMIT 200`,[owner,scopeHash])).rows};
}
export async function saveSchedule(pool,owner,scopeHash,input) {
  const parsed=scheduleSchema.safeParse(input);
  if(!parsed.success || new Set(input.formats).size!==input.formats.length)throw fail('Choose a valid daily or weekly reporting schedule.');
  const body=parsed.data, access=await reportingAccess(pool,owner,'reports:schedule');
  if(access.scopeHash!==scopeHash)throw fail('Your reporting access changed. Reload the page.',403);
  const report=await readReport(pool,body.reportId,owner,scopeHash),spec=parseSpec(report.spec);
  if(report.version!==body.reportVersion)throw fail('The report changed or is unavailable. Reload it before saving.',409);
  if(spec.period==='custom' || spec.comparison?.period==='custom')throw fail('Schedules require relative reporting periods and a previous-period comparison, if selected.');
  await assertSpecAccess(pool,spec,access.scope);
  if(body.formats.length)await assertSpecAccess(pool,spec,(await reportingAccess(pool,owner,'reports:export')).scope);
  const {next}=await scheduleTimes(pool,body);
  if(body.id){
    const row=(await pool.query(`UPDATE cc_ai_reporting_schedules SET report_id=$4,report_version=$5,spec=$6,operation_hash=$7,
      cadence=$8,timezone=$9,local_time=$10,weekday=$11,formats=$12,enabled=$13,next_at=$14,last_error=NULL,version=version+1,updated_at=now()
      WHERE id=$1 AND owner_id=$2 AND version=$3 AND scope_hash=$15 RETURNING *`,[uuid(body.id),owner,body.version,report.id,report.version,
      spec,access.operationHash,body.cadence,body.timezone,body.localTime,body.weekday,JSON.stringify(body.formats),body.enabled,next,scopeHash])).rows[0];
    if(!row)throw fail('The schedule changed. Reload it before saving.',409);return row;
  }
  const count=(await pool.query('SELECT count(*)::int n FROM cc_ai_reporting_schedules WHERE owner_id=$1',[owner])).rows[0].n;
  if(count>=100)throw fail('You can keep up to 100 reporting schedules.',422);
  return (await pool.query(`INSERT INTO cc_ai_reporting_schedules(id,owner_id,report_id,report_version,spec,scope_hash,operation_hash,
    cadence,timezone,local_time,weekday,formats,enabled,next_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
  [randomUUID(),owner,report.id,report.version,spec,scopeHash,access.operationHash,body.cadence,body.timezone,body.localTime,body.weekday,JSON.stringify(body.formats),body.enabled,next])).rows[0];
}
export async function scheduleAction(pool,id,owner,scopeHash,{version,action}) {
  if(!['pause','resume','delete'].includes(action)||!Number.isInteger(version))throw fail('Choose a valid schedule action.');
  const current=(await pool.query('SELECT * FROM cc_ai_reporting_schedules WHERE id=$1 AND owner_id=$2 AND scope_hash=$3',[uuid(id),owner,scopeHash])).rows[0];
  if(!current)throw fail('Schedule not found.',404);
  const access=await reportingAccess(pool,owner,'reports:schedule');
  if(action==='resume'){
    if(access.scopeHash!==scopeHash || access.operationHash!==current.operation_hash)throw fail('Schedule permissions changed. Save a new schedule under your current scope.',403);
    await assertSpecAccess(pool,parseSpec(current.spec),access.scope);
    if(current.formats.length)await assertSpecAccess(pool,parseSpec(current.spec),(await reportingAccess(pool,owner,'reports:export')).scope);
  }
  const next=(await scheduleTimes(pool,current)).next;
  const db=await pool.connect();
  try {
    await db.query('BEGIN');
    const locked=(await db.query('SELECT version FROM cc_ai_reporting_schedules WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id,owner])).rows[0];
    if(locked?.version!==version)throw fail('The schedule changed. Reload it before saving.',409);
    if(action!=='resume')await db.query(`UPDATE cc_ai_reporting_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END
      WHERE schedule_id=$1 AND state IN ('queued','running')`,[id]);
    if(action==='delete')await db.query('DELETE FROM cc_ai_reporting_schedules WHERE id=$1',[id]);
    else await db.query('UPDATE cc_ai_reporting_schedules SET enabled=$2,next_at=$3,version=version+1,updated_at=now(),last_error=NULL WHERE id=$1',[id,action==='resume',next]);
    await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  return {ok:true};
}
export async function enqueueDueSchedules(pool,now=new Date()) {
  const db=await pool.connect();let queued=0;
  try{
    await db.query('BEGIN');
    const due=(await db.query(`SELECT * FROM cc_ai_reporting_schedules WHERE enabled AND next_at<=$1 ORDER BY next_at LIMIT 20 FOR UPDATE SKIP LOCKED`,[now])).rows;
    for(const s of due){
      let access;
      try{
        access=await reportingAccess(pool,s.owner_id,'reports:schedule');
        if(access.scopeHash!==s.scope_hash||access.operationHash!==s.operation_hash)throw fail('Schedule permissions changed. Save a new schedule under your current scope.',403);
        await assertSpecAccess(pool,parseSpec(s.spec),access.scope);
        if(s.formats.length)await assertSpecAccess(pool,parseSpec(s.spec),(await reportingAccess(pool,s.owner_id,'reports:export')).scope);
      }catch(e){
        if(!e.status)throw e;
        await db.query('UPDATE cc_ai_reporting_schedules SET enabled=false,last_error=$2,version=version+1 WHERE id=$1',[s.id,e.message]);continue;
      }
      // Serialize per-owner enqueue limits across browser requests and schedules.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,741972))',[s.owner_id]);
      const pending=(await db.query("SELECT count(*)::int n FROM cc_ai_reporting_jobs WHERE owner_id=$1 AND state IN ('queued','running')",[s.owner_id])).rows[0].n;
      if(pending>=4)continue;
      const {next,previous}=await scheduleTimes(db,s,now),id=randomUUID();
      await db.query(`INSERT INTO cc_ai_reporting_jobs(id,owner_id,request_id,request_hash,scope_hash,kind,spec,formats,schedule_id,scheduled_for)
        VALUES($1,$2,$1,$3,$4,'run',$5,$6,$7,$8) ON CONFLICT(schedule_id,scheduled_for) DO NOTHING`,
      [id,s.owner_id,digest([s.id,previous]),s.scope_hash,s.spec,JSON.stringify(s.formats),s.id,previous]);
      await db.query('UPDATE cc_ai_reporting_schedules SET next_at=$2,last_error=NULL WHERE id=$1',[s.id,next]);queued++;
    }
    await db.query('COMMIT');return queued;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
