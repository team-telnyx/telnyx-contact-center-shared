import { flowSipUri, missingSipRoute } from "@/lib/flows/sip-routing.mjs";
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
  updateVoiceApplication,
  deleteVoiceApplication,
  getVoiceApplication,
} from "@/lib/telnyx-voice-apps";
import { unassignPhoneNumberFromApp } from "@/lib/telnyx-voice-apps";
import { PgDb } from "@/lib/pgdb";
import {processPool,requireDefinition} from "@/lib/processes/http";
import { validateFlow } from "@/lib/voice-flow-validator";
import { adminRuntimeLogger, contactCenterRuntimeLogger, platformApiLogger, platformDbLogger, runtimePayload, voiceRuntimeLogger } from "@/lib/runtime-logging.mjs";
import { withPermission } from "@/lib/authz/guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/voice/flows/[id]
 * Get a single flow by ID
 * Admin users can access any flow
 */
async function GET_handler(request, { params }, authz) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    // Check if user is admin
    const id = session?.user?.id || null;
    const email = session.user.email;
    let user = null;
    if (id) user = await PgDb.findUserById(id);
    if (!user && email) user = await PgDb.findUserByUsername(email);

    // Admin users can access any flow (pass null username)
    // Non-admin users only see their own flows
    const username = authz.permitted ? null : email;
    const { id: flowId } = await params;

    const flow = await VoiceFlowDb.getFlowById(flowId, username);

    if (!flow) {
      return NextResponse.json(
        { ok: false, error: "Flow not found" },
        { status: 404 }
      );
    }

    if(flow.metadata?.flowKind==="process") requireDefinition(authz,"process_definitions:read",flowId);
    else if(!authz.can("call_flows:read")) return NextResponse.json({error:"Forbidden"},{status:403});
    if (new URL(request.url).searchParams.get("destination") === "transfer") {
      if (!authz.can("call_flows:read") || ["process", "app"].includes(flow.metadata?.flowKind)) {
        return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
      }
      const uri = await flowSipUri(flow, "username");
      return NextResponse.json({ ok: Boolean(uri), uri }, {
        status: uri ? 200 : 409, headers: { "Cache-Control": "no-store" },
      });
    }
    if(flow.metadata?.flowKind==="process"){
      flow.publication=(await processPool().query("SELECT version,retired_at FROM cc_process_versions WHERE flow_id=$1 ORDER BY version DESC LIMIT 1",[flowId])).rows[0]||null;
    }
    // Map variables to globalVariables for UI compatibility
    const flowResponse = {
      ...flow,
      globalVariables: flow.variables,
    };

    return NextResponse.json({
      ok: true,
      flow: flowResponse,
    });
  } catch (error) {
    voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
    return NextResponse.json(
      { ok: false, error: error.message || "Failed to get flow" },
      { status: error.status || 500 }
    );
  }
}

/**
 * PUT /api/voice/flows/[id]
 * Update a flow
 * Admin users can update any flow
 */
