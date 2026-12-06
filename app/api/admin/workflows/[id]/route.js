/**
 * Admin Workflow [id] API
 * GET - Get workflow by ID with stages and items
 * PUT - Update workflow (with optional insight sync)
 * DELETE - Delete workflow (with insight cleanup)
 */

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { syncWorkflowInsights, deleteWorkflowInsights } from "@/lib/telnyx-insights";
import { agentAssistRuntimePayload, workflowLogger } from "@/lib/agent-assist/logging.mjs";

import { validateTurnAnalysis, TurnAnalysisConfigError } from "@/lib/agent-assist/turn-analysis-config.mjs";
import { validateLinkedDictionary } from "@/lib/agent-assist/turn-analysis-settings.mjs";
import { withPermission } from "@/lib/authz/guard";
function normalizeWorkflowDataActionButtons(buttons) {
  if (!Array.isArray(buttons)) return [];
  return buttons
    .map((button, index) => ({
      id: String(button?.id || `data-action-${index + 1}`).trim(),
      label: String(button?.label || "Data action").trim(),
      data_action_flow_id: String(
        button?.data_action_flow_id ||
        button?.dataActionFlowId ||
        button?.flow_id ||
        button?.flowId ||
        "",
      ).trim(),
      data_action_label: String(
        button?.data_action_label ||
        button?.dataActionLabel ||
        "",
      ).trim(),
      variant: String(button?.variant || "secondary").trim(),
      one_click: Boolean(button?.one_click || button?.oneClick),
    }))
    .filter((button) => button.id && button.label && button.data_action_flow_id);
}

// GET /api/admin/workflows/[id] - Get workflow with stages and items
async function GET_handler(request, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    
    const pool = getPostgresPool();
    if (!pool) {
      return NextResponse.json(
        { error: "Database not configured" },
        { status: 503 }
      );
    }

    // Fetch workflow
    const { rows: [workflow] } = await pool.query(
      `SELECT 
        w.*,
        u.username as created_by_username
       FROM aa_workflows w
       LEFT JOIN users u ON w.created_by = u.id
       WHERE w.id = $1`,
      [id]
    );

    if (!workflow) {
      return NextResponse.json(
        { error: "Workflow not found" },
        { status: 404 }
      );
    }

    // Fetch stages
    const { rows: stages } = await pool.query(
      `SELECT * FROM aa_workflow_stages WHERE workflow_id = $1 ORDER BY order_index`,
      [id]
    );

    // Fetch items for all stages
    const stageIds = stages.map((s) => s.id);
    let items = [];
    if (stageIds.length > 0) {
      const { rows } = await pool.query(
        `SELECT * FROM aa_workflow_items WHERE stage_id = ANY($1) ORDER BY stage_id, order_index`,
        [stageIds]
      );
      items = rows;
    }

    // Group items by stage
    const itemsByStage = items.reduce((acc, item) => {
      if (!acc[item.stage_id]) acc[item.stage_id] = [];
      acc[item.stage_id].push(item);
      return acc;
    }, {});

    // Attach items to stages
    stages.forEach((stage) => {
      stage.items = itemsByStage[stage.id] || [];
    });

    workflow.stages = stages;

    return NextResponse.json({
      ok: true,
      workflow,
    });
  } catch (error) {
    workflowLogger.error("admin_workflow_error", { ...agentAssistRuntimePayload({ workflowId: typeof workflowId !== "undefined" ? workflowId : undefined, stageId: typeof stageId !== "undefined" ? stageId : undefined, itemId: typeof itemId !== "undefined" ? itemId : undefined, error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof syncErr !== "undefined" ? syncErr : undefined }) });
    return NextResponse.json(
      { error: error.message || "Failed to fetch workflow" },
      { status: 500 }
    );
  }
}

