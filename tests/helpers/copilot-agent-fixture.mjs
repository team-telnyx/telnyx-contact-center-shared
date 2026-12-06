import { randomUUID } from 'node:crypto';

// A second agent answers the same transferred call and also has an unrelated
// outbound call. The offer ledger is deliberately different from the segment count.
export const agentDay = { from: '2026-10-25T00:00:00+02:00', to: '2026-10-26T00:00:00+01:00' };
export async function seedPersonalHistory(db, a, b) {
  const shared = randomUUID(), peerCall = randomUUID(), boundary = randomUUID();
  const firstQueue = randomUUID(), nextQueue = randomUUID(), unit = randomUUID(), schedule = randomUUID();
  const stamp = time => '2026-10-25T' + time + ':00Z';
  await db.query("INSERT INTO cc_queues(id,name) VALUES($1,$1),($2,$2)", [firstQueue,nextQueue]);
  await db.query(`INSERT INTO acd_work_items(id,channel,direction,state,queue_id) VALUES
    ($1,'voice','inbound','completed',$4),($2,'voice','outbound','completed',$4),($3,'voice','outbound','completed',$4)`,
    [shared,peerCall,boundary,nextQueue]);
  async function segment(work, seq, kind, owner, queue, start, answer, end, wrapup, outcome) {
    await db.query(`INSERT INTO acd_segments(id,work_item_id,seq,kind,agent_id,queue_id,started_at,answered_at,ended_at,wrapup_ended_at,outcome)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [randomUUID(),work,seq,kind,owner,queue,start,answer,end,wrapup,outcome]);
  }
  await segment(shared,1,'queue_wait',null,firstQueue,stamp('08:00'),null,stamp('08:10'),null,'answered');
  await segment(shared,2,'agent',a,firstQueue,stamp('08:10'),stamp('08:10'),stamp('08:12'),stamp('08:13'),'transferred');
  await segment(shared,3,'agent',b,nextQueue,stamp('08:12'),stamp('08:12'),stamp('08:20'),null,'completed');
  await segment(peerCall,1,'agent',b,nextQueue,stamp('09:00'),stamp('09:02'),stamp('09:12'),null,'completed');
  await segment(boundary,1,'agent',a,firstQueue,agentDay.to,agentDay.to,agentDay.to,null,'completed');
  const offerIds = [];
  for (const [i, [owner, state]] of [[a,'no_answer'],[a,'rejected'],[b,'no_answer'],[a,'no_answer'],[a,'cancelled'],[a,'cancelled']].entries()) {
    const id = randomUUID(), at = stamp('08:0'+i);
    await db.query(`INSERT INTO acd_offers(id,work_item_id,agent_id,generation,state,created_at,terminal_at,deadline_at)
      VALUES($1,$2,$3,$4,$5,$6,$6::timestamptz+interval '20 seconds',$6::timestamptz+interval '30 seconds')`,
      [id,shared,owner,i+1,state,at]);
    offerIds.push(id);
  }
  await db.query(`INSERT INTO acd_events(work_item_id,agent_id,type,payload,actor,occurred_at) VALUES
    ($1,$2,'offer_accepted',$3,'qa',$4),($1,$5,'offer_accepted',$6,'qa',$4)`,
    [shared,a,{offer_id:offerIds[4]},stamp('08:06'),b,{offer_id:offerIds[3]}]);
  await db.query("INSERT INTO wfm_units(id,name,timezone,config,created_by) VALUES($1,'QA','Europe/Warsaw','{}','qa')",[unit]);
  await db.query(`INSERT INTO wfm_schedules(id,unit_id,name,from_at,to_at,published_revision,draft,created_by)
    VALUES($1,$2,'QA',$3,$4,1,$5,'qa')`,[schedule,unit,agentDay.from,agentDay.to,{shifts:[{agentId:a,activity:'unpublished-test-activity'}]}]);
  for (const [owner,start,end,activity,paid] of [[a,'08:00','12:00','on_queue',true],[a,'12:00','12:30','meal',false],[b,'13:00','15:00','training',true]]) {
    await db.query(`INSERT INTO wfm_agent_calendar(id,unit_id,schedule_id,revision,agent_id,starts_at,ends_at,activity,data)
      VALUES($1,$2,$3,1,$4,$5,$6,$7,$8)`,[randomUUID(),unit,schedule,owner,stamp(start),stamp(end),activity,
      {shiftStart:stamp(owner===a?'08:00':'13:00'),shiftEnd:stamp(owner===a?'12:30':'15:00'),paid,timezone:'Europe/Warsaw'}]);
  }
  return {shared,peerCall,boundary,firstQueue,nextQueue,offerIds};
}
