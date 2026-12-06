import { queuesForSave } from "@/lib/flows/queues.mjs";
import { scheduleStore } from "@/lib/schedules/store.mjs";
import { saveFlowWithPreparedAssistants } from "@/lib/ai/flow-assistant-events.mjs";
import { flowAssistantErrorPayload } from "@/lib/ai/assistant-event-conflicts.mjs";
import { widgetAiRequest } from "@/lib/widgets/ai-provider";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { VoiceFlowDb } from "@/lib/pgdb-voice-flows";
import {
  createVoiceApplication,
  deleteVoiceApplication,
} from "@/lib/telnyx-voice-apps";
import { listTelnyxPhoneNumbers } from "@/lib/hardphones/credentials.mjs";
import {scopeFor} from "@/lib/authz/effective.mjs";
import {requireDefinition} from "@/lib/processes/http";
import { validateFlow } from "@/lib/voice-flow-validator";
import { resolveWebhookBaseUrl } from "@/lib/webhook-base-url.mjs";
import { rebaseFlowOwnedNodeConfig } from "@/lib/voice-flow-node-rebase.mjs";
import { adminRuntimeLogger, contactCenterRuntimeLogger, platformApiLogger, platformDbLogger, runtimePayload, voiceRuntimeLogger } from "@/lib/runtime-logging.mjs";
import { withPermission } from "@/lib/authz/guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/voice/flows
 * List flows for authenticated user
 * Admin users can see all flows across the organization
 */
async function GET_handler(request, _context, authz) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const email = session.user.email;

    // Admin users can see all flows (pass null username)
    // Non-admin users only see their own flows
    const username = authz.permitted ? null : email;

    const { searchParams } = new URL(request.url);

    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const pageSize = Math.min(
      100,
      Math.max(1, parseInt(searchParams.get("pageSize") || "12", 10))
    );
    const name = searchParams.get("name") || "";

    const filters = {};
    filters.kind = searchParams.get("kind");
    const scopes=scopeFor(authz.access,"process_definitions:read");
    const selections=(scopes?.grants||[scopes]).map(s=>s?.objects?.process_definitions);
    if(!authz.can("process_definitions:read")) filters.processIds=[];
    else if(selections.every(s=>s?.mode==="list")) filters.processIds=selections.flatMap(s=>s.ids);
    if(!authz.can("call_flows:read")) filters.kind="process";
    if (name) filters.name = name;

    const pagination = { page, pageSize };

    const result = await VoiceFlowDb.listFlows(username, filters, pagination);

    const numbersByApp = new Map();
    let numbersAvailable = true;
    if (result.items.some(flow => flow.telnyx_voice_app_id)) {
      try {
        if (!process.env.TELNYX_API_KEY) throw new Error("TELNYX_API_KEY is not configured");
        const inventory = await listTelnyxPhoneNumbers({ status: null, sort: "-purchased_at" });
        for (const { connection_id, phone_number } of inventory) {
          if (!connection_id) continue;
          const appId = String(connection_id);
          if (!numbersByApp.has(appId)) numbersByApp.set(appId, []);
          numbersByApp.get(appId).push(phone_number);
        }
      } catch (error) {
        numbersAvailable = false;
        voiceRuntimeLogger.warn("flow_phone_number_inventory_failed", runtimePayload({
          route: "/api/voice/flows", operation: "list_phone_numbers", error, status: error.status,
        }));
      }
    }
    const itemsWithPhoneNumbers = result.items.map(flow => {
      const numbers = numbersByApp.get(flow.telnyx_voice_app_id) || [];
      return {
        ...flow,
        phone_numbers: numbers,
        phone_numbers_count: numbersAvailable || !flow.telnyx_voice_app_id ? numbers.length : null,
      };
    });

    return NextResponse.json({
      ok: true,
      items: itemsWithPhoneNumbers,
      total: result.total,
      page,
      pageSize,
    });
  } catch (error) {
    voiceRuntimeLogger.error("voice_flow_list_failed", runtimePayload({ route: "/api/voice/flows", error }));
    return NextResponse.json(
      { ok: false, error: error.message || "Failed to list flows" },
      { status: error.status || 500 }
    );
  }
}

