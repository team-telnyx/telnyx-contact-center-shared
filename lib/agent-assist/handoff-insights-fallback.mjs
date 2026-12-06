import { workflowAssistantApiKey } from '../ai/workflow-assistant-account.mjs';
import { buildTelnyxV2Url } from '../telnyx.js';

/** Read only the completed results for this exact assistant, AI leg and group. */
export async function readTransferredInsights({ aiCallControlId, assistantId, groupId, insightIds, apiKey }, request = fetch) {
  async function get(path) {
    const response = await request(buildTelnyxV2Url(path), {
      headers: { Authorization: `Bearer ${apiKey}` }, cache: 'no-store', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Telnyx handoff lookup failed (${response.status})`);
    return (await response.json()).data;
  }
  const params = new URLSearchParams({ 'metadata->call_control_id': `eq.${aiCallControlId}`, 'metadata->assistant_id': `eq.${assistantId}`, 'page[size]': '2' });
  const conversations = await get(`/ai/conversations?${params}`);
  if (!Array.isArray(conversations) || conversations.length !== 1) return null;
  const conversation = conversations[0];
  if (conversation.metadata?.call_control_id !== aiCallControlId || conversation.metadata?.assistant_id !== assistantId) return null;
  const rows = await get(`/ai/conversations/${encodeURIComponent(conversation.id)}/conversations-insights`);
  const result = rows?.find(row => row.status === 'completed' && row.insight_group_id === groupId &&
    insightIds.every(id => row.conversation_insights?.some(insight => insight.insight_id === id)));
  if (!result) return null;
  return {
    source: 'telnyx_api',
    data: { id: result.id, event_type: 'conversation_insight_result', payload: {
      conversation_id: conversation.id, insight_group_id: groupId,
      metadata: { call_control_id: aiCallControlId, assistant_id: assistantId },
      results: result.conversation_insights.filter(insight => insightIds.includes(insight.insight_id)),
    } },
  };
}

const attempts = new Map();
/** Bounded polling fallback. No new analysis is generated and no conversation is changed. */
export async function ensureTransferredInsightsEvent(db, workItemId, {signal} = {}) {
  if (!db || !workItemId) return false;
  const prior = attempts.get(workItemId);
  if (prior?.pending) return prior.pending;
  if (prior?.next > Date.now()) return false;
  if (attempts.size >= 1000) attempts.delete(attempts.keys().next().value);
  const pending = (async () => {
    const { rows: [row] } = await db.query(
      `SELECT wi.attributes->>'ai_call_control_id' AS ai_call_control_id, w.*
         FROM acd_work_items wi JOIN aa_workflows w ON w.id::text=wi.attributes->'agent_assist_config'->>'workflow_id'
        WHERE wi.id=$1 AND w.is_active=true`, [workItemId]);
    if (!row?.ai_call_control_id || !row.ai_assistant_id || !row.insight_group_id) return false;
    const request = (url, options) => fetch(url, {...options, ...(signal ? {signal} : {})});
    const apiKey = await workflowAssistantApiKey(row.ai_assistant_id, { db, request });
    const raw = await readTransferredInsights({ aiCallControlId: row.ai_call_control_id, assistantId: row.ai_assistant_id,
      groupId: row.insight_group_id, insightIds: [row.insight_slots_id, row.insight_summary_id, row.insight_sentiment_id], apiKey }, request);
    if (!raw) return false;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ai-insights-fallback:${workItemId}`]);
      const { rows: [existing] } = await client.query(`SELECT id,status FROM aa_ai_handoff_events WHERE work_item_id=$1 AND insight_group_id=$2 AND COALESCE(raw_payload->>'source','') <> 'pre_transfer' ORDER BY created_at DESC LIMIT 1`, [workItemId,row.insight_group_id]);
      if (existing) { await client.query('COMMIT'); return existing.status === 'pending_session'; }
      await client.query(`INSERT INTO aa_ai_handoff_events(work_item_id,ai_call_control_id,insight_group_id,raw_payload,status)
        VALUES($1,$2,$3,$4::jsonb,'pending_session')`, [workItemId,row.ai_call_control_id,row.insight_group_id,JSON.stringify(raw)]);
      await client.query('COMMIT'); return true;
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  })();
  attempts.set(workItemId, { pending });
  try { return await pending; } finally { attempts.set(workItemId, { next: Date.now() + 5000 }); }
}
