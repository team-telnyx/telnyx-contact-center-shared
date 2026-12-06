import { readPreTransferContext } from '../acd/pre-transfer-context.mjs';
/** Match AI-origin legs after a cross-application SIP transfer changes both provider IDs. */
export async function findTransferredAiWorkItemId(db, { aiCallControlId, workflowId }) {
  if (!aiCallControlId || !workflowId) return null;
  const { rows } = await db.query(
    `SELECT id FROM acd_work_items
      WHERE attributes->>'ai_call_control_id' = $1
        AND attributes->'agent_assist_config'->>'workflow_id' = $2
      LIMIT 2`, [aiCallControlId, workflowId]);
  // Ambiguous origin IDs must never disclose context to an arbitrary agent.
  return rows.length === 1 ? rows[0].id : null;
}


/** Named variable scope used by Agent Assist node mappings. Late insights are
 * applied by the insights webhook when the workflow session exists. */
export async function loadAiHandoffPrefill(db, { aiCallControlId, workflowId }) {
  if (!db || !aiCallControlId || !workflowId) return { slots: {} };
  const prepared = await readPreTransferContext(db, { workflowId, aiCallControlId });
  if (prepared) {
    const threshold = Number((await db.query('SELECT llm_confidence_threshold FROM aa_workflows WHERE id=$1',[workflowId])).rows[0]?.llm_confidence_threshold ?? 0.95);
    return { ...prepared, slots: Object.fromEntries(Object.entries(prepared.slots).filter(([,s])=>s.confidence >= threshold)) };
  }
  const { rows: [event] } = await db.query(
    `SELECT e.processed_slots, e.raw_payload, w.insight_slots_id, w.llm_confidence_threshold
       FROM aa_ai_handoff_events e JOIN aa_workflows w ON w.insight_group_id=e.insight_group_id
      WHERE e.ai_call_control_id=$1 AND w.id=$2
        AND e.status IN ('pending_session','processed')
      ORDER BY e.created_at DESC LIMIT 1`, [aiCallControlId, workflowId]);
  if (!event) return { slots: {} };
  let data = event.processed_slots;
  if (!data) {
    const payload = event.raw_payload?.data?.payload || event.raw_payload?.payload || {};
    const result = payload.results?.find(r => r.insight_id === event.insight_slots_id)?.result;
    try { data = typeof result === 'string' ? JSON.parse(result) : result; } catch { return { slots: {} }; }
  }
  const threshold = Number(event.llm_confidence_threshold ?? 0.95);
  return { slots: Object.fromEntries(Object.entries(data?.slots || {}).filter(([, slot]) =>
    slot && slot.confidence >= threshold && slot.value != null && String(slot.value).trim() !== ''
  )) };
}
