import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ensureProcessSchema } from "../lib/processes/schema.mjs";
import {
  publish,
  startInstance,
  receiveSignal,
  transaction,
  lockedStep,
  stageScopeJoin,
  formView,
  saveForm,
} from "../lib/processes/runtime.mjs";
import { executeExternal, infer } from "../lib/processes/executors.mjs";
import { runProcessJob } from "../lib/processes/worker.mjs";
import {
  clockInstants,
  dispatchAlerts,
  pauseClock,
  resumeClocks,
} from "../lib/processes/sla.mjs";
import { checkProcessGraph, mapFields } from "../lib/processes/catalog.mjs";
import {
  prepareAcdTestPool,
  seedAgent,
  seedQueue,
} from "./helpers/acd-test-db.mjs";
import { routeOne } from "../lib/acd/router.mjs";
import { actOnTextWork, reassignQueuedTask, reprioritizeQueuedTask } from "../lib/acd/text-lifecycle.mjs";
import { openSegment, closeOpenSegment } from "../lib/acd/lifecycle.mjs";
import { readTextInteractions } from "../lib/acd/text-desktop.mjs";

import { getNodeById, getNodesByCategory } from "../config/voice-flow-nodes.js";

test("Call, App and Process expose the same AI nodes and editor ports", () => {
  for (const [kind, entry] of [
    ["call", "incoming_call"],
    ["app", "http_request"],
    ["app", "form_submit"],
    ["process", "process_start"],
  ]) {
    const ai = getNodesByCategory(kind, entry).ai_integration;
    assert.equal(
      ai.find((n) => n.id === "process_inference")?.label,
      "Inference",
    );
    assert.equal(
      ai.find((n) => n.id === "ai_decision"),
      getNodeById("ai_decision"),
    );
    assert.deepEqual(getNodeById("ai_decision").outputLabels, [
      "Decision",
      "Fallback",
    ]);
  }
});

const schema = (properties) => ({
  type: "object",
  properties,
  additionalProperties: false,
  required: Object.keys(properties),
});
const node = (id, type, config = {}) => ({
  id,
  data: { nodeType: "process_" + type, label: id, config },
});
const edge = (from, to, port = 0) => ({
  id: from + to,
  source: from,
  target: to,
  sourceHandle: "output-" + port,
});
test("SLA budgets and published graph boundaries", () => {
  const start = new Date("2026-11-27T08:00Z"),
    times = clockInstants(start, { hours: 4 });
  assert.equal(times.warning.toISOString(), "2026-11-27T11:12:00.000Z");
  assert.equal(times.due.toISOString(), "2026-11-27T12:00:00.000Z");
  assert.throws(() => mapFields({}, { x: "__proto__.secret" }));
  assert.equal(
    checkProcessGraph(
      {
        nodes: [node("start", "start"), node("wait", "wait")],
        edges: [edge("start", "wait"), edge("wait", "wait")],
      },
      { publish: true },
    ).valid,
    false,
  );
});

