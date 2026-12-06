import { randomUUID } from "node:crypto";
import {
  createWorkItem,
  applyTransition,
  openSegment,
} from "../acd/lifecycle.mjs";
import { beginWrapup } from "../acd/text-lifecycle.mjs";
import {
  nextNode,
  configOf,
  object,
  processError,
  writePath,
  valueAt,
} from "./catalog.mjs";
import { pinGraph, assertShape, digest } from "./policy.mjs";
import { endClock, startClock, resumeClocks } from "./sla.mjs";

export async function transaction(pool, fn) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export async function event(db, instanceId, stepId, kind, actor, detail = {}) {
  await db.query(
    "INSERT INTO cc_process_events(instance_id,step_id,kind,actor,detail) VALUES($1,$2,$3,$4,$5)",
    [instanceId, stepId, kind, actor, detail],
  );
}
export async function publish(db, id, actor, expectedRevision, authorizeGraph) {
  const flow = (
    await db.query("SELECT * FROM voice_flows WHERE id=$1 FOR UPDATE", [id])
  ).rows[0];
  if (flow?.metadata?.flowKind !== "process")
    throw processError("Process definition not found", 404);
  if (
    expectedRevision &&
    new Date(flow.updated_at).getTime() !== new Date(expectedRevision).getTime()
  )
    throw processError("Reload the changed definition", 409);
  if (authorizeGraph) await authorizeGraph(flow);
  const graph = await pinGraph(db, flow);
  const row = (
    await db.query(
      `INSERT INTO cc_process_versions(flow_id,version,name,graph,created_by)
    SELECT $1,COALESCE(MAX(version),0)+1,$2,$3,$4 FROM cc_process_versions WHERE flow_id=$1 RETURNING version`,
      [id, flow.name, graph, actor],
    )
  ).rows[0];
  return row;
}
export async function openStep(db, instance, graph, nodeId) {
  if (!graph.nodes.some((n) => n.id === nodeId))
    throw processError("Process transition has no destination");
  const step = (
    await db.query(
      `INSERT INTO cc_process_steps(id,instance_id,node_id,state) VALUES($1,$2,$3,'ready') RETURNING *`,
      [randomUUID(), instance.id, nodeId],
    )
  ).rows[0];
  await db.query(
    "UPDATE cc_process_instances SET node_id=$2,state='running' WHERE id=$1",
    [instance.id, nodeId],
  );
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (node.data.nodeType !== "process_start")
    await startClock(
      db,
      instance.id,
      step.id,
      configOf(node).sla,
      step.started_at,
    );
  await event(db, instance.id, step.id, "stage_entered", "runtime", {
    node: node.data.label || nodeId,
  });
  return step;
}
export async function startInstance(
  db,
  flowId,
  { actor, source, key, data = {}, originId = null, inlineAgent = null },
) {
  if (
    typeof key !== "string" ||
    !key.trim() ||
    key.length > 200 ||
    !object(data)
  )
    throw processError("A valid idempotency key and input object are required");
  if (source === "assist") {
    const bound =
      inlineAgent &&
      originId &&
      (
        await db.query(
          `SELECT 1 FROM acd_work_items w JOIN acd_segments s ON s.work_item_id=w.id
      WHERE w.id=$1 AND w.state='active' AND w.channel='voice' AND s.agent_id=$2 AND s.ended_at IS NULL
      AND w.attributes->'agent_assist_config'->>'process_id'=$3 AND COALESCE(w.attributes->'agent_assist_config'->>'enabled','true')<>'false'`,
          [originId, inlineAgent, flowId],
        )
      ).rowCount;
    if (!bound)
      throw processError("No assigned call with this process binding", 403);
    actor = "assist:" + originId;
    key = flowId;
  }
  const hash = digest({ source, data, originId });
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    JSON.stringify([flowId, actor, key]),
  ]);
  const previous = (
    await db.query(
      "SELECT id,request_hash FROM cc_process_instances WHERE flow_id=$1 AND actor=$2 AND launch_key=$3",
      [flowId, actor, key],
    )
  ).rows[0];
  if (previous) {
    if (previous.request_hash !== hash)
      throw processError("Launch key already used for different data", 409);
    return { id: previous.id };
  }
  if (process.env.PROCESS_STARTS_PAUSED === "true")
    throw processError("New process starts are paused", 503);
  const version = (
    await db.query(
      "SELECT * FROM cc_process_versions WHERE flow_id=$1 ORDER BY version DESC LIMIT 1",
      [flowId],
    )
  ).rows[0];
  if (!version || version.retired_at)
    throw processError("Published process not found", 404);
  const start = version.graph.nodes.find(
      (n) => n.data.nodeType === "process_start",
    ),
    c = configOf(start);
  if (source === "flow" && !c.allowedFlows?.includes(actor.slice(5)))
    throw processError("Parent flow not bound to this process", 403);
  if (!c.sources.includes(source))
    throw processError("Launch source not allowed", 403);
  assertShape(c.inputSchema, data);
  if (inlineAgent && originId) {
    const owned = await db.query(
      "SELECT 1 FROM acd_work_items w JOIN acd_segments s ON s.work_item_id=w.id WHERE w.id=$1 AND w.channel='voice' AND w.state='active' AND s.agent_id=$2 AND s.ended_at IS NULL",
      [originId, inlineAgent],
    );
    if (!owned.rowCount)
      throw processError("Interaction is not assigned to you", 403);
  }
  const instance = (
    await db.query(
      `INSERT INTO cc_process_instances(id,flow_id,version,state,node_id,actor,launch_key,request_hash,data,origin_id,inline_agent)
    VALUES($1,$2,$3,'running',$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        randomUUID(),
        flowId,
        version.version,
        start.id,
        actor,
        key,
        hash,
        data,
        originId,
        inlineAgent,
      ],
    )
  ).rows[0];
  await startClock(db, instance.id, null, c.sla, instance.created_at);
  await openStep(db, instance, version.graph, start.id);
  return { id: instance.id };
}
// An automated step stays in the scope of the last human stage. A handoff
// to a new human stage replaces that scope, including for agent-only grants.
export const stageScopeJoin = `LEFT JOIN LATERAL (
  SELECT h.queue_id, COALESCE(a.agent_id,h.assignee,h.completed_by) AS assignee
  FROM cc_process_steps h
  LEFT JOIN acd_text_assignments a ON a.work_item_id=h.work_id AND a.state='active'
  WHERE h.instance_id=s.instance_id AND (h.id=s.id OR h.ended_at<=s.started_at)
    AND (h.queue_id IS NOT NULL OR h.assignee IS NOT NULL OR h.work_id IS NOT NULL)
  ORDER BY (h.id=s.id) DESC,h.ended_at DESC,h.started_at DESC,h.id
  LIMIT 1
) stage_scope ON true`;

export async function lockedStep(db, id) {
  const row = (
    await db.query(
      `SELECT to_jsonb(i) AS instance,to_jsonb(s) AS step,v.graph FROM cc_process_steps s
    JOIN cc_process_instances i ON i.id=s.instance_id JOIN cc_process_versions v ON v.flow_id=i.flow_id AND v.version=i.version
    WHERE s.id=$1 FOR UPDATE OF i,s`,
      [id],
    )
  ).rows[0];
  if (!row) throw processError("Stage not found", 404);
  return {
    ...row,
    node: row.graph.nodes.find((n) => n.id === row.step.node_id),
  };
}
export async function transition(
  db,
  ctx,
  { port = 0, result = {}, actor = "runtime", commandId = null } = {},
) {
  const { instance, step, node, graph } = ctx;
  if (step.ended_at) throw processError("Stage already completed", 409);
  const data = structuredClone(instance.data);
  if (node.data.nodeType === "ai_decision" && result.status) {
    writePath(data, configOf(node).resultVariable || "ai_decision", result);
  }
  for (const [dest, path] of Object.entries(configOf(node).outputMap || {})) {
    const v = valueAt(result, path);
    if (v !== undefined) writePath(data, dest, v);
  }
  await db.query("UPDATE cc_process_instances SET data=$2 WHERE id=$1", [
    instance.id,
    data,
  ]);
  await db.query(
    "UPDATE cc_process_steps SET state='completed',ended_at=now(),lease=NULL,result=$2,command_id=$3,completed_by=$4 WHERE id=$1",
    [step.id, result, commandId, actor],
  );
  if (node.data.nodeType === "process_wait")
    await resumeClocks(db, instance.id);
  await endClock(db, instance.id, step.id);
  await event(db, instance.id, step.id, "stage_completed", actor, { port });
  if (node.data.nodeType === "process_end") {
    await db.query(
      "UPDATE cc_process_instances SET state='completed',ended_at=now() WHERE id=$1",
      [instance.id],
    );
    await endClock(db, instance.id, null);
  } else {
    const next = nextNode(graph, node.id, port);
    if (!next) throw processError("Missing outcome branch", 409);
    await openStep(db, instance, graph, next);
  }
}
export async function queueForm(db, ctx) {
  const { instance, step, node } = ctx,
    c = configOf(node);
  const work = await createWorkItem(db, {
    channel: "task",
    direction: "internal",
    queueId: c.queueId,
    priority: Number(c.priority ?? 1),
    requiredSkills: c.skills,
    attributes: {
      process_instance_id: instance.id,
      process_step_id: step.id,
      process_title: node.data.label,
    },
    actor: "process",
  });
  await applyTransition(db, {
    workItemId: work.id,
    to: "queued",
    eventType: "work_item_queued",
    actor: "process",
    patch: { enqueuedAt: new Date().toISOString() },
  });
  await openSegment(db, {
    workItemId: work.id,
    kind: "queue_wait",
    queueId: c.queueId,
  });
  await db.query(
    "UPDATE cc_process_steps SET work_id=$2,queue_id=$3,assignee=NULL WHERE id=$1",
    [step.id, work.id, c.queueId],
  );
  await db.query("SELECT pg_notify('acd_work_ready',$1)", [work.id]);
}
export async function receiveSignal(db, principal, body) {
  const { eventId, waitId, type, data } = body;
  if (
    typeof eventId !== "string" ||
    !eventId ||
    eventId.length > 200 ||
    !object(data) ||
    typeof type !== "string"
  )
    throw processError("Invalid process event");
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(waitId))
    throw processError("Invalid wait ID");
  const hash = digest(body);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    JSON.stringify([principal.id, eventId]),
  ]);
  const ctx = await lockedStep(db, waitId),
    c = configOf(ctx.node);
  if (
    ctx.node.data.nodeType !== "process_wait" ||
    c.principal !== principal.id ||
    !principal.flows?.includes(ctx.instance.flow_id) ||
    !principal.events?.includes(type) ||
    ![c.eventType, c.progressType].includes(type)
  )
    throw processError("Event binding not available", 403);
  const previous = (
    await db.query(
      "SELECT * FROM cc_process_signals WHERE principal=$1 AND event_id=$2",
      [principal.id, eventId],
    )
  ).rows[0];
  if (previous) {
    if (previous.digest !== hash)
      throw processError("Conflicting event ID", 409);
    return previous.outcome;
  }
  const progress = Boolean(c.progressType && c.progressType === type);
  assertShape(progress ? c.progressSchema : c.outputSchema, data);
  const applied =
    !ctx.step.ended_at &&
    ["awaiting", "sending"].includes(ctx.step.state) &&
    ctx.instance.state === "waiting_external";
  if (
    applied &&
    ctx.step.deadline &&
    new Date(ctx.step.deadline).getTime() <= Date.now()
  )
    throw processError("External result deadline elapsed", 409);
  if (applied && progress) {
    const update = structuredClone(ctx.instance.data);
    for (const [dest, path] of Object.entries(c.progressMap)) {
      const value = valueAt(data, path);
      if (value !== undefined) writePath(update, dest, value);
    }
    await db.query("UPDATE cc_process_instances SET data=$2 WHERE id=$1", [
      ctx.instance.id,
      update,
    ]);
    await event(
      db,
      ctx.instance.id,
      ctx.step.id,
      "external_progress",
      principal.id,
    );
  } else if (applied)
    await transition(db, ctx, { result: data, actor: principal.id });
  else if (!ctx.step.ended_at) throw processError("Wait is not active", 409);
  else
    await event(
      db,
      ctx.instance.id,
      ctx.step.id,
      "late_external_event",
      principal.id,
      { eventId, type },
    );
  const outcome = { accepted: true, applied };
  await db.query("INSERT INTO cc_process_signals VALUES($1,$2,$3,$4)", [
    principal.id,
    eventId,
    hash,
    outcome,
  ]);
  return outcome;
}
export async function formView(db, ctx, agentId) {
  const { step, instance, node } = ctx,
    c = configOf(node);
  if (node.data.nodeType !== "process_form" || step.state !== "human")
    throw processError("Form is not active", 409);
  let authorized;
  if (step.work_id)
    authorized = (
      await db.query(
        "SELECT 1 FROM acd_text_assignments WHERE work_item_id=$1 AND agent_id=$2 AND state='active' FOR UPDATE",
        [step.work_id, agentId],
      )
    ).rowCount;
  else if (step.assignee === String(agentId))
    authorized = (
      await db.query(
        "SELECT 1 FROM acd_segments WHERE work_item_id=$1 AND agent_id=$2 AND ended_at IS NULL",
        [instance.origin_id, agentId],
      )
    ).rowCount;
  if (!authorized) throw processError("Stage not assigned to you", 403);
  const fields = [],
    initialValues = {},
    editable = [];
  for (const f of c.form.schema.fields) {
    const rule = c.fields[f.id];
    if (!rule) continue;
    fields.push({
      ...f,
      contextPath: "",
      hidden: false,
      required: rule.mode === "edit" && (rule.required ?? f.required),
    });
    initialValues[f.id] =
      step.draft[f.id] ??
      valueAt(instance.data, rule.path) ??
      f.defaultValue ??
      "";
    if (rule.mode === "edit") editable.push(f.id);
  }
  return {
    id: step.id,
    revision: step.revision,
    editable,
    initialValues,
    form: {
      ...c.form,
      schema: {
        fields,
        pages: [
          { id: "stage", title: c.form.name, fields: fields.map((f) => f.id) },
        ],
      },
      layout: { order: fields.map((f) => f.id) },
    },
  };
}
function validateField(field, value) {
  if (value == null || value === "") return;
  const options = (field.options || []).map((option) =>
    String(option?.value ?? option),
  );
  const valid =
    field.type === "checkbox" && options.length
      ? Array.isArray(value) && value.every((v) => options.includes(v))
      : ["switch", "checkbox"].includes(field.type)
        ? typeof value === "boolean"
        : field.type === "slider"
          ? Number.isFinite(value) &&
            value >= Number(field.props?.min ?? 0) &&
            value <= Number(field.props?.max ?? 100)
          : typeof value === "string" &&
            value.length <= 65536 &&
            (!["select", "radio"].includes(field.type) ||
              options.includes(value));
  if (!valid) throw processError("Invalid field value: " + field.label, 422);
}
export async function saveForm(db, ctx, agentId, body) {
  const { step, instance, node } = ctx,
    c = configOf(node);
  if (
    step.ended_at &&
    body.complete &&
    step.command_id === body.commandId &&
    step.completed_by === String(agentId) &&
    digest(step.result) === digest(body.values)
  )
    return { completed: true };
  const view = await formView(db, ctx, agentId);
  if (body.revision !== step.revision)
    throw processError("Stage changed, reload the form", 409);
  if (
    !object(body.values) ||
    Object.keys(body.values).some((k) => !view.editable.includes(k))
  )
    throw processError("Field is not editable", 403);
  if (body.complete && (!body.commandId || typeof body.commandId !== "string"))
    throw processError("Supply a completion command ID");
  const values = { ...step.draft, ...body.values };
  for (const f of view.form.schema.fields) {
    if (Object.hasOwn(body.values, f.id)) validateField(f, body.values[f.id]);
  }
  if (!body.complete) {
    await db.query(
      "UPDATE cc_process_steps SET draft=$2,revision=revision+1 WHERE id=$1",
      [step.id, values],
    );
    return { revision: step.revision + 1 };
  }
  const data = structuredClone(instance.data);
  for (const f of view.form.schema.fields) {
    if (!view.editable.includes(f.id)) continue;
    const v = values[f.id] ?? view.initialValues[f.id];
    if (
      f.required &&
      (v == null || v === "" || (Array.isArray(v) && !v.length))
    )
      throw processError("Required field: " + f.label, 422);
    writePath(data, c.fields[f.id].path, v);
  }
  if (step.work_id) {
    const work = (
      await db.query("SELECT * FROM acd_work_items WHERE id=$1 FOR UPDATE", [
        step.work_id,
      ])
    ).rows[0];
    const a = (
      await db.query(
        "SELECT * FROM acd_text_assignments WHERE work_item_id=$1 AND agent_id=$2 AND state='active'",
        [step.work_id, agentId],
      )
    ).rows[0];
    await beginWrapup(db, work, a, String(agentId));
  }
  ctx.instance.data = data;
  await transition(db, ctx, {
    result: body.values,
    actor: String(agentId),
    commandId: body.commandId,
  });
  return { completed: true };
}
