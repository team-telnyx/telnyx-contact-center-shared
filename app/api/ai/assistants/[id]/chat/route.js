import { workflowAssistantApiKey } from "@/lib/ai/workflow-assistant-account.mjs";
import { NextResponse } from "next/server";
import { buildTelnyxV2Url } from "@/lib/telnyx";
import { adminRuntimeLogger, contactCenterRuntimeLogger, platformApiLogger, platformDbLogger, runtimePayload, voiceRuntimeLogger } from "@/lib/runtime-logging.mjs";

import { withPermission } from "@/lib/authz/guard";
export const dynamic = "force-dynamic";

/**
 * POST /api/ai/assistants/[id]/chat
 * Proxies chat messages to Telnyx AI Assistant Chat API
 * 
 * Body:
 *   - content: string (required) - The message to send
 *   - conversation_id: string (required) - Conversation thread ID
 *   - name: string (optional) - Display name of the user
 */
async function POST_handler(request, context) {
  try {
    const { id } = await context.params;
    const apiKey = await workflowAssistantApiKey(id);
    if (!apiKey) {
      return NextResponse.json(
        { ok: false, error: "Missing TELNYX_API_KEY" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (!id) {
      return NextResponse.json(
        { ok: false, error: "Missing assistant id" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json();
    const { content, conversation_id, name } = body;

    if (!content) {
      return NextResponse.json(
        { ok: false, error: "Missing content in request body" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (!conversation_id) {
      return NextResponse.json(
        { ok: false, error: "Missing conversation_id in request body" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Call Telnyx AI Assistant Chat API
    const chatRes = await fetch(
      buildTelnyxV2Url(`/ai/assistants/${encodeURIComponent(id)}/chat`),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          content,
          conversation_id,
          ...(name && { name }),
        }),
        cache: "no-store",
      }
    );

    if (!chatRes.ok) {
      const text = await chatRes.text();
      platformApiLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
      
      return NextResponse.json(
        {
          ok: false,
          error: `Telnyx API error: ${chatRes.status}`,
          details: text,
        },
        { status: chatRes.status >= 400 && chatRes.status < 500 ? chatRes.status : 502, headers: { "Cache-Control": "no-store" } }
      );
    }

    const data = await chatRes.json();

    return NextResponse.json(
      {
        ok: true,
        content: data.content || data.response || "",
        conversation_id,
        raw: data,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    platformApiLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
    return NextResponse.json(
      { ok: false, error: err.message || "Internal server error" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

// Phase 0 hardening: every export goes through the permission guard (the internal documentation).
export const POST = withPermission("ai_assistants:chat", POST_handler, { route: "/api/ai/assistants/[id]/chat" });