test("business hours preserve the local schedule across the spring DST weekend", () => {
  const schedule = {
    timeZone: "Europe/Warsaw",
    weekly: Array.from({ length: 7 }, (_, i) => ({
      day: i + 1,
      periods: i < 5 ? [{ start: "09:00", end: "17:00" }] : [],
    })),
  };
  const result = clockInstants("2026-03-27T15:00:00Z", {
    hours: 4,
    warningPercent: 80,
    schedule,
  });
  assert.equal(result.warning.toISOString(), "2026-03-30T09:12:00.000Z");
  assert.equal(result.due.toISOString(), "2026-03-30T10:00:00.000Z");
});
test("status polling and inference reject malformed or incomplete results", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected network access");
  });
  const oldRegistry = process.env.PROCESS_INTEGRATION_CONNECTIONS,
    oldKey = process.env.TELNYX_CHAT_API_KEY;
  process.env.PROCESS_INTEGRATION_CONNECTIONS = JSON.stringify({
    test: { url: "https://integration.example.invalid/status" },
  });
  process.env.TELNYX_CHAT_API_KEY = "synthetic";
  t.after(() => {
    if (oldRegistry === undefined)
      delete process.env.PROCESS_INTEGRATION_CONNECTIONS;
    else process.env.PROCESS_INTEGRATION_CONNECTIONS = oldRegistry;
    if (oldKey === undefined) delete process.env.TELNYX_CHAT_API_KEY;
    else process.env.TELNYX_CHAT_API_KEY = oldKey;
  });
  const c = {
    pollConnection: "test",
    inputMap: {},
    pollField: "done",
    pollEquals: true,
    pollResultPath: "result",
    outputSchema: schema({ score: { type: "integer" } }),
  };
  const ctx = {
    poll: true,
    step: { id: randomUUID() },
    instance: { data: {} },
    node: node("lookup", "wait", c),
  };
  assert.deepEqual(
    await executeExternal(ctx, async (url) => {
      assert.equal(url.searchParams.get("waitId"), ctx.step.id);
      return Response.json({ done: false });
    }),
    { matched: false },
  );
  assert.deepEqual(
    await executeExternal(ctx, async () =>
      Response.json({ done: true, result: { score: 5 } }),
    ),
    { matched: true, data: { score: 5 } },
  );
  await assert.rejects(
    executeExternal(ctx, async () =>
      Response.json({ done: true, result: { score: "wrong" } }),
    ),
    { status: 422 },
  );
  for (const content of ['{"unexpected":true}', "truncated {"]) {
    await assert.rejects(
      infer({ ...c, model: "test", instructions: "extract" }, {}, async () =>
        Response.json({ choices: [{ message: { content } }] }),
      ),
      { status: 422 },
    );
  }
  const attempts = [];
  const answer = await infer({ ...c, model: "test", instructions: "Extract a score" }, {}, async (_url, init) => {
    const body = JSON.parse(init.body);
    attempts.push(body);
    if (body.guided_json) return new Response("Unsupported parameter: guided_json", { status: 422 });
    return Response.json({ choices: [{ message: { content: '{"score":5}' } }] });
  });
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0].guided_json, c.outputSchema);
  assert.equal(attempts[1].guided_json, undefined);
  assert.ok(attempts[1].messages[0].content.includes(JSON.stringify(c.outputSchema)));
  assert.deepEqual(answer, { score: 5 });
});
test(
  "published claim survives retries, worker handoff, ACD assignment and SLA alerts",
  { skip: process.env.PROCESS_DB_TEST !== "1" },
  async (t) => {
    assert.match(
      process.env.POSTGRES_HOST || "",
      /^\/private\/tmp\//,
      "use an isolated Unix socket",
    );
    const db = await prepareAcdTestPool("cc_process_verification");
    t.after(async () => {
      const { closeEventBus } = await import("../lib/events/event-bus.js");
      await closeEventBus();
      await db.end();
    });
    await db.query(
      "DROP TABLE IF EXISTS cc_process_versions, cc_process_instances, cc_process_steps, cc_process_events, cc_process_signals, cc_process_clocks, cc_process_alerts,cc_process_notices,voice_flows,form_versions,form_definitions,cc_roles CASCADE",
    );
    await ensureProcessSchema(db);
    await db.query(`CREATE TABLE voice_flows(id text primary key,name text,metadata jsonb,nodes jsonb,edges jsonb,updated_at timestamptz default now());
 CREATE TABLE form_definitions(id uuid primary key,name text,status text,version int,schema jsonb,layout jsonb);
 CREATE TABLE form_versions(form_id uuid,version int,schema jsonb,layout jsonb,theme jsonb);
 CREATE TABLE cc_roles(id text,name text,description text,is_system boolean,origin text,permissions text[],scopes jsonb,updated_at timestamptz);
 INSERT INTO cc_roles VALUES('agent','Agent','',true,'system',ARRAY['process_work:handle'],'{}',now());
 ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_groups text[] DEFAULT '{}';`);
    await seedAgent(db, "specialist");
    await seedQueue(db, "claims", ["specialist"]);
    await db.query(
      "UPDATE acd_agent_sessions SET capabilities=capabilities||'{\"task\":true}'::jsonb",
    );
    await db.query("UPDATE acd_agent_state SET manual_status='Available'");
    await db.query("UPDATE cc_queue_user_assignments SET activated_at=now()");
    await db.query(
      "INSERT INTO cc_queue_channels(queue_id,channel,enabled,max_concurrent,weight) VALUES('claims','task',true,2,.25)",
    );
    await db.query(
      "INSERT INTO cc_agent_channel_policies(agent_id,channel,enabled,max_concurrent,weight) VALUES('specialist','task',true,2,.25)",
    );
    const form = randomUUID(),
      formSchema = {
        fields: [
          { id: "incident", type: "text", label: "Incident" },
          { id: "decision", type: "text", label: "Decision", required: true },
          { id: "private", type: "text", label: "Private" },
        ],
      };
    await db.query(
      "INSERT INTO form_definitions VALUES($1,'Review','published',1,$2,'{}')",
      [form, formSchema],
    );
    await db.query("INSERT INTO form_versions VALUES($1,1,$2,'{}','{}')", [
      form,
      formSchema,
    ]);
    const policy = {
      hours: 72,
      warningPercent: 80,
      warningRecipients: ["user:supervisor"],
      breachRecipients: ["user:supervisor"],
    };
    const graph = [
      node("start", "start", {
        inputSchema: schema({ incident: { type: "string" } }),
        sla: policy,
      }),
      node("await", "wait", {
        sla: { ...policy, hours: 24 },
        eventType: "claim.assessed",
        progressType: "claim.progress",
        progressSchema: schema({ percent: { type: "integer" } }),
        progressMap: { externalProgress: "percent" },
        principal: "reviewer",
        outputSchema: schema({ status: { type: "string" } }),
        outputMap: { "assessment.status": "status" },
      }),
      node("review", "form", {
        sla: { ...policy, hours: 4 },
        formId: form,
        queueId: "claims",
        fields: {
          incident: { mode: "read", path: "incident" },
          decision: { mode: "edit", path: "decision" },
        },
      }),
      node("close", "end"),
    ];
    await db.query(
      "INSERT INTO voice_flows(id,name,metadata,nodes,edges) VALUES('claims','Claims','{\"flowKind\":\"process\"}',$1,$2)",
      [
        JSON.stringify(graph),
        JSON.stringify([
          edge("start", "await"),
          edge("await", "review"),
          edge("review", "close"),
        ]),
      ],
    );
    const tx = (fn) => transaction(db, fn),
      run = () => runProcessJob(db);
    await assert.rejects(tx(async c => {
      await c.query("UPDATE cc_queue_channels SET enabled=false WHERE queue_id='claims' AND channel='task'");
      await publish(c, "claims", "designer");
    }), /Task channel enabled/);
    await tx((c) => publish(c, "claims", "designer"));
    const args = {
      actor: "integration:portal",
      source: "api",
      key: "claim-1",
      data: { incident: "Broken window" },
    };
    const [first, replay] = await Promise.all([
      tx((c) => startInstance(c, "claims", args)),
      tx((c) => startInstance(c, "claims", args)),
    ]);
    assert.equal(first.id, replay.id);
    await assert.rejects(
      tx((c) =>
        startInstance(c, "claims", {
          ...args,
          data: { incident: "different" },
        }),
      ),
      { status: 409 },
    );
    await run();
    await run();
    const current = async () =>
      (
        await db.query(
          "SELECT * FROM cc_process_steps WHERE instance_id=$1 AND ended_at IS NULL",
          [first.id],
        )
      ).rows[0];
    const wait = await current();
    const scopeOf = async (id) => (await db.query(
      `SELECT stage_scope.queue_id,stage_scope.assignee FROM cc_process_steps s ${stageScopeJoin} WHERE s.id=$1`,
      [id],
    )).rows[0];
    assert.deepEqual(await scopeOf(wait.id), { queue_id: null, assignee: null });
    assert.equal(wait.state, "awaiting");
    await tx((c) => pauseClock(c, first.id, wait.id));
    assert.ok(
      (
        await db.query(
          "SELECT paused_at FROM cc_process_clocks WHERE step_id=$1",
          [wait.id],
        )
      ).rows[0].paused_at,
    );
    await tx((c) => resumeClocks(c, first.id));
    assert.equal(
      (
        await db.query(
          "SELECT paused_at FROM cc_process_clocks WHERE step_id=$1",
          [wait.id],
        )
      ).rows[0].paused_at,
      null,
    );
    await db.query(
      "UPDATE cc_process_clocks SET warning_at=now()-interval '1 second' WHERE step_id=$1",
      [wait.id],
    );
    await tx(dispatchAlerts);
    await tx(dispatchAlerts);
    assert.equal(
      (await db.query("SELECT * FROM cc_process_alerts WHERE kind='warning'"))
        .rowCount,
      1,
    );
    await db.query(
      "UPDATE cc_process_clocks SET due_at=now()-interval '1 second' WHERE step_id=$1",
      [wait.id],
    );
    await tx(dispatchAlerts);
    assert.equal(
      (await db.query("SELECT * FROM cc_process_alerts WHERE kind='breach'"))
        .rowCount,
      1,
    );
    await tx((c) => publish(c, "claims", "publisher"));
    const body = {
        eventId: "remote-1",
        waitId: wait.id,
        type: "claim.assessed",
        data: { status: "verified" },
      },
      principal = {
        id: "reviewer",
        flows: ["claims"],
        events: [body.type, "claim.progress"],
      };
    await assert.rejects(
      tx((c) => receiveSignal(c, { ...principal, id: "other" }, body)),
      { status: 403 },
    );
    await assert.rejects(
      tx((c) =>
        receiveSignal(c, principal, { ...body, data: { unknown: true } }),
      ),
      { status: 422 },
    );
    await tx((c) =>
      receiveSignal(c, principal, {
        ...body,
        eventId: "partial",
        type: "claim.progress",
        data: { percent: 75 },
      }),
    );
    assert.equal((await current()).id, wait.id);
    const results = await Promise.all([
      tx((c) => receiveSignal(c, principal, body)),
      tx((c) => receiveSignal(c, principal, body)),
    ]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].applied, true);
    assert.equal(
      (
        await tx((c) =>
          receiveSignal(c, principal, { ...body, eventId: "late" }),
        )
      ).applied,
      false,
    );
    await run();
    const review = await current();
    assert.equal(review.state, "human", review.error);
    await seedQueue(db, "claims-review", []);
    await db.query("INSERT INTO cc_queue_channels(queue_id,channel,enabled,max_concurrent,weight) VALUES('claims-review','task',true,2,.25)");
    const changeQueue = (sourceQueueId, destination) => tx(c => reassignQueuedTask(c, {
      workItemId: review.work_id, sourceQueueId, destination, actor: "supervisor",
    }));
    await changeQueue("claims", "claims-review");
    await assert.rejects(changeQueue("claims", "claims-review"), { status: 409 });
    await changeQueue("claims-review", "claims");
    await tx(c => reprioritizeQueuedTask(c, review.work_id, 90));
    const updatedWork = (await db.query("SELECT queue_id,priority FROM acd_work_items WHERE id=$1", [review.work_id])).rows[0];
    assert.deepEqual(updatedWork, { queue_id: "claims", priority: 90 });
    await routeOne(db, review.work_id);
    const desktop = await readTextInteractions(db, "specialist"),
      offer = desktop.interactions.find((item) => item.id === review.work_id);
    assert.ok(offer?.offer_id, "task reaches eligible agent desktop");
    await actOnTextWork(db, {
      agentId: "specialist",
      workItemId: review.work_id,
      channel: "task",
      action: "accept",
      offerId: offer.offer_id,
      expectedVersion: offer.version,
      commandId: randomUUID(),
    });
    await assert.rejects(tx(c => reprioritizeQueuedTask(c, review.work_id, 50)), { status: 409 });
    const withReview = (fn) =>
      tx(async (c) => fn(c, await lockedStep(c, review.id)));
    await assert.rejects(
      withReview((c, ctx) => formView(c, ctx, "stranger")),
      { status: 403 },
    );
    const view = await withReview((c, ctx) => formView(c, ctx, "specialist"));
    assert.deepEqual(view.editable, ["decision"]);
    assert.equal(view.initialValues.incident, "Broken window");
    assert.equal(view.initialValues.private, undefined);
    const save = (body) =>
      withReview((c, ctx) => saveForm(c, ctx, "specialist", body));
    await assert.rejects(
      save({ values: { incident: "tampered" }, revision: 0 }),
      { status: 403 },
    );
    assert.equal(
      (await save({ values: { decision: "approved" }, revision: 0 })).revision,
      1,
    );
    await assert.rejects(save({ values: { decision: "stale" }, revision: 0 }), {
      status: 409,
    });
    const command = {
      values: { decision: "approved" },
      complete: true,
      commandId: randomUUID(),
      revision: 1,
    };
    await save(command);
    await save(command);
    const closing = await current();
    assert.deepEqual(await scopeOf(closing.id), { queue_id: "claims", assignee: "specialist" });
    assert.deepEqual(await scopeOf(wait.id), { queue_id: null, assignee: null });
    await run();
    const row = (
      await db.query("SELECT * FROM cc_process_instances WHERE id=$1", [
        first.id,
      ])
    ).rows[0];
    assert.equal(row.version, 1);
    assert.equal(row.state, "completed");
    assert.deepEqual(row.data, {
      incident: "Broken window",
      decision: "approved",
      assessment: { status: "verified" },
      externalProgress: 75,
    });
    assert.equal(
      (
        await db.query("SELECT * FROM cc_process_steps WHERE instance_id=$1", [
          first.id,
        ])
      ).rowCount,
      4,
    );
    await seedAgent(db, "intake-agent");
    const intakeGraph = [
      node("open", "start"),
      node("collect", "form", {
        formId: form,
        queueId: "claims",
        inline: true,
        fields: { incident: { mode: "edit", path: "incident" } },
      }),
      graph[2],
      graph[3],
    ];
    await db.query(
      "INSERT INTO voice_flows(id,name,metadata,nodes,edges) VALUES('intake','Claim intake',$1,$2,$3)",
      [
        { flowKind: "process" },
        JSON.stringify(intakeGraph),
        JSON.stringify([
          edge("open", "collect"),
          edge("collect", "review"),
          edge("review", "close"),
        ]),
      ],
    );
    await tx((c) => publish(c, "intake", "publisher"));
    const voice = randomUUID();
    await db.query(
      "INSERT INTO acd_work_items(id,channel,direction,state,attributes) VALUES($1,'voice','inbound','active',$2)",
      [voice, { agent_assist_config: { enabled: true, process_id: "intake" } }],
    );
    await tx((c) =>
      openSegment(c, {
        workItemId: voice,
        kind: "agent",
        agentId: "intake-agent",
      }),
    );
    const agentArgs = {
      actor: "user:intake-agent",
      source: "assist",
      data: {},
      originId: voice,
      inlineAgent: "intake-agent",
      key: "open-1",
    };
    const linked = await tx((c) => startInstance(c, "intake", agentArgs));
    await assert.rejects(
      tx((c) =>
        startInstance(c, "intake", { ...agentArgs, inlineAgent: "stranger" }),
      ),
      { status: 403 },
    );
    assert.equal(
      (
        await tx((c) =>
          startInstance(c, "intake", { ...agentArgs, key: "tab-reopened" }),
        )
      ).id,
      linked.id,
    );
    await run();
    await run();
    const getActive = async (id) =>
      (
        await db.query(
          "SELECT * FROM cc_process_steps WHERE instance_id=$1 AND ended_at IS NULL",
          [id],
        )
      ).rows[0];
    const inline = await getActive(linked.id);
    assert.equal(inline.assignee, "intake-agent");
    assert.equal(inline.work_id, null);
    await tx(async (c) =>
      saveForm(c, await lockedStep(c, inline.id), "intake-agent", {
        complete: true,
        commandId: randomUUID(),
        revision: 0,
        values: { incident: "Window reported on call" },
      }),
    );
    await run();
    const next = await getActive(linked.id);
    assert.equal(next.node_id, "review");
    assert.ok(next.work_id);
    const lost = await tx((c) =>
      startInstance(c, "intake", {
        ...agentArgs,
        source: "forms",
        key: "manual-intake",
      }),
    );
    await run();
    await run();
    assert.equal((await getActive(lost.id)).assignee, "intake-agent");
    await tx((c) => closeOpenSegment(c, voice, { outcome: "completed" }));
    await run();
    const fallback = await getActive(lost.id);
    assert.ok(fallback.work_id);
    assert.equal(fallback.assignee, null);
    await assert.rejects(
      tx(async (c) =>
        formView(c, await lockedStep(c, fallback.id), "intake-agent"),
      ),
      { status: 403 },
    );
  },
);
