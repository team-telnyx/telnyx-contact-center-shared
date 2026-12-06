import { spawn } from 'node:child_process';
import path from 'node:path';
import { claimJob } from './jobs.mjs';
import { enqueueDueSchedules } from './schedules.mjs';

// Isolate CPU-heavy aggregation/XLSX and Chromium from the web event loop.
// PostgreSQL owns the queue; leases fence stale workers after a process crash.
export function startReportingWorker(pool,{onError=()=>{},pollMs=2000}={}) {
  let stopped=false,ticking=false,active=null;
  async function stopChild(state='cancelled') {
    if(!active)return;
    const {child,job}=active;
    await pool.query(`SELECT pg_cancel_backend(pid) FROM pg_stat_activity
      WHERE application_name=$1 AND usename=current_user AND pid<>pg_backend_pid()`,['ai-reporting:'+job.lease_token]);
    await pool.query("UPDATE cc_ai_reporting_jobs SET state=$3,phase=$3,completed_at=now(),lease_until=NULL WHERE id=$1 AND lease_token=$2 AND state='running'",[job.id,job.lease_token,state]);
    // Fence publication before asking the child to close Chromium and exit.
    child.kill('SIGTERM');
    await new Promise(resolve=>{const timer=setTimeout(()=>{child.kill('SIGKILL');resolve();},3000);child.once('exit',()=>{clearTimeout(timer);resolve();});});
    active=null;
  }
  async function tick(){
    if(stopped||ticking)return;ticking=true;
    try{
      if(active){
        const {job}=active;
        const r=await pool.query(`UPDATE cc_ai_reporting_jobs SET lease_until=now()+interval '45 seconds'
          WHERE id=$1 AND lease_token=$2 AND state='running' AND NOT cancel_requested RETURNING id`,[job.id,job.lease_token]);
        if(!r.rowCount){
          const state=(await pool.query('SELECT state FROM cc_ai_reporting_jobs WHERE id=$1 AND lease_token=$2',[job.id,job.lease_token])).rows[0]?.state;
          if(state==='running')await stopChild();
          // Completed children close their own pool before exiting.
        }
        if(active&&Date.now()-active.started>10*60*1000)await stopChild('failed');
        return;
      }
      await enqueueDueSchedules(pool);
      const job=await claimJob(pool);if(!job)return;
      const child=spawn(process.execPath,['--max-old-space-size=1024',path.join(process.cwd(),'scripts/ai-reporting-job.mjs'),job.id,job.lease_token],{
        stdio:['ignore','ignore','ignore','ipc'],env:{...process.env,POSTGRES_APPLICATION_NAME:'ai-reporting:'+job.lease_token,AUTHZ_BUS:'off'},
      });
      active={child,job,started:Date.now()};
      child.on('error',error=>onError(error));
      child.on('exit',()=>{
        if(active?.child===child)active=null;
        // A crash leaves no partial result; retry after its lease expires.
      });
    }catch(error){onError(error);}finally{ticking=false;}
  }
  const timer=setInterval(()=>void tick(),pollMs);void tick();
  return {tick,async stop(){stopped=true;clearInterval(timer);while(ticking)await new Promise(r=>setTimeout(r,20));if(active)await stopChild('queued');}};
}
