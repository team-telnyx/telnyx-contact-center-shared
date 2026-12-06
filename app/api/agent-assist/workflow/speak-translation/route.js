import { recipientVoiceOptions } from "@/lib/agent-assist/translation-languages.mjs";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { enqueueTranslationSpeech } from "@/lib/agent-assist/translation-speech.mjs";
import { agentAssistRuntimePayload, translationLogger } from "@/lib/agent-assist/logging.mjs";
import { withPermission } from "@/lib/authz/guard";


function hasPrivilegedRole(roles = []) {
  return roles.includes("admin") || roles.includes("owner") || roles.includes("supervisor");
}

async function POST_handler(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const pool = getPostgresPool();
    if (!pool) {
      return NextResponse.json(
        { error: "Database not configured" },
        { status: 503 }
      );
    }

    const body = await request.json();
    const { interactionId, sourceCallControlId, text, targetLanguage, targetLeg, retry } = body;

    if (!interactionId || !sourceCallControlId || !text) {
      return NextResponse.json(
        { error: "interactionId, sourceCallControlId, and text are required" },
        { status: 400 }
      );
    }

    const { rows: [interaction] } = await pool.query(
      `SELECT i.id, i.agent_username, i.metadata, u.language, u.translation_voice, u.translation_voice_api_key_ref
         FROM acd_history_interactions i LEFT JOIN users u ON u.username = i.agent_username WHERE i.id = $1`,
      [interactionId]
    );

    if (!interaction) {
      return NextResponse.json({ error: "Interaction not found" }, { status: 404 });
    }

    const roles = session.user.roles || [];
    if (interaction.agent_username !== session.user.username && !hasPrivilegedRole(roles)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const metadata = interaction.metadata || {};
    const originalCallControlId = metadata.original_call_control_id;
    const agentCallControlId = metadata.agent_call_control_id;

    let targetCallControlId = null;
    if (targetLeg === "caller") {
      targetCallControlId = originalCallControlId;
    } else if (targetLeg === "agent") {
      targetCallControlId = agentCallControlId;
    } else if (sourceCallControlId === originalCallControlId) {
      targetCallControlId = agentCallControlId;
    } else if (sourceCallControlId === agentCallControlId) {
      targetCallControlId = originalCallControlId;
    }

    if (!targetCallControlId) {
      return NextResponse.json(
        { error: "Target call leg not available" },
        { status: 400 }
      );
    }

    const result = await enqueueTranslationSpeech(targetCallControlId, text, targetLanguage, retry,
      recipientVoiceOptions(targetLanguage, targetCallControlId === agentCallControlId ? "agent" : "caller", interaction, metadata));

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || "Failed to speak translation", retry: result.retry },
        { status: 500 }
      );
    }

    return NextResponse.json({ ok: true, chunked: result.chunked });
  } catch (error) {
    translationLogger.error("agent_assist", agentAssistRuntimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof parseError !== "undefined" ? parseError : typeof aiErr !== "undefined" ? aiErr : undefined, sessionId: typeof sessionId !== "undefined" ? sessionId : typeof workflowSession !== "undefined" ? workflowSession?.id : undefined, interactionId: typeof interactionId !== "undefined" ? interactionId : undefined, workflowId: typeof workflowId !== "undefined" ? workflowId : typeof workflow !== "undefined" ? workflow?.id : undefined, itemId: typeof itemId !== "undefined" ? itemId : typeof id !== "undefined" ? id : undefined, slotName: typeof slotName !== "undefined" ? slotName : typeof name !== "undefined" ? name : undefined, language: typeof language !== "undefined" ? language : typeof targetLanguage !== "undefined" ? targetLanguage : undefined, provider: typeof provider !== "undefined" ? provider : "telnyx", reason: typeof reason !== "undefined" ? reason : undefined, status: typeof status !== "undefined" ? status : undefined, statusCode: typeof response !== "undefined" ? response?.status : undefined }));
    return NextResponse.json(
      { error: error.message || "Failed to speak translation" },
      { status: 500 }
    );
  }
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const POST = withPermission("agent:self", POST_handler, { route: "/api/agent-assist/workflow/speak-translation" });
