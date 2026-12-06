import { getPostgresPool } from "../postgres.mjs";
import { buildTelnyxV2Url } from "../telnyx.js";

/** Only an explicitly linked workflow may use the configured demo-portal account. */
export async function workflowAssistantApiKey(assistantId, { env = process.env, db = getPostgresPool(), request = fetch, allowInsightFallback = false } = {}) {
  const primary = env.TELNYX_API_KEY;
  const secondary = env.TELNYX_DEMO_PORTAL_API_KEY;
  if (!assistantId || !secondary || !db) return primary;
  const linked = await db.query("SELECT id, insight_group_id FROM aa_workflows WHERE ai_assistant_id=$1 LIMIT 1", [assistantId]);
  if (!linked.rowCount) return primary;
  const path = buildTelnyxV2Url(`/ai/assistants/${encodeURIComponent(assistantId)}`);
  const first = await request(path, { headers: { Authorization: `Bearer ${primary}` }, cache: "no-store", signal: AbortSignal.timeout(15000) });
  await first.body?.cancel();
  if (first.status !== 404) return primary;
  const other = await request(path, { headers: { Authorization: `Bearer ${secondary}` }, cache: "no-store", signal: AbortSignal.timeout(15000) });
  await other.body?.cancel();
  if (other.ok) return secondary;
  // The workflow deletion wizard removes the assistant before its Insights.
  // Only a stored group binding and exact 404s may establish that account then.
  const groupId = linked.rows?.[0]?.insight_group_id;
  if (allowInsightFallback && other.status === 404 && groupId) {
    const groupPath = buildTelnyxV2Url(`/ai/conversations/insight-groups/${encodeURIComponent(groupId)}`);
    const group = await request(groupPath, {headers: {Authorization: `Bearer ${primary}`}, cache: 'no-store', signal: AbortSignal.timeout(15000)});
    await group.body?.cancel();
    if (group.status !== 404) return primary;
    const secondaryGroup = await request(groupPath, {headers: {Authorization: `Bearer ${secondary}`}, cache: 'no-store', signal: AbortSignal.timeout(15000)});
    await secondaryGroup.body?.cancel();
    if (secondaryGroup.ok) return secondary;
  }
  return primary;
}
