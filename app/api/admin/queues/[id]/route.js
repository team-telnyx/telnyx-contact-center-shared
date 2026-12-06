import { ownedVoiceNumber } from "@/lib/telephony/dialing.mjs";
import { assignExtensionInTransaction } from "@/lib/telephony/extensions.mjs";
import { saveSlaPoliciesInTransaction } from "@/lib/acd/sla.mjs";
import { saveAdminSettings } from "@/lib/acd/utilization.mjs";
import { NextResponse } from "next/server";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { updateAssignmentPriorities } from '@/lib/contact-center/queue-assignment-priorities.mjs';
import { adminRuntimeLogger, contactCenterRuntimeLogger, platformApiLogger, platformDbLogger, runtimePayload, voiceRuntimeLogger } from "@/lib/runtime-logging.mjs";
import { withPermission } from "@/lib/authz/guard";
import { queueInScope, resolveScope } from "@/lib/authz/scope.mjs";
import { removeScopeIds } from "@/lib/authz/roles-store.mjs";


async function GET_handler(request, { params }, authz) {
  const user = authz.user;
  const pool = getPostgresPool();
  if (!pool)
    return NextResponse.json({ error: "Server not ready" }, { status: 500 });
  const resolvedParams = await params;
  const id = resolvedParams?.id;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  if (!queueInScope(authz.scope, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Get queue with user assignments
  const queueRes = await pool.query(`SELECT * FROM cc_queues WHERE id=$1`, [
    id,
  ]);
  if (!queueRes.rows?.[0])
    return NextResponse.json({ error: "Not found" }, { status: 404 });

  const queue = queueRes.rows[0];

  // Get user assignments
  const assignmentsRes = await pool.query(
    `SELECT aqa.*, u.username, u.first_name, u.last_name, u.nick 
     FROM cc_queue_user_assignments aqa
     JOIN users u ON aqa.user_id = u.id
     WHERE aqa.queue_id = $1
     ORDER BY aqa.priority DESC, u.username ASC`,
    [id],
  );

  const wrapupRes = await pool.query(
    `SELECT qwc.wrapup_code_id, w.name, w.is_active, w.is_default, w.display_order, w.description
     FROM cc_queue_wrapup_codes qwc
     JOIN cc_wrapup_codes w ON qwc.wrapup_code_id = w.id
     WHERE qwc.queue_id = $1
     ORDER BY w.display_order ASC, w.name ASC`,
    [id],
  );

  return NextResponse.json({
    ...queue,
    userAssignments: assignmentsRes.rows || [],
    wrapupCodes: wrapupRes.rows || [],
  });
}

async function PUT_handler(request, { params }, authz) {
  const user = authz.user;
  const resolvedParams = await params;
  const id = resolvedParams?.id;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  if (!queueInScope(authz.scope, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await request.json();
  if (body.sla !== undefined && !authz.can("system_settings:update")) {
    return NextResponse.json({ error: "Forbidden", permission: "system_settings:update" }, { status: 403 });
  }
  if (body.extensionAssignment !== undefined) {
    if (!authz.can("extensions:assign")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (typeof body.extensionAssignment !== "object" || !body.extensionAssignment || !("number" in body.extensionAssignment)) return NextResponse.json({ error: "Invalid extension assignment" }, { status: 400 });
  }
  if (body.assignmentPriorities !== undefined && body.userAssignments !== undefined) {
    return NextResponse.json({ error: 'Use assignmentPriorities or userAssignments, not both' }, { status: 400 });
  }
  // Routing assignments are their own grant (queues:agents.assign); the queue's settings need queues:update.
  const wantsAssignments = body.userAssignments !== undefined || body.assignmentPriorities !== undefined;
  if (wantsAssignments && (!authz.can("queues:agents.assign") || !queueInScope(await resolveScope(getPostgresPool(), authz.user, authz.access, "queues:agents.assign"), id))) {
    return NextResponse.json({ error: "Forbidden", permission: "queues:agents.assign" }, { status: 403 });
  }
  if (Object.keys(body).some((key) => key !== "userAssignments" && key !== "assignmentPriorities") && (!authz.can("queues:update") || !queueInScope(await resolveScope(getPostgresPool(), authz.user, authz.access, "queues:update"), id))) {
    return NextResponse.json({ error: "Forbidden", permission: "queues:update" }, { status: 403 });
  }

  const pool = getPostgresPool();
  if (!pool)
    return NextResponse.json({ error: "Server not ready" }, { status: 500 });

  const set = {};
  if (body.outboundNumberId !== undefined) {
    try {
      const number = await ownedVoiceNumber(body.outboundNumberId);
      set.outbound_number_id = number?.id || null;
      set.outbound_number = number?.number || null;
    } catch (error) { return NextResponse.json({error:error.message},{status:error.status || 502}); }
  }
  const maybeSet = (key, val) => {
    if (val !== undefined) set[key] = val;
  };

  maybeSet("name", body.name != null ? String(body.name).trim() : undefined);
  maybeSet(
    "display_name",
    body.displayName != null ? String(body.displayName) : undefined,
  );
  maybeSet(
    "description",
    body.description != null ? String(body.description) : undefined,
  );
  maybeSet(
    "routing_strategy",
    body.routingStrategy != null ? String(body.routingStrategy) : undefined,
  );
  maybeSet(
    "max_wait_time_secs",
    body.maxWaitTimeSecs != null ? Number(body.maxWaitTimeSecs) : undefined,
  );
  maybeSet("max_size", body.maxSize != null ? Number(body.maxSize) : undefined);
  maybeSet(
    "timeout_secs",
    body.timeoutSecs != null ? Number(body.timeoutSecs) : undefined,
  );
  if (Object.prototype.hasOwnProperty.call(body, "agentAnswerTimeoutSecs")) {
    set.agent_answer_timeout_secs =
      body.agentAnswerTimeoutSecs == null || body.agentAnswerTimeoutSecs === ""
        ? null
        : Number(body.agentAnswerTimeoutSecs);
  }
  maybeSet(
    "overflow_queue_id",
    body.overflowQueueId != null ? String(body.overflowQueueId) : undefined,
  );
  maybeSet(
    "overflow_action",
    body.overflowAction != null ? String(body.overflowAction) : undefined,
  );
  maybeSet(
    "priority",
    body.priority != null ? Number(body.priority) : undefined,
  );
  maybeSet("enabled", body.enabled != null ? Boolean(body.enabled) : undefined);
  maybeSet("active", body.active != null ? Boolean(body.active) : undefined);
  maybeSet(
    "queue_audio_media_name",
    body.queueAudioMediaName != null
      ? body.queueAudioMediaName
        ? String(body.queueAudioMediaName).trim()
        : null
      : undefined,
  );
  maybeSet(
    "queue_audio_enable_position",
    body.queueAudioEnablePosition != null
      ? Boolean(body.queueAudioEnablePosition)
      : undefined,
  );
  maybeSet(
    "queue_audio_position_interval_secs",
    body.queueAudioPositionIntervalSecs != null
      ? Number(body.queueAudioPositionIntervalSecs)
      : undefined,
  );
  maybeSet(
    "queue_audio_tts_voice",
    body.queueAudioTtsVoice != null
      ? body.queueAudioTtsVoice
        ? String(body.queueAudioTtsVoice).trim()
        : null
      : undefined,
  );
  maybeSet(
    "queue_audio_tts_voice_api_key_ref",
    body.queueAudioTtsVoiceApiKeyRef != null
      ? body.queueAudioTtsVoiceApiKeyRef
        ? String(body.queueAudioTtsVoiceApiKeyRef).trim()
        : null
      : undefined,
  );
  if (body.skillRequirements !== undefined) {
    set.skill_requirements = JSON.stringify(body.skillRequirements);
  }
  if (body.priorityRules !== undefined) {
    set.priority_rules = JSON.stringify(body.priorityRules);
  }

  // New routing engine fields
  maybeSet(
    "default_call_priority",
    body.defaultCallPriority != null
      ? Number(body.defaultCallPriority)
      : undefined,
  );
  maybeSet(
    "skill_relaxation_enabled",
    body.skillRelaxationEnabled != null
      ? Boolean(body.skillRelaxationEnabled)
      : undefined,
  );
  maybeSet(
    "skill_relaxation_after_seconds",
    body.skillRelaxationAfterSeconds != null
      ? Number(body.skillRelaxationAfterSeconds)
      : undefined,
  );
  maybeSet(
    "skill_relaxation_strategy",
    body.skillRelaxationStrategy != null
      ? String(body.skillRelaxationStrategy)
      : undefined,
  );
  maybeSet(
    "sla_answer_threshold_seconds",
    body.slaAnswerThresholdSeconds != null
      ? Number(body.slaAnswerThresholdSeconds)
      : undefined,
  );
  maybeSet(
    "sla_target_percentage",
    body.slaTargetPercentage != null
      ? Number(body.slaTargetPercentage)
      : undefined,
  );

  try {
    await saveAdminSettings(pool, { scope: "queue", id, utilization: body.utilization, actor: String(user.id) }, async (pool, afterCommit) => {
    if (body.sla !== undefined) {
      try {
        await saveSlaPoliciesInTransaction(pool, {
          queueId: id,
          revision: body.sla?.revision,
          policies: body.sla?.policies,
          actor: String(user.id),
        });
      } catch (error) {
        error.field = "sla";
        throw error;
      }
    }
    if (body.extensionAssignment !== undefined) await assignExtensionInTransaction(pool, String(user.id), {
      ...body.extensionAssignment, type: "queue", targetId: id,
    });
    if (body.assignmentPriorities !== undefined) {
      await updateAssignmentPriorities(pool, id, body.assignmentPriorities, { inTransaction: true });
    }
    if (Object.keys(set).length > 0) {
      const fields = [];
      const values = [];
      let i = 1;
      for (const [k, v] of Object.entries(set)) {
        fields.push(`${k}=$${i++}`);
        // Handle JSONB fields
        if (k === "skill_requirements" || k === "priority_rules") {
          values.push(v);
        } else {
          values.push(v);
        }
      }
      values.push(nowIso());
      values.push(id);
      const q = `UPDATE cc_queues SET ${fields.join(", ")}, updated_at=$${
        values.length - 1
      } WHERE id=$${values.length}`;
      await pool.query(q, values);
    }

    // Update user assignments if provided
    if (body.userAssignments && Array.isArray(body.userAssignments)) {
      // Delete existing assignments
      await pool.query(
        `DELETE FROM cc_queue_user_assignments WHERE queue_id=$1`,
        [id],
      );

      // Insert new assignments
      const { randomUUID: uuid } = await import("crypto");
      for (const assignment of body.userAssignments) {
        if (assignment.userId && assignment.enabled) {
          await pool.query(
            `INSERT INTO cc_queue_user_assignments (id, queue_id, user_id, priority, enabled, activated_at, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), NOW())
             ON CONFLICT (queue_id, user_id) DO UPDATE SET
               priority=EXCLUDED.priority,
               enabled=EXCLUDED.enabled,
               activated_at=CASE WHEN EXCLUDED.enabled THEN NOW() ELSE cc_queue_user_assignments.activated_at END,
               deactivated_at=CASE WHEN NOT EXCLUDED.enabled THEN NOW() ELSE cc_queue_user_assignments.deactivated_at END,
               updated_at=NOW()`,
            [
              uuid(),
              id,
              assignment.userId,
              assignment.priority || 0,
              assignment.enabled !== undefined ? assignment.enabled : true,
            ],
          );
        }
      }

      // Broadcast queue updated event if user assignments changed
      if (body.userAssignments && Array.isArray(body.userAssignments)) {
        try {
          const { broadcastToAllAgents } = await import("@/lib/sse");
          const queueRes = await pool.query(
            `SELECT * FROM cc_queues WHERE id = $1`,
            [id],
          );
          const queue = queueRes.rows?.[0];
          if (queue) {
            afterCommit.push(() => broadcastToAllAgents(
              {
                type: "queue_updated",
                queue: {
                  id: queue.id,
                  name: queue.name,
                  displayName: queue.display_name || queue.name,
                  routingStrategy: queue.routing_strategy,
                  enabled: queue.enabled,
                },
                timestamp: new Date().toISOString(),
              },
              "queue_changed",
            ));
          }
        } catch (sseError) {
          adminRuntimeLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
          // Don't fail the request if SSE fails
        }
      }
    }

    // Update wrapup code assignments if provided
    if (body.wrapupCodes && Array.isArray(body.wrapupCodes)) {
      await pool.query(
        `DELETE FROM cc_queue_wrapup_codes WHERE queue_id = $1`,
        [id],
      );

      const { randomUUID } = await import("crypto");
      for (const wrapupCodeId of body.wrapupCodes) {
        if (!wrapupCodeId) continue;
        await pool.query(
          `INSERT INTO cc_queue_wrapup_codes (id, queue_id, wrapup_code_id, created_at, updated_at)
           VALUES ($1, $2, $3, NOW(), NOW())
           ON CONFLICT (queue_id, wrapup_code_id) DO NOTHING`,
          [randomUUID(), id, wrapupCodeId],
        );
      }
    }

    return { id };
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err?.message || String(err);
    return NextResponse.json({ error: msg, field: err.field }, { status: err.status || 400 });
  }
}

async function DELETE_handler(request, { params }, authz) {
  const user = authz.user;
  const pool = getPostgresPool();
  if (!pool)
    return NextResponse.json({ error: "Server not ready" }, { status: 500 });
  const resolvedParams = await params;
  const id = resolvedParams?.id;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  if (!queueInScope(authz.scope, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Check if queue is used as overflow queue
  const overflowCheck = await pool.query(
    `SELECT COUNT(*) AS c FROM cc_queues WHERE overflow_queue_id = $1`,
    [id],
  );
  if (Number(overflowCheck.rows?.[0]?.c || 0) > 0) {
    return NextResponse.json(
      { error: "Cannot delete queue that is used as overflow queue" },
      { status: 400 },
    );
  }

  await pool.query(`DELETE FROM cc_queues WHERE id=$1`, [id]);
  // A deleted queue leaves every role scope that named it (Phase 3a).
  await removeScopeIds(pool, "queues", [id], { actor: user, reason: "queue deleted" });
  return NextResponse.json({ ok: true });
}

function nowIso() {
  return new Date().toISOString();
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const GET = withPermission("queues:read", GET_handler, { route: "/api/admin/queues/[id]" });
export const PUT = withPermission(["queues:update", "queues:agents.assign"], PUT_handler, { route: "/api/admin/queues/[id]" });
export const DELETE = withPermission("queues:delete", DELETE_handler, { route: "/api/admin/queues/[id]" });
