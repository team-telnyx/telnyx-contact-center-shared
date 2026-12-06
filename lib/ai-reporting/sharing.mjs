import { z } from 'zod';
import { readReport, uuid, assertSourceDefinition } from './store.mjs';
import { fail, parseSpec } from './spec.mjs';
import { reportingAccess, assertSpecAccess } from './access.mjs';

export async function shareRecipients(pool,scope) {
  const users=(await pool.query(`SELECT id,COALESCE(NULLIF(trim(concat_ws(' ',first_name,last_name)),''),username,id) name,
    COALESCE(agent_groups,'{}') teams FROM users WHERE active IS DISTINCT FROM false ORDER BY name,id LIMIT 2001`)).rows;
  const visible=users.filter(u=>!scope.restricted || scope.agentIds==null || scope.agentIds.includes(u.id) || scope.selfId===u.id);
  const teams=(await pool.query('SELECT id,name FROM agent_groups ORDER BY name LIMIT 2001')).rows
    .filter(t=>(scope.reportingScopes||[scope]).every(s=>!s.restricted || (s.teamIds!=null?s.teamIds.includes(t.id):s.agentIds==null||visible.some(u=>u.teams.includes(t.id)))));
  return {users:visible.slice(0,2000).map(({id,name})=>({id,name})),teams:teams.slice(0,2000)};
}
export async function readShares(pool,id,owner,scopeHash) {
  await readReport(pool,id,owner,scopeHash);
  return {shares:(await pool.query('SELECT kind,subject_id FROM cc_ai_reporting_shares WHERE report_id=$1 ORDER BY kind,subject_id',[id])).rows};
}
export async function replaceShares(pool,id,owner,scopeHash,body,scope) {
  const parsed=z.object({version:z.number().int().positive(),shares:z.array(z.object({kind:z.enum(['user','team']),subject_id:z.string().min(1).max(200)}).strict()).max(100)}).strict().safeParse(body);
  if(!parsed.success)throw fail('Choose up to 100 users or teams to share this report.');
  const report=await readReport(pool,id,owner,scopeHash);
  await assertSpecAccess(pool,parseSpec(report.spec),scope);
  const recipients=await shareRecipients(pool,scope), allowed={user:new Set(recipients.users.map(u=>u.id)),team:new Set(recipients.teams.map(t=>t.id))};
  if(body.shares.some(s=>!allowed[s.kind].has(s.subject_id)))throw fail('A sharing recipient is unavailable.',403);
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const locked=(await db.query('SELECT version FROM cc_ai_reporting_reports WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id,owner])).rows[0];
    if(locked?.version!==body.version)throw fail('The report changed or is unavailable. Reload it before saving.',409);
    await db.query('DELETE FROM cc_ai_reporting_shares WHERE report_id=$1',[id]);
    for(const s of body.shares)await db.query('INSERT INTO cc_ai_reporting_shares(report_id,kind,subject_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[id,s.kind,s.subject_id]);
    await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  return readShares(pool,id,owner,scopeHash);
}
const audience=`EXISTS(SELECT 1 FROM cc_ai_reporting_shares s WHERE s.report_id=r.id AND
  ((s.kind='user' AND s.subject_id=$1) OR (s.kind='team' AND s.subject_id=ANY(COALESCE(u.agent_groups,'{}')))))`;
export async function listShared(pool,owner,scope) {
  // Membership is read from the database, not the request's cached session.
  const rows=(await pool.query(`SELECT r.id,r.title,r.version,r.updated_at FROM cc_ai_reporting_reports r
    JOIN users u ON u.id=$1 WHERE r.owner_id<>$1 AND ${audience} ORDER BY r.updated_at DESC LIMIT 200`,[owner])).rows;
  const reports=[];
  for(const row of rows){
    try{await openShared(pool,row.id,owner,scope||(await reportingAccess(pool,owner)).scope);reports.push(row);}
    catch(error){if(![403,404].includes(error.status))throw error;}
  }
  return {reports};
}
export async function openShared(pool,id,viewer,scope) {
  const row=(await pool.query(`SELECT r.* FROM cc_ai_reporting_reports r JOIN users u ON u.id=$1
    WHERE r.id=$2 AND r.owner_id<>$1 AND ${audience}`,[viewer,uuid(id)])).rows[0];
  if(!row)throw fail('Shared report is unavailable.',404);
  const owner=await reportingAccess(pool,row.owner_id,'reports:share');
  if(owner.scopeHash!==row.scope_hash)throw fail('Shared report is unavailable.',403);
  await assertSourceDefinition(pool,row,row.owner_id);
  const spec=parseSpec(row.spec);
  await assertSpecAccess(pool,spec,owner.scope);
  await assertSpecAccess(pool,spec,scope);
  // Share only the definition: neither the author's conversation, revisions nor
  // snapshot. Every recipient creates a new private run with their own scope.
  return {report:{id:row.id,title:row.title,version:row.version,spec,tags:row.tags||[],messages:[],shared:true},result:null};
}

export async function listLibraryTemplates(pool,viewer,scopeHash,scope){
  const rows=(await pool.query(`SELECT r.id,r.owner_id FROM cc_ai_reporting_reports r JOIN users u ON u.id=$1
    WHERE r.is_template AND (r.owner_id=$1 OR ${audience}) ORDER BY r.updated_at DESC LIMIT 200`,[viewer])).rows,templates=[];
  for(const row of rows){try{
    const own=row.owner_id===viewer,report=own?await readReport(pool,row.id,viewer,scopeHash):(await openShared(pool,row.id,viewer,scope)).report;
    await assertSpecAccess(pool,parseSpec(report.spec),scope);
    templates.push({id:'saved:'+report.id,dataset:report.spec.dataset||'agent_time',title:report.title,spec:report.spec,description:own?'Your reusable report template.':'A reusable template shared with you.',tags:report.tags||[],custom:true});
  }catch(e){if(![403,404,422].includes(e.status))throw e;}}
  return {templates};
}
