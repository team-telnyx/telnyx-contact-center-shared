import { NextResponse } from "next/server";
import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { resolveWebhookBaseUrl } from "@/lib/webhook-base-url.mjs";
import { readAssistantInvite, inviteVoiceAssistant, removeVoiceAssistant, reconcileAssistantInvites } from "@/lib/acd/assistant-invites.mjs";
import { voiceControlPresentation } from "@/lib/acd/voice-endpoints.mjs";

const route = "/api/contact-center/interactions/[id]/assistant";
const failure = error => NextResponse.json({ ok: false, error: error.status ? error.message : "Could not update the assistant invitation." }, { status: error.status || 503 });
export const GET = withPermission("agent:self", async (request, { params }, authz) => {
  try {
    const pool = getPostgresPool();
    const state = await readAssistantInvite(pool, { interactionId: (await params).id, agentId: String(authz.user.id) });
    const deviceControl = await voiceControlPresentation(pool, authz.user, request);
    return NextResponse.json({ ok: true, ...state, deviceControl }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return failure(error); }
}, { route });
export const POST = withPermission("agent:self", async (request, { params }, authz) => {
  try {
    const body = await request.json().catch(() => ({}));
    const args = { interactionId: (await params).id, agentId: String(authz.user.id) };
    let invite;
    if (body.action === "invite") invite = await inviteVoiceAssistant(getPostgresPool(), { ...args, assistantId: body.assistantId, requestId: body.requestId, webhookUrl: `${resolveWebhookBaseUrl()}/api/voice/assistant-invite/events` });
    else if (body.action === "remove") { invite = await removeVoiceAssistant(getPostgresPool(), { ...args, inviteId: body.inviteId }); await reconcileAssistantInvites(getPostgresPool()); }
    else return NextResponse.json({ error: "Unsupported assistant action." }, { status: 400 });
    return NextResponse.json({ ok: true, invite }, { status: 202 });
  } catch (error) { return failure(error); }
}, { route, voiceControl: true });
