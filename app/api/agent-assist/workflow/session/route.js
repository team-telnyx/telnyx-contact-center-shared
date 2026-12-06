/**
 * Agent Assist Workflow - Session API
 * GET - Get current workflow session state
 */

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { agentAssistRuntimePayload, workflowLogger } from "@/lib/agent-assist/logging.mjs";
import { withPermission } from "@/lib/authz/guard";

// GET /api/agent-assist/workflow/session?interactionId=xxx - Get session state
async function GET_handler(request) {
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

    const { searchParams } = new URL(request.url);
    const interactionId = searchParams.get("interactionId");
    const sessionId = searchParams.get("sessionId");

    if (!interactionId && !sessionId) {
      return NextResponse.json(
        { error: "interactionId or sessionId is required" },
        { status: 400 }
      );
    }

    // Find session
    let workflowSession;
    if (sessionId) {
      const { rows: [s] } = await pool.query(
        `SELECT * FROM aa_workflow_sessions WHERE id = $1`,
        [sessionId]
      );
      workflowSession = s;
    } else {
      const { rows: [s] } = await pool.query(
        `SELECT * FROM aa_workflow_sessions WHERE work_item_id::text = $1`,
        [interactionId]
      );
      workflowSession = s;
    }

    if (!workflowSession) {
      return NextResponse.json({
        ok: true,
        session: null,
        message: "No workflow session found",
      });
    }

    // Get complete session state
    const sessionState = await getWorkflowSessionState(pool, workflowSession.id);

    return NextResponse.json({
      ok: true,
      session: sessionState,
    });
  } catch (error) {
    workflowLogger.error("agent_assist_workflow", agentAssistRuntimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof parseError !== "undefined" ? parseError : typeof aiErr !== "undefined" ? aiErr : undefined, sessionId: typeof sessionId !== "undefined" ? sessionId : typeof workflowSession !== "undefined" ? workflowSession?.id : undefined, interactionId: typeof interactionId !== "undefined" ? interactionId : undefined, workflowId: typeof workflowId !== "undefined" ? workflowId : typeof workflow !== "undefined" ? workflow?.id : undefined, itemId: typeof itemId !== "undefined" ? itemId : typeof id !== "undefined" ? id : undefined, slotName: typeof slotName !== "undefined" ? slotName : typeof name !== "undefined" ? name : undefined, language: typeof language !== "undefined" ? language : typeof targetLanguage !== "undefined" ? targetLanguage : undefined, provider: typeof provider !== "undefined" ? provider : "telnyx", reason: typeof reason !== "undefined" ? reason : undefined, status: typeof status !== "undefined" ? status : undefined, statusCode: typeof response !== "undefined" ? response?.status : undefined }));
    return NextResponse.json(
      { error: error.message || "Failed to get workflow session" },
      { status: 500 }
    );
  }
}

/**
 * Helper function to get complete workflow session state
 */
async function getWorkflowSessionState(pool, sessionId) {
  // Get session with interaction and agent info
  const { rows: [session] } = await pool.query(
    `SELECT s.*, 
            w.name as workflow_name, 
            w.category as workflow_category,
            CASE WHEN w.turn_analysis->>'intent_source'='slot' THEN w.turn_analysis->>'slot_item_id' END AS intent_item_id,
            w.llm_confidence_threshold as workflow_confidence_threshold,
	            w.data_action_buttons,
	            i.agent_username,
	            jsonb_build_object(
	              'transcriptions', COALESCE(s.transcriptions, '[]'::jsonb),
	              'suggestions', COALESCE(s.suggestions, '[]'::jsonb),
	              'workflow_session_id', s.id,
	              'updated_at', s.updated_at
	            ) AS agent_assist_history,
            u.first_name as agent_first_name,
            u.last_name as agent_last_name
     FROM aa_workflow_sessions s
     JOIN aa_workflows w ON s.workflow_id = w.id
	     LEFT JOIN acd_history_interactions i ON s.work_item_id = i.id
     LEFT JOIN users u ON i.agent_username = u.username
     WHERE s.id = $1`,
    [sessionId]
  );

  if (!session) return null;
  
  // Build agent_name from user record
  const agentName = session.agent_first_name 
    ? `${session.agent_first_name}${session.agent_last_name ? ' ' + session.agent_last_name : ''}`
    : session.agent_username || null;

  // Get stages with items
  const { rows: stages } = await pool.query(
    `SELECT * FROM aa_workflow_stages 
     WHERE workflow_id = $1 
     ORDER BY order_index`,
    [session.workflow_id]
  );

  // Get all items for this workflow
  const stageIds = stages.map(s => s.id);
  let items = [];
  if (stageIds.length > 0) {
    const { rows } = await pool.query(
      `SELECT * FROM aa_workflow_items WHERE stage_id = ANY($1) ORDER BY stage_id, order_index`,
      [stageIds]
    );
    items = rows;
  }

  // Get item statuses for this session
  const { rows: itemStatuses } = await pool.query(
    `SELECT * FROM aa_workflow_item_status WHERE session_id = $1`,
    [sessionId]
  );

  // Create item status map
  const confidenceThreshold = session.workflow_confidence_threshold ?? 0.95;
  const statusMap = itemStatuses.reduce((acc, status) => {
    acc[status.item_id] = {
      ...status,
      confidence_threshold: confidenceThreshold,
      low_confidence:
        status.status === "suggested" &&
        status.confidence_score !== null &&
        status.confidence_score !== undefined &&
        Number(status.confidence_score) < Number(confidenceThreshold),
    };
    return acc;
  }, {});

  // Attach items to stages with status
  const itemsByStage = items.reduce((acc, item) => {
    if (!acc[item.stage_id]) acc[item.stage_id] = [];
    acc[item.stage_id].push({
      ...item,
      status: statusMap[item.id] || { status: 'pending' },
    });
    return acc;
  }, {});

  stages.forEach(stage => {
    stage.items = itemsByStage[stage.id] || [];
  });

  // Calculate current stage index
  const currentStageIndex = stages.findIndex(s => s.id === session.current_stage_id);

  // Calculate completion percentage
  const totalItems = items.length;
  const completedItems = itemStatuses.filter(s => s.status === 'completed').length;
  const completionPercentage = totalItems > 0 
    ? Math.round((completedItems / totalItems) * 100)
    : 0;

  return {
    ...session,
    agent_name: agentName,
    stages,
    currentStageIndex: currentStageIndex >= 0 ? currentStageIndex : 0,
    completionPercentage,
    totalItems,
    completedItems,
  };
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const GET = withPermission("agent:self", GET_handler, { route: "/api/agent-assist/workflow/session" });
