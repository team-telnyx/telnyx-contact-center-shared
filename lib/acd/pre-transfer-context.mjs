import { createHash } from 'node:crypto';

const eventKey = (workflowId, aiCallId) => 'ai-pre-transfer:' + createHash('sha256').update(`${workflowId}:${aiCallId}`).digest('hex');
const invalid = message => Object.assign(new Error(message), { status: 400 });

/** An acknowledged packet is durable before the assistant invokes SIP transfer.
 * Reuse the Core inbox, marking receipt applied so the telephony worker does not
 * interpret this application event as a provider call-control event. */
export async function receivePreTransferContext(db, input) {
  if (!input || typeof input !== 'object' || !/^v3:[A-Za-z0-9_-]{10,500}$/.test(input.ai_call_control_id || '')) throw invalid('A real AI call control ID is required');
  if (!/^[a-f0-9-]{36}$/.test(input.workflow_id || '') || !/^assistant-[a-f0-9-]{36}$/.test(input.assistant_id || '')) throw invalid('Invalid workflow or assistant');
  if (typeof input.summary !== 'string' || input.summary.length < 5 || input.summary.length > 6000) throw invalid('Provide a concise handoff summary');
  const workflow = (await db.query('SELECT * FROM aa_workflows WHERE id=$1 AND ai_assistant_id=$2 AND is_active=true', [input.workflow_id,input.assistant_id])).rows[0];
  if (!workflow?.insight_group_id) throw Object.assign(new Error('Assistant is not linked to this active workflow'), {status:403});
  const names = new Set((await db.query(`SELECT i.slot_name FROM aa_workflow_items i JOIN aa_workflow_stages s ON s.id=i.stage_id WHERE s.workflow_id=$1 AND i.slot_name IS NOT NULL`, [workflow.id])).rows.map(r=>r.slot_name));
  const slots = {};
  for (const [name, slot] of Object.entries(input.slots || {})) {
    if (!names.has(name) || typeof slot?.value !== 'string' || !slot.value.trim()) continue;
    if (slot.value.length > 2000 || !Number.isFinite(slot.confidence) || slot.confidence < 0 || slot.confidence > 1) throw invalid('Invalid slot value or confidence');
    slots[name] = { value:slot.value.trim(), confidence:slot.confidence, source_utterance:String(slot.source_utterance || '').slice(0,2000) };
  }
  const payload = { workflow_id:workflow.id, assistant_id:workflow.ai_assistant_id, ai_call_control_id:input.ai_call_control_id,
    summary:input.summary, slots, source:'pre_transfer', expires_at:new Date(Date.now()+2*3600000).toISOString() };
  const id=eventKey(workflow.id,input.ai_call_control_id);
  const result = await db.query(`INSERT INTO acd_webhook_events(event_id,provider,event_type,payload,payload_hash,status,processed_at)
    VALUES($1,'telnyx_ai_handoff','ai.handoff.prepared',$2::jsonb,$3,'applied',now()) ON CONFLICT(event_id) DO NOTHING RETURNING event_id`,
    [id,JSON.stringify(payload),createHash('sha256').update(JSON.stringify(payload)).digest('hex')]);
  // First acknowledged packet wins. A retry cannot overwrite data consumed by an agent.
  return { accepted:true, duplicate:!result.rowCount, context_id:id, expires_in_seconds:7200 };
}

export async function readPreTransferContext(db, {workflowId,aiCallControlId}) {
  if (!workflowId || !aiCallControlId) return null;
  const row=(await db.query(`SELECT e.payload FROM acd_webhook_events e JOIN aa_workflows w ON w.id::text=e.payload->>'workflow_id'
    WHERE e.event_id=$1 AND e.provider='telnyx_ai_handoff' AND e.status='applied'
      AND w.is_active=true AND w.ai_assistant_id=e.payload->>'assistant_id'
      AND e.received_at > now()-interval '2 hours' AND (e.payload->>'expires_at')::timestamptz > now()`, [eventKey(workflowId,aiCallControlId)])).rows[0];
  return row?.payload || null;
}

/** Materialize only after the CC work item exists; never create an orphan handoff. */
export async function ensurePreTransferEvent(db, workItemId) {
  const row=(await db.query(`SELECT wi.attributes->>'ai_call_control_id' AS ai_call_control_id,w.*
    FROM acd_work_items wi JOIN aa_workflows w ON w.id::text=wi.attributes->'agent_assist_config'->>'workflow_id'
    WHERE wi.id=$1 AND w.is_active=true`,[workItemId])).rows[0];
  if (!row) return false;
  const packet=await readPreTransferContext(db,{workflowId:row.id,aiCallControlId:row.ai_call_control_id});
  if (!packet) return false;
  const client=await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`ai-pre-transfer:${workItemId}`]);
    const existing=(await client.query(`SELECT status FROM aa_ai_handoff_events WHERE work_item_id=$1 AND raw_payload->>'source'='pre_transfer' LIMIT 1`,[workItemId])).rows[0];
    if(existing) {await client.query('COMMIT');return existing.status==='pending_session';}
    await client.query(`INSERT INTO aa_ai_handoff_events(work_item_id,ai_call_control_id,insight_group_id,raw_payload,processed_slots,status)
      VALUES($1,$2,$3,$4::jsonb,$5::jsonb,'pending_session')`,[workItemId,row.ai_call_control_id,row.insight_group_id,JSON.stringify({source:'pre_transfer'}),JSON.stringify({slots:packet.slots,summary:packet.summary,sentiment:null,completedStages:[]})]);
    await client.query('COMMIT'); return true;
  } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
}
