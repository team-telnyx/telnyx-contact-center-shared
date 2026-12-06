import { canReadConversationCall } from "@/lib/ai/conversation-call-access.mjs";
import { workflowAssistantApiKey } from "@/lib/ai/workflow-assistant-account.mjs";
import { NextResponse } from "next/server";
import { buildTelnyxV2Url } from "@/lib/telnyx";
import { adminRuntimeLogger, contactCenterRuntimeLogger, platformApiLogger, platformDbLogger, runtimePayload, voiceRuntimeLogger } from "@/lib/runtime-logging.mjs";

import { withPermission } from "@/lib/authz/guard";
export const dynamic = "force-dynamic";

/**
 * POST /api/ai/conversations
 * Creates a new AI conversation via Telnyx API
 *
 * Body:
 *   - name: string (optional) - Conversation name
 *   - metadata: object (optional) - Custom metadata
 */
async function POST_handler(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { name, metadata } = body;
    const apiKey = await workflowAssistantApiKey(metadata?.assistant_id);
    if (!apiKey) {
      return NextResponse.json(
        { ok: false, error: "Missing TELNYX_API_KEY" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Call Telnyx AI Conversations API
    const res = await fetch(
      buildTelnyxV2Url("/ai/conversations"),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...(name && { name }),
          ...(metadata && { metadata }),
        }),
        cache: "no-store",
      }
    );

    if (!res.ok) {
      const text = await res.text();
      platformApiLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });

      return NextResponse.json(
        {
          ok: false,
          error: `Telnyx API error: ${res.status}`,
          details: text,
        },
        { status: res.status >= 400 && res.status < 500 ? res.status : 502, headers: { "Cache-Control": "no-store" } }
      );
    }

    const data = await res.json();

    // Telnyx returns { data: { id, ... } }
    const conversation = data.data || data;

    return NextResponse.json(
      {
        ok: true,
        id: conversation.id,
        name: conversation.name,
        created_at: conversation.created_at,
        metadata: conversation.metadata,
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

/**
 * GET /api/ai/conversations
 * Lists AI conversations
 */
async function GET_handler(request, _context, authz) {
  try {
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get("page") || searchParams.get("pageNumber") || "1", 10));
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get("pageSize") || searchParams.get("page[size]") || searchParams.get("limit") || "20", 10)));
    const assistantValue = String(
      searchParams.get("metadata->assistant_id") || searchParams.get("assistantId") || ""
    ).trim().replace(/^eq\./, "");
    const useDemoApiKey = searchParams.get("useDemoApiKey") === "true";
    const callControlId = String(searchParams.get("metadata->call_control_id") || "").trim().replace(/^eq\./, "");
    if (useDemoApiKey && !callControlId) {
      return NextResponse.json({ok:false,error:"An exact call identifier is required"}, {status:400,headers:{"Cache-Control":"no-store"}});
    }
    if (useDemoApiKey && !(await canReadConversationCall(callControlId, authz?.scope))) {
      return NextResponse.json({ok:false,error:"Call not found"}, {status:404,headers:{"Cache-Control":"no-store"}});
    }
    const apiKey = useDemoApiKey ? process.env.TELNYX_DEMO_PORTAL_API_KEY : await workflowAssistantApiKey(assistantValue);
    if (!apiKey) {
      return NextResponse.json(
        { ok: false, error: "Missing TELNYX_API_KEY" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const telnyxParams = new URLSearchParams();
    const order = searchParams.get("order");
    telnyxParams.set("order", ["created_at.desc", "created_at.asc", "last_message_at.desc", "last_message_at.asc"].includes(order) ? order : "last_message_at.desc");
    if (callControlId) telnyxParams.set("metadata->call_control_id", `eq.${callControlId}`);
    telnyxParams.set("page[number]", String(page));
    telnyxParams.set("page[size]", String(pageSize));
    if (assistantValue) telnyxParams.set("metadata->assistant_id", assistantValue);
    const name = String(searchParams.get("name") || "").trim();
    const id = String(searchParams.get("id") || "").trim();
    const channel = String(searchParams.get("channel") || "").trim();
    if (name) telnyxParams.set("name", `like.%${name}%`);
    if (id) telnyxParams.set("id", `eq.${id}`);
    if (channel) telnyxParams.set("metadata->telnyx_conversation_channel", `eq.${channel}`);

    const res = await fetch(
      buildTelnyxV2Url(`/ai/conversations?${telnyxParams.toString()}`),
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Prefer: "count=exact",
        },
        cache: "no-store",
      }
    );

    if (!res.ok) {
      const text = await res.text();
      platformApiLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });

      return NextResponse.json(
        {
          ok: false,
          error: `Telnyx API error: ${res.status}`,
          details: text,
        },
        { status: res.status >= 400 && res.status < 500 ? res.status : 502, headers: { "Cache-Control": "no-store" } }
      );
    }

    const data = await res.json();
    const items = data.data || data.items || [];
    // Do not expose another caller's conversation if an upstream filter is ignored.
    if (callControlId && items.some(item => item.metadata?.call_control_id !== callControlId)) {
      return NextResponse.json({ok:false,error:"Conversation call identifier mismatch"}, {status:502,headers:{"Cache-Control":"no-store"}});
    }
    const meta = data.meta || {};
    const total = Number(
      meta.total_results ?? meta.total_items ?? meta.total ?? meta.count ??
      ((items.length < pageSize) ? ((page - 1) * pageSize + items.length) : (page * pageSize + 1))
    );

    return NextResponse.json(
      {
        ok: true,
        page,
        pageSize,
        total,
        items,
        useDemoApiKey: Boolean(process.env.TELNYX_DEMO_PORTAL_API_KEY && apiKey === process.env.TELNYX_DEMO_PORTAL_API_KEY),
        meta,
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
export const GET = withPermission(["ai_insights:read","interactions:read"], GET_handler, { route: "/api/ai/conversations" });
export const POST = withPermission("ai_insights:create", POST_handler, { route: "/api/ai/conversations" });