// PUT /api/admin/workflows/[id] - Update workflow
async function PUT_handler(request, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    
    const pool = getPostgresPool();
    if (!pool) {
      return NextResponse.json(
        { error: "Database not configured" },
        { status: 503 }
      );
    }

    const body = await request.json();
    const { name, description, category, is_active, llm_model, llm_fallback_model, llm_confidence_threshold, llm_reasoning_enabled, llm_max_output_tokens, ai_assistant_id, data_action_buttons, syncInsights } = body;

    // Build dynamic update query
    const updates = [];
    const values = [];
    let paramIndex = 1;

    if (name !== undefined) {
      updates.push(`name = $${paramIndex++}`);
      values.push(name.trim());
    }
    if (description !== undefined) {
      updates.push(`description = $${paramIndex++}`);
      values.push(description);
    }
    if (category !== undefined) {
      updates.push(`category = $${paramIndex++}`);
      values.push(category);
    }
    if (is_active !== undefined) {
      updates.push(`is_active = $${paramIndex++}`);
      values.push(is_active);
    }
    if (body.turn_analysis !== undefined) {
      let config;
      try {
        config = validateTurnAnalysis(body.turn_analysis);
        await validateLinkedDictionary(pool, id, config);
      } catch (error) {
        if (!(error instanceof TurnAnalysisConfigError)) throw error;
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      updates.push(`turn_analysis = $${paramIndex++}::jsonb`);
      values.push(JSON.stringify(config));
    }
    if (data_action_buttons !== undefined) {
      updates.push(`data_action_buttons = $${paramIndex++}`);
      values.push(JSON.stringify(normalizeWorkflowDataActionButtons(data_action_buttons)));
    }
    if (llm_model !== undefined) {
      // Empty = no workflow override: the Admin → AI Copilot default applies.
      updates.push(`llm_model = $${paramIndex++}`);
      values.push(typeof llm_model === "string" && llm_model.trim() ? llm_model.trim() : null);
    }
    if (llm_fallback_model !== undefined) {
      // Optional: empty = no fallback model.
      const fallbackModel = typeof llm_fallback_model === "string" ? llm_fallback_model.trim() : "";
      if (fallbackModel.length > 100) {
        return NextResponse.json(
          { error: "Invalid llm_fallback_model. Choose a model from the list or leave it empty." },
          { status: 400 }
        );
      }
      updates.push(`llm_fallback_model = $${paramIndex++}`);
      values.push(fallbackModel || null);
    }
    if (llm_reasoning_enabled !== undefined) {
      if (typeof llm_reasoning_enabled !== "boolean") {
        return NextResponse.json(
          { error: "Invalid llm_reasoning_enabled. Must be a boolean." },
          { status: 400 }
        );
      }
      updates.push(`llm_reasoning_enabled = $${paramIndex++}`);
      values.push(llm_reasoning_enabled);
    }
    if (llm_max_output_tokens !== undefined) {
      const outputCap = Number(llm_max_output_tokens);
      if (!Number.isInteger(outputCap) || outputCap < 512 || outputCap > 1200) {
        return NextResponse.json(
          { error: "Invalid llm_max_output_tokens. Must be an integer between 512 and 1200." },
          { status: 400 }
        );
      }
      updates.push(`llm_max_output_tokens = $${paramIndex++}`);
      values.push(outputCap);
    }
    if (llm_confidence_threshold !== undefined) {
      if (llm_confidence_threshold === null || llm_confidence_threshold === "") {
        return NextResponse.json(
          { error: "Invalid llm_confidence_threshold. Must be a number between 0 and 1." },
          { status: 400 }
        );
      }
      const confidenceThreshold = Number(llm_confidence_threshold);
      if (!Number.isFinite(confidenceThreshold) || confidenceThreshold < 0 || confidenceThreshold > 1) {
        return NextResponse.json(
          { error: "Invalid llm_confidence_threshold. Must be a number between 0 and 1." },
          { status: 400 }
        );
      }
      updates.push(`llm_confidence_threshold = $${paramIndex++}`);
      values.push(Math.round(confidenceThreshold * 100) / 100);
    }
    if (ai_assistant_id !== undefined) {
      updates.push(`ai_assistant_id = $${paramIndex++}`);
      values.push(ai_assistant_id);
    }

    if (updates.length === 0) {
      return NextResponse.json(
        { error: "No fields to update" },
        { status: 400 }
      );
    }

    updates.push(`updated_at = NOW()`);
    values.push(id);

    const { rows: [workflow] } = await pool.query(
      `UPDATE aa_workflows SET ${updates.join(", ")} WHERE id = $${paramIndex} RETURNING *`,
      values
    );

    if (!workflow) {
      return NextResponse.json(
        { error: "Workflow not found" },
        { status: 404 }
      );
    }

    // Sync insights if requested AND workflow has AI assistant
    let insightsSynced = false;
    if (syncInsights && workflow.ai_assistant_id) {
      try {
        // Fetch stages with items for insight generation
        const { rows: stages } = await pool.query(
          `SELECT * FROM aa_workflow_stages WHERE workflow_id = $1 ORDER BY order_index`,
          [id]
        );

        const stageIds = stages.map((s) => s.id);
        let items = [];
        if (stageIds.length > 0) {
          const { rows } = await pool.query(
            `SELECT * FROM aa_workflow_items WHERE stage_id = ANY($1) ORDER BY stage_id, order_index`,
            [stageIds]
          );
          items = rows;
        }

        // Check if workflow has slots
        const hasSlots = items.some((item) => item.type === "slot" && item.slot_name);
        
        if (hasSlots) {
          // Attach items to stages
          const itemsByStage = items.reduce((acc, item) => {
            if (!acc[item.stage_id]) acc[item.stage_id] = [];
            acc[item.stage_id].push(item);
            return acc;
          }, {});

          const workflowWithStages = {
            ...workflow,
            stages: stages.map((stage) => ({
              ...stage,
              items: itemsByStage[stage.id] || [],
            })),
          };

          // Get webhook URL
          const baseUrl = process.env.TELNYX_WEBHOOK_BASE_URL || process.env.NEXTAUTH_URL;
          if (baseUrl) {
            const webhookUrl = `${baseUrl.replace(/\/$/, "")}/api/webhooks/telnyx/conversation-insights`;
            
            workflowLogger.info("admin_workflow_operation", { ...agentAssistRuntimePayload({ workflowId: typeof workflowId !== "undefined" ? workflowId : undefined, stageId: typeof stageId !== "undefined" ? stageId : undefined, itemId: typeof itemId !== "undefined" ? itemId : undefined, error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof syncErr !== "undefined" ? syncErr : undefined }) });
            const insightResult = await syncWorkflowInsights(workflowWithStages, webhookUrl);

            // Update workflow with insight IDs
            await pool.query(
              `UPDATE aa_workflows SET
                insight_group_id = $1,
                insight_slots_id = $2,
                insight_summary_id = $3,
                insight_sentiment_id = $4
               WHERE id = $5`,
              [
                insightResult.groupId,
                insightResult.slotsInsightId,
                insightResult.summaryInsightId,
                insightResult.sentimentInsightId,
                id,
              ]
            );

            workflow.insight_group_id = insightResult.groupId;
            workflow.insight_slots_id = insightResult.slotsInsightId;
            workflow.insight_summary_id = insightResult.summaryInsightId;
            workflow.insight_sentiment_id = insightResult.sentimentInsightId;
            insightsSynced = true;
          }
        }
      } catch (syncErr) {
        workflowLogger.warn("admin_workflow_warning", { ...agentAssistRuntimePayload({ workflowId: typeof workflowId !== "undefined" ? workflowId : undefined, stageId: typeof stageId !== "undefined" ? stageId : undefined, itemId: typeof itemId !== "undefined" ? itemId : undefined, error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof syncErr !== "undefined" ? syncErr : undefined }) });
        // Don't fail the update if insight sync fails
      }
    }

    return NextResponse.json({
      ok: true,
      workflow,
      insightsSynced,
    });
  } catch (error) {
    workflowLogger.error("admin_workflow_error", { ...agentAssistRuntimePayload({ workflowId: typeof workflowId !== "undefined" ? workflowId : undefined, stageId: typeof stageId !== "undefined" ? stageId : undefined, itemId: typeof itemId !== "undefined" ? itemId : undefined, error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof syncErr !== "undefined" ? syncErr : undefined }) });
    return NextResponse.json(
      { error: error.message || "Failed to update workflow" },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/workflows/[id] - Delete workflow
async function DELETE_handler(request, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    
    const pool = getPostgresPool();
    if (!pool) {
      return NextResponse.json(
        { error: "Database not configured" },
        { status: 503 }
      );
    }

    // Fetch workflow with insight IDs for cleanup
    const { rows: [existing] } = await pool.query(
      `SELECT id, name, insight_group_id, insight_slots_id, insight_summary_id, insight_sentiment_id
       FROM aa_workflows WHERE id = $1`,
      [id]
    );

    if (!existing) {
      return NextResponse.json(
        { error: "Workflow not found" },
        { status: 404 }
      );
    }

    // Check if workflow is in use by any active sessions
    const { rows: [activeSession] } = await pool.query(
      `SELECT id FROM aa_workflow_sessions WHERE workflow_id = $1 AND status = 'in_progress' LIMIT 1`,
      [id]
    );

    if (activeSession) {
      return NextResponse.json(
        { error: "Cannot delete workflow with active sessions" },
        { status: 400 }
      );
    }

    // Clean up Telnyx insights if they exist
    let insightsDeleted = false;
    if (existing.insight_group_id || existing.insight_slots_id || 
        existing.insight_summary_id || existing.insight_sentiment_id) {
      try {
        workflowLogger.info("admin_workflow_operation", { ...agentAssistRuntimePayload({ workflowId: typeof workflowId !== "undefined" ? workflowId : undefined, stageId: typeof stageId !== "undefined" ? stageId : undefined, itemId: typeof itemId !== "undefined" ? itemId : undefined, error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof syncErr !== "undefined" ? syncErr : undefined }) });
        await deleteWorkflowInsights(existing);
        insightsDeleted = true;
      } catch (cleanupErr) {
        // Log but don't fail deletion if insight cleanup fails
        workflowLogger.warn("admin_workflow_warning", { ...agentAssistRuntimePayload({ workflowId: typeof workflowId !== "undefined" ? workflowId : undefined, stageId: typeof stageId !== "undefined" ? stageId : undefined, itemId: typeof itemId !== "undefined" ? itemId : undefined, error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof syncErr !== "undefined" ? syncErr : undefined }) });
      }
    }

    // Delete workflow (cascade will remove stages, items, and sessions)
    await pool.query(`DELETE FROM aa_workflows WHERE id = $1`, [id]);

    return NextResponse.json({
      ok: true,
      message: "Workflow deleted successfully",
      insightsDeleted,
    });
  } catch (error) {
    workflowLogger.error("admin_workflow_error", { ...agentAssistRuntimePayload({ workflowId: typeof workflowId !== "undefined" ? workflowId : undefined, stageId: typeof stageId !== "undefined" ? stageId : undefined, itemId: typeof itemId !== "undefined" ? itemId : undefined, error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : typeof syncErr !== "undefined" ? syncErr : undefined }) });
    return NextResponse.json(
      { error: error.message || "Failed to delete workflow" },
      { status: 500 }
    );
  }
}

// Phase 0 hardening: every export goes through the permission guard (the internal documentation).
export const GET = withPermission("workflows:read", GET_handler, { route: "/api/admin/workflows/[id]" });
export const PUT = withPermission("workflows:update", PUT_handler, { route: "/api/admin/workflows/[id]" });
export const DELETE = withPermission("workflows:delete", DELETE_handler, { route: "/api/admin/workflows/[id]" });