/**
 * POST /api/voice/flows
 * Create a new flow
 */
async function POST_handler(request, _context, authz) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const username = session.user.email;
    const body = await request.json();

    const flowData = {
      name: body.name || "Untitled Flow",
      description: body.description || "",
      nodes: body.nodes || [],
      edges: body.edges || [],
      variables: body.globalVariables || body.variables || {},
      metadata: body.metadata || {},
    };

    const kind=flowData.metadata.flowKind;
    if(kind && !["app","call","process"].includes(kind)) return NextResponse.json({ok:false,error:"Flow kind unavailable"},{status:400});
    if(kind==="process") requireDefinition(authz,"process_definitions:update",null);
    else if(!authz.can("call_flows:create")) return NextResponse.json({ok:false,error:"Forbidden"},{status:403});
    if (flowData.nodes.length > 0) {
      const validation = validateFlow({ flowKind:kind,nodes: flowData.nodes, edges: flowData.edges }, await queuesForSave(flowData.nodes, authz));
      if (!validation.valid) {
        return NextResponse.json(
          { ok: false, error: validation.errors.join("\n"), validation },
          { status: 400 }
        );
      }
    }

    if ((flowData.nodes || []).some(node => node.data?.nodeType === "schedules")) {
      try { await scheduleStore().validateFlow(flowData.nodes); }
      catch (error) { return NextResponse.json({ ok: false, error: error.code ? error.message : "Schedule validation unavailable." }, { status: error.status || 503 }); }
    }

    if(kind==="process" || kind==="app") {
      const flow=await VoiceFlowDb.createFlow(username,flowData);
      return NextResponse.json({ok:true,flow});
    }
    const flow = await saveFlowWithPreparedAssistants(flowData.nodes, widgetAiRequest, {
      confirmations: body.assistantEventDestinationConfirmations,
      canUpdateAssistant: authz.can("ai_assistants:update"),
    }, async (preparedNodes, db) => {
      flowData.nodes = preparedNodes;

      // Generate webhook URL
      const flowId = body.id || require("crypto").randomUUID();
      const baseUrl = resolveWebhookBaseUrl({ requestUrl: request.url });
      const webhookUrl = `${baseUrl}/api/voice/webhook/incoming/${flowId}`;

      // Create Telnyx Voice Application
      let voiceApp = null;
      try {
        // Ensure name is unique for Telnyx by appending a portion of the flow ID
        const telnyxAppName = `${flowData.name} (${flowId.substring(0, 8)})`;
        // Pass flowId as SIP subdomain
        voiceApp = await createVoiceApplication(
          telnyxAppName,
          webhookUrl,
          flowId
        );
      } catch (error) {
        voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
        throw Object.assign(new Error(`Failed to create voice application: ${error.message}`), { status: error.status || 500 });
      }

      // Create flow with voice app ID
      flowData.id = flowId;
      flowData.telnyx_voice_app_id = voiceApp.id;
      flowData.webhook_url = webhookUrl;
      flowData.nodes = rebaseFlowOwnedNodeConfig(flowData.nodes, {
        baseUrl,
        flowId,
        voiceApplicationId: voiceApp.id,
      });

      return await VoiceFlowDb.createFlow(username, flowData, { db });
    });

    return NextResponse.json({
      ok: true,
      flow,
    });
  } catch (error) {
    voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
    return NextResponse.json(
      flowAssistantErrorPayload(error, "Failed to create flow"),
      { status: error.status || 500 }
    );
  }
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const GET = withPermission(["call_flows:read","process_definitions:read"], GET_handler, { route: "/api/voice/flows" });
export const POST = withPermission(["call_flows:create","process_definitions:update"], POST_handler, { route: "/api/voice/flows" });
