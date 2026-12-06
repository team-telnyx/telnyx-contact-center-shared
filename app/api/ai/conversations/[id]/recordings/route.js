import { withPermission } from "@/lib/authz/guard";
import { selfOnlyScope, workItemInScope } from "@/lib/authz/scope.mjs";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { buildTelnyxV2Url } from "@/lib/telnyx.js";

const json = (data, status = 200) => Response.json(data, {status, headers: {"Cache-Control": "private, no-store"}});

// Webhook envelopes may contain a JSON-encoded payload. Follow event wrappers,
// avoiding arbitrary tool arguments or transcript text as recording references.
function sessionFromEvent(value, depth = 0) {
  if (!value || depth > 6) return null;
  if (typeof value === "string") {
    try { return sessionFromEvent(JSON.parse(value), depth + 1); } catch { return null; }
  }
  if (typeof value !== "object") return null;
  const id = value.call_session_id || value.telnyx_call_session_id;
  if (typeof id === "string" && id.length) return id;
  for (const key of ["data", "payload", "call"]) {
    const nested = sessionFromEvent(value[key], depth + 1);
    if (nested) return nested;
  }
  return null;
}

async function GET_handler(request, { params }, authz) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const key = query.get("useDemoApiKey") === "true" ? process.env.TELNYX_DEMO_PORTAL_API_KEY : process.env.TELNYX_API_KEY;
  if (!key) return json({error: "Recording account unavailable"}, 503);
  const upstream = path => fetch(buildTelnyxV2Url(path), {
    headers: { Authorization: `Bearer ${key}` }, cache: "no-store", signal: request.signal,
  });
  try {
    const path = `/ai/conversations/${encodeURIComponent(id)}`;
    const response = await upstream(path);
    if (!response.ok) return json({error: "Unable to load conversation"}, response.status);
    const conversation = (await response.json()).data;
    if (conversation?.id !== id) return json({error: "Conversation not found"}, 404);
    const metadata = conversation.metadata || {};
    const scope = authz.can("recordings:read") ? authz.scope : selfOnlyScope(authz.user);
    if (scope.restricted) {
      const pool = getPostgresPool();
      // A handoff's human call session differs from the assistant session. Bind
      // access to the AI leg returned by Telnyx, never a client-supplied leg.
      const work = pool && metadata.call_control_id && (await pool.query(
        `SELECT work_item_id, queue_id, agent_id, interaction_type FROM acd_history_interactions h
          WHERE metadata->>'ai_call_control_id' = $1 OR EXISTS (
            SELECT 1 FROM acd_legs l WHERE l.work_item_id = h.work_item_id AND l.provider_call_id = $1)
          LIMIT 1`, [metadata.call_control_id],
      )).rows[0];
      if (!work || !await workItemInScope(pool, scope, work.work_item_id, {queueId: work.queue_id, agentId: work.agent_id, channel: work.interaction_type})) {
        return json({error: "Recording outside your data scope"}, 403);
      }
    }
    const channel = metadata.telnyx_conversation_channel || metadata.channel || conversation.channel;
    if (["chat", "web_chat", "sms"].includes(channel)) return json({recordings: []});
    let sessionId = metadata.call_session_id || metadata.telnyx_call_session_id || conversation.call_session_id;
    if (!sessionId) {
      const logs = await upstream(`${path}/webhook-logs?page[size]=100`);
      if (logs.ok) {
        for (const log of (await logs.json()).data || []) {
          sessionId = sessionFromEvent(log);
          if (sessionId) break;
        }
      }
      if (!sessionId && metadata.call_control_id) {
        const call = await upstream(`/calls/${encodeURIComponent(metadata.call_control_id)}`);
        if (call.ok) sessionId = sessionFromEvent(await call.json());
        else if (call.status !== 404) return json({error: "Unable to load recording metadata"}, call.status);
      }
      if (!sessionId && !logs.ok && logs.status !== 404) return json({error: "Unable to load recording metadata"}, logs.status);
    }
    if (!sessionId) return json({recordings: []});
    const list = await upstream(`/recordings?filter[call_session_id]=${encodeURIComponent(sessionId)}`);
    if (!list.ok) return json({error: "Unable to load recordings"}, list.status);
    const records = ((await list.json()).data || []).filter(r => r.id && r.call_session_id === sessionId);
    if (scope.restricted && records.length && !records.some(r => r.call_control_id === metadata.call_control_id)) {
      // The recording session must contain the same verified AI leg used for scope.
      return json({error: "Recording outside your data scope"}, 403);
    }
    const score = r => Number(Boolean(metadata.call_leg_id && r.call_leg_id === metadata.call_leg_id)) * 2 +
      Number(Boolean(metadata.call_control_id && r.call_control_id === metadata.call_control_id));
    records.sort((a,b) => score(b) - score(a) || Number(b.duration_millis || 0) - Number(a.duration_millis || 0));
    const selectedId = query.get("recording");
    if (!selectedId) return json({recordings: records.map(({id, started_at, recording_started_at, created_at, duration_millis}) => ({id, started_at, recording_started_at, created_at, duration_millis}))});
    const selected = records.find(r => r.id === selectedId);
    if (!selected) return json({error: "Recording not found"}, 404);
    const mediaUrl = selected.download_urls?.wav || selected.download_urls?.mp3;
    if (!mediaUrl) return json({error: "Recording media unavailable"}, 404);
    const range = request.headers.get("range");
    const media = await fetch(mediaUrl, {headers: range ? {Range: range} : {}, signal: request.signal, cache: "no-store"});
    if (!media.ok) return json({error: "Unable to load recording media"}, media.status);
    const headers = new Headers({"Cache-Control": "private, no-store"});
    for (const name of ["content-type","content-length","content-range","accept-ranges"]) {
      if (media.headers.has(name)) headers.set(name, media.headers.get(name));
    }
    return new Response(media.body, {status: media.status, headers});
  } catch (error) {
    if (request.signal.aborted) throw error;
    return json({error: "Unable to load recordings"}, 502);
  }
}

export const GET = withPermission(["recordings:read", "agent:self"], GET_handler, {route: "/api/ai/conversations/[id]/recordings", elevated: "recordings:read"});