async function PUT_handler(request, { params }, authz) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    // Check if user is admin
    const id = session?.user?.id || null;
    const email = session.user.email;
    let user = null;
    if (id) user = await PgDb.findUserById(id);
    if (!user && email) user = await PgDb.findUserByUsername(email);

    // Admin users can access any flow (pass null username)
    // Non-admin users only see their own flows
    const username = authz.permitted ? null : email;
    const { id: flowId } = await params;
    const body = await request.json();

    // Get existing flow
    const existingFlow = await VoiceFlowDb.getFlowById(flowId, username);
    if (!existingFlow) {
      return NextResponse.json(
        { ok: false, error: "Flow not found" },
        { status: 404 }
      );
    }

    const kind=existingFlow.metadata?.flowKind;
    if(kind==="process") requireDefinition(authz,"process_definitions:update",flowId);
    else if(!authz.can("call_flows:update")) return NextResponse.json({ok:false,error:"Forbidden"},{status:403});
    if(body.metadata && body.metadata.flowKind!==kind) return NextResponse.json({ok:false,error:"Flow kind cannot be changed on save"},{status:409});
    const updates = {};
    if (body.name !== undefined) updates.name = body.name;
    if (body.description !== undefined) updates.description = body.description;
    if (body.nodes !== undefined) updates.nodes = body.nodes;
    if (body.edges !== undefined) updates.edges = body.edges;
    if (body.globalVariables !== undefined)
      updates.variables = body.globalVariables;
    else if (body.variables !== undefined) updates.variables = body.variables;
    if (body.metadata !== undefined) updates.metadata = body.metadata;

    if (updates.nodes !== undefined || updates.edges !== undefined) {
      const validation = validateFlow({flowKind:kind,
        nodes: updates.nodes !== undefined ? updates.nodes : existingFlow.nodes || [],
        edges: updates.edges !== undefined ? updates.edges : existingFlow.edges || [],
      }, await queuesForSave(updates.nodes ?? existingFlow.nodes ?? [], authz));
      if (!validation.valid) {
        return NextResponse.json(
          { ok: false, error: validation.errors.join("\n"), validation },
          { status: 400 }
        );
      }
    }

    if ((updates.nodes ?? existingFlow.nodes ?? []).some(node => node.data?.nodeType === "schedules")) {
      try { await scheduleStore().validateFlow(updates.nodes ?? existingFlow.nodes ?? []); }
      catch (error) { return NextResponse.json({ ok: false, error: error.code ? error.message : "Schedule validation unavailable." }, { status: error.status || 503 }); }
    }

    const flow = await saveFlowWithPreparedAssistants(updates.nodes ?? existingFlow.nodes ?? [], widgetAiRequest, {
      confirmations: body.assistantEventDestinationConfirmations,
      canUpdateAssistant: authz.can("ai_assistants:update"),
    }, async (preparedNodes, db) => {
      updates.nodes = preparedNodes;

      // Update voice application if name changed or SIP subdomain needs to be set
      if (existingFlow.telnyx_voice_app_id) {
        try {
          const voiceAppUpdates = {};

          // Update name if it changed
          // The installer looks up its managed application by deployment name.
          const managed = existingFlow.telnyx_voice_app_id === process.env.TELNYX_DEFAULT_FLOW_VOICE_APP_ID;
          if (!managed && body.name !== undefined && body.name !== existingFlow.name) {
            // Ensure name is unique for Telnyx by appending a portion of the flow ID
            voiceAppUpdates.application_name = `${body.name} (${flowId.substring(
              0,
              8
            )})`;
          }

          // Preserve a configured application subdomain. DEV and PROD may
          // share the same flow ID while intentionally using different SIP URIs.
          const application = await getVoiceApplication(existingFlow.telnyx_voice_app_id);
          Object.assign(voiceAppUpdates, missingSipRoute(application));
          if (Object.keys(voiceAppUpdates).length) {
            await updateVoiceApplication(existingFlow.telnyx_voice_app_id, voiceAppUpdates);
          }
        } catch (error) {
          voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
          // Don't fail the flow update if voice app update fails
        }
      }

      const savedFlow = await VoiceFlowDb.updateFlow(flowId, username, updates, { db });

      if (!savedFlow) throw Object.assign(new Error("Flow not found"), { status: 404 });
      return savedFlow;
    });

    // Map variables to globalVariables for UI compatibility
    const flowResponse = {
      ...flow,
      globalVariables: flow.variables,
    };

    return NextResponse.json({
      ok: true,
      flow: flowResponse,
    });
  } catch (error) {
    voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
    return NextResponse.json(
      flowAssistantErrorPayload(error, "Failed to update flow"),
      { status: error.status || 500 }
    );
  }
}

/**
 * DELETE /api/voice/flows/[id]
 * Delete a flow
 * Admin users can delete any flow
 */
async function DELETE_handler(request, { params }, authz) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    // Check if user is admin
    const id = session?.user?.id || null;
    const email = session.user.email;
    let user = null;
    if (id) user = await PgDb.findUserById(id);
    if (!user && email) user = await PgDb.findUserByUsername(email);

    // Admin users can access any flow (pass null username)
    // Non-admin users only see their own flows
    const username = authz.permitted ? null : email;
    const { id: flowId } = await params;

    // Get flow to retrieve voice app ID and phone numbers
    const flow = await VoiceFlowDb.getFlowById(flowId, username);
    if (!flow) {
      return NextResponse.json(
        { ok: false, error: "Flow not found" },
        { status: 404 }
      );
    }

    if(flow.metadata?.flowKind==="process"){requireDefinition(authz,"process_definitions:update",flowId);const active=await processPool().query("SELECT retired_at FROM cc_process_versions WHERE flow_id=$1 ORDER BY version DESC LIMIT 1",[flowId]);if(active.rowCount&&!active.rows[0].retired_at)return NextResponse.json({error:"Retire the published process before removing its definition"},{status:409});}
    // Unassign all phone numbers from the voice application
    if (flow.telnyx_voice_app_id) {
      const phoneNumbers = await VoiceFlowDb.getFlowPhoneNumbers(flowId);

      for (const phoneNumber of phoneNumbers) {
        try {
          await unassignPhoneNumberFromApp(phoneNumber.phone_number_id);
          voiceRuntimeLogger.info("runtime_diagnostic", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
        } catch (error) {
          voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
          // Continue with other phone numbers even if one fails
        }
      }

      // Delete Telnyx Voice Application
      try {
        await deleteVoiceApplication(flow.telnyx_voice_app_id);
        voiceRuntimeLogger.info("runtime_diagnostic", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
      } catch (error) {
        voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
        // Continue with flow deletion even if voice app deletion fails
      }
    }

    // Delete flow from database (cascades to phone number assignments)
    const result = await VoiceFlowDb.deleteFlow(flowId, username);

    if (!result) {
      return NextResponse.json(
        { ok: false, error: "Flow not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({
      ok: true,
      deleted: true,
    });
  } catch (error) {
    voiceRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
    return NextResponse.json(
      { ok: false, error: error.message || "Failed to delete flow" },
      { status: error.status || 500 }
    );
  }
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const GET = withPermission(["call_flows:read","process_definitions:read"], GET_handler, { route: "/api/voice/flows/[id]" });
export const PUT = withPermission(["call_flows:update","process_definitions:update"], PUT_handler, { route: "/api/voice/flows/[id]" });
export const DELETE = withPermission("call_flows:delete", DELETE_handler, { route: "/api/voice/flows/[id]" });
