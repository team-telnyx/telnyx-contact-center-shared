import { resolveScope, selfOnlyScope, workItemInScope } from "@/lib/authz/scope.mjs";
import { readConversationPreview } from "@/lib/acd/conversation-preview.mjs";
import { channelDefinition } from "@/lib/acd/channel-registry.mjs";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { readAgentJourney } from "@/lib/contact-center/agent-customer-journey.mjs";

import { generateJourneySummary } from "@/lib/contact-center/journey-summary.mjs";

const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
async function recordFor(db, item, authz) {
  const inbound = item.direction !== "outbound";
  const codes = await db.query(
    `SELECT DISTINCT wc.name FROM acd_segments s JOIN cc_wrapup_codes wc ON wc.id=s.wrapup_code_id
     WHERE s.work_item_id=$1 ORDER BY wc.name`, [item.id]);
  let recordings = [];
  if (channelDefinition(item.channel).capabilities.recordings) {
    const scope = authz.can("recordings:read")
      ? await resolveScope(db, authz.user, authz.access, "recordings:read") : selfOnlyScope(authz.user);
    if (await workItemInScope(db, scope, item.id, { channel: item.channel, queueId: item.queue_id })) {
      recordings = (await db.query(
        `SELECT provider_recording_id, recording_url, recording_urls, format,
           started_at AS recording_started_at, ended_at AS recording_ended_at
         FROM acd_recordings WHERE work_item_id=$1 ORDER BY created_at`, [item.id])).rows;
    }
  }
  return { interaction: {
    channel: item.channel, state: item.state, direction: item.direction, created_at: item.created_at,
    terminal_at: item.terminal_at, from_number: inbound ? item.customer_address : item.cc_address,
    to_number: inbound ? item.cc_address : item.customer_address, queue_name: item.queue,
    wrapup_code_names: codes.rows.map(row => row.name), history: { artifacts: { recordings } },
  } };
}

export async function getAgentJourney(request, context, authz) {
  const { id: interactionId, contactId } = await context.params;
  const params = new URL(request.url).searchParams;
  const db = getPostgresPool();
  if (!db) return reply({ error: "Service unavailable" }, 503);
  try {
    const workId = params.get("conversation") ?? params.get("record") ?? undefined;
    const readJourney = () => readAgentJourney(db, authz, { interactionId, contactId, workId, signal: request.signal });
    if (request.method === "POST") {
      if (workId !== undefined) return reply({ error: "Invalid summary target" }, 400);
      return reply(await generateJourneySummary({ db, request, authz, readJourney, agentView: true }));
    }
    const result = await readJourney();
    if (workId === undefined) return reply(result);
    if (!params.has("conversation")) return reply(await recordFor(db, result, authz));
    const work = { ...result, read_agent_id: String(authz.user.id), can_preview_drafts: false };
    const snapshot = await readConversationPreview(db, work, { before: params.get("before") });
    snapshot.episodes = snapshot.episodes.filter(row => row.id === workId);
    const source = new URLSearchParams(contactId ? { journeyContact: contactId } : { journey: interactionId });
    for (const message of snapshot.messages) {
      for (const file of message.attachments) file.url += "?" + source;
    }
    return reply({ snapshot });
  } catch (error) {
    return reply({ error: error.status ? error.message : "Customer journey unavailable" }, error.status || 500);
  }
}
