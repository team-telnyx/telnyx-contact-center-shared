import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addNodeExecutionEvent } from "../lib/call-monitor-store.js";
import { loadRoute } from "./helpers/route-harness.mjs";
import { authzGuardStub } from "./helpers/authz-harness.mjs";
import { z } from "zod";
import { prepareAcdTestPool, seedAgent, seedQueue } from "./helpers/acd-test-db.mjs";
import { createWorkItem, openSegment } from "../lib/acd/lifecycle.mjs";
import {
  permitsLiveCopilot,
  selectLiveRow,
  liveTraffic,
  transcriptTurns,
  liveSnapshot,
} from "../lib/contact-center/live-copilot.mjs";
import { sentimentSignal } from "../lib/contact-center/live-sentiment.mjs";
import { livePrompt } from "../lib/contact-center/live-copilot-analysis.mjs";
import {
  collectedFields,
  latencyStats,
  readLiveHandoff,
} from "../lib/contact-center/live-copilot-handoff.mjs";

const scope = { restricted: true, queueIds: ["support"], channels: ["voice"] };
const row = { id: "a", channel: "voice", queueId: "support", agentUserId: "ann", coreState: "active" };

test("the route enforces the supervisor role grants, validates parameters and rechecks access after inference", async () => {
  let user = { id: "supervisor-a", roles: ["supervisor"] };
  let context = "before",
    change = false;
  const guard = authzGuardStub({ user });
  const deps = {
    zod: { z },
    "@/lib/authz/guard": {
      withPermission: (permission, handler, options) => {
        assert.equal(options.webSessionOnly, true);
        return (req) => authzGuardStub({ user }).withPermission(permission, handler)(req);
      },
      requirePermission: (permission, options) =>
        guard.withPermission(permission, async (_req, _ctx, auth) => auth)(options.request),
    },
    "@/lib/postgres.mjs": { getPostgresPool: () => ({}) },
    "@/lib/contact-center/live-copilot.mjs": {
      sections: ["agents", "queues", "interactions"],
      liveSnapshot: async (_pool, auth, input) => {
        assert.ok(permitsLiveCopilot(auth.can, input.section));
        return { context, revision: "one" };
      },
    },
    "@/lib/contact-center/live-copilot-analysis.mjs": {
      analyzeLive: async () => {
        if (change) context = "after";
        return { answer: "Restricted answer" };
      },
    },
  };
  const route = await loadRoute("app/api/contact-center/monitor/copilot/route.js", {
    ...deps,
    "@/lib/contact-center/interaction-copilot-handler": await loadRoute(
      "lib/contact-center/interaction-copilot-handler.js",
      deps,
    ),
  });
  const post = (fields = {}) =>
    route.POST(
      new Request("http://localhost/api/contact-center/monitor/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "selected",
          section: "agents",
          mode: "question",
          question: "Why?",
          ...fields,
        }),
      }),
    );
  assert.equal((await post({ queueId: "other" })).status, 400);
  assert.equal((await post()).body.result.answer, "Restricted answer");
  change = true;
  const transfer = await post();
  assert.equal(transfer.status, 409);
  assert.doesNotMatch(JSON.stringify(transfer.body), /Restricted answer/);
  user = { id: "agent-b", roles: ["agent"] };
  assert.equal((await post()).status, 403);
  user = null;
  assert.equal((await post()).status, 401);
});

test("each section needs both supervisor screens, monitoring and Copilot", () => {
  for (const section of ["queues", "agents", "interactions"]) {
    const permissions = [
      "screen:supervisor.monitor." + section,
      "screen:supervisor.ai-copilot",
      "monitor:read",
      "copilot:use",
    ];
    assert.equal(
      permitsLiveCopilot((k) => permissions.includes(k), section),
      true,
    );
    for (const omit of permissions)
      assert.equal(
        permitsLiveCopilot((k) => k !== omit, section),
        false,
      );
  }
  assert.equal(
    permitsLiveCopilot(() => true, "overview"),
    false,
  );
});
test("active records must match channel and membership, including the parent of a consultation", () => {
  const leg = { ...row, id: "leg:b", legId: "b", parentInteractionId: "a" };
  assert.equal(selectLiveRow([row, leg], leg.id, scope, "agents"), leg);
  for (const rows of [[leg], [{ ...row, queueId: "private" }, leg], [{ ...row, channel: "sms" }, leg]]) {
    assert.throws(() => selectLiveRow(rows, leg.id, scope, "interactions"), { status: 404 });
  }
  assert.throws(() => selectLiveRow([{ ...row, state: "wrapup" }], row.id, scope, "agents"), { status: 404 });
  assert.equal(selectLiveRow([row], "a", { restricted: true, teamAgentIds: ["ann"] }, "agents"), row);
  assert.throws(() => selectLiveRow([row], "a", { restricted: true, teamAgentIds: ["bob"] }, "agents"), {
    status: 404,
  });
  const waiting = { ...row, id: "b", coreState: "queued", waitSeconds: 31 };
  assert.deepEqual(
    liveTraffic([row, leg, waiting, { ...waiting, channel: "chat", waitSeconds: 92 }], row, scope),
    { active: 1, waiting: 1, longest: 31 },
  );
});
test("customer-only sentiment preserves unknowns, uses scaled per-turn data and flags explicit requests", () => {
  const turn = {
    track: "inbound",
    timestamp: "2026-12-01T12:00:00Z",
    transcript: "Please check.",
    isFinal: true,
    sentimentScore: 55,
    sentiment: "neutral",
  };
  const turns = transcriptTurns(
    [
      turn,
      { ...turn, track: "outbound", transcript: "Checking.", sentimentScore: 0 },
      { ...turn, transcript: "Draft", isFinal: false },
      { ...turn, transcript: "Deleted", deleted: true },
    ],
    [turn],
  );
  assert.equal(turns.length, 2);
  assert.equal(turns.find((t) => t.role === "agent").score, null);
  assert.equal(sentimentSignal(turns).value, 10);
  assert.equal(sentimentSignal([{ role: "agent", score: 20 }]).value, null);
  const latest = [...turns, { role: "customer", text: "Please get a manager." }];
  assert.equal(sentimentSignal(latest, { scores: [-20] }).value, null);
  const s = sentimentSignal(latest, { scores: [-90, -25], requestedSupervisor: true });
  assert.deepEqual([s.value, s.delta, s.request, s.review], [-25, -35, true, true]);
  assert.equal(sentimentSignal(latest, { scores: [25, null] }).value, null);
  assert.equal(sentimentSignal(latest, { scores: [10, -70] }).review, true);
});
test("prompt omits monitor metadata, masks excerpts and has no action tools", () => {
  const input = livePrompt(
    {
      turns: [{ role: "customer", text: "a@example.com" }],
      events: [],
      offers: [],
      channelEvents: [],
      monitor: { callControlId: "hidden-id" },
      contact: "private-name",
    },
    "en-US",
  );
  assert.doesNotMatch(JSON.stringify(input), /a@example.com|hidden-id|private-name/);
  assert.match(input.messages[1].content, /\[email\]/);
  assert.equal(input.tools, undefined);
});
test("assistant metrics exclude unmeasured turns and sensitive fields", () => {
  assert.equal(latencyStats([{ role: "assistant" }]), null);
  const data = latencyStats(
    [20, 32, 40, 100].map((ms) => ({ role: "assistant", metadata: { end_user_perceived_latency_ms: ms } })),
  );
  assert.deepEqual([data.fastest, data.median, data.p95], [20, 36, 100]);
  assert.deepEqual(
    collectedFields('{"slots":{"ticket_type":{"value":"Billing"},"token":{"value":"secret"}}}'),
    [["ticket type", "Billing"]],
  );
  assert.deepEqual(collectedFields("bad data"), []);
});
test("an assistant lookup requires an exact unambiguous call and assistant pair and separate insight access", async (t) => {
  const previous = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "fake-test-key";
  t.after(() => {
    if (previous === undefined) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = previous;
  });
  const link = { ai_call_control_id: "call", ai_assistant_id: "agent", insight_group_id: "group" };
  const db = { query: async () => ({ rowCount: 0 }) };
  const match = { id: "c", metadata: { call_control_id: "call", assistant_id: "agent" } };
  for (const results of [
    [match, match],
    [{ ...match, metadata: { ...match.metadata, assistant_id: "other" } }],
    [],
  ]) {
    assert.equal(await readLiveHandoff(db, link, true, async () => Response.json({ data: results })), null);
  }
  const urls = [];
  const result = await readLiveHandoff(db, link, false, async (url) => {
    urls.push(String(url));
    return Response.json(urls.length === 1 ? { data: [match] } : { data: [], meta: { total_pages: 2 } });
  });
  assert.equal(urls.length, 2);
  assert.equal(result.partial, true);
  assert.equal(result.insightsStatus, "Restricted");
});
test("scoped live chat snapshots isolate the selected customer, respect content permissions and stop after closure", async (t) => {
  const db = await prepareAcdTestPool("acd_core_test_live_copilot");
  if (!db) return t.skip("Local PostgreSQL unavailable");
  t.after(() => db.end());
  await seedAgent(db, "agent-a");
  await seedQueue(db, "support", ["agent-a"]);
  async function chat(text) {
    const conversationId = randomUUID();
    await db.query("INSERT INTO acd_conversations(id,channel) VALUES($1,'chat')", [conversationId]);
    const { id } = await createWorkItem(db, {
      channel: "chat",
      direction: "inbound",
      conversationId,
      queueId: "support",
      customerAddress: "visitor",
      ccAddress: "support",
    });
    await db.query("UPDATE acd_work_items SET state='queued',enqueued_at=now() WHERE id=$1", [id]);
    await openSegment(db, {
      workItemId: id,
      kind: "queue_wait",
      queueId: "support",
      startedAt: new Date().toISOString(),
    });
    await db.query(
      "INSERT INTO acd_messages(id,conversation_id,work_item_id,sender_role,sender_id,client_id,body) VALUES($1::uuid,$2,$3,'customer','visitor',$1::text,$4)",
      [randomUUID(), conversationId, id, text],
    );
    return id;
  }
  const id = await chat("Question on a bill");
  await chat("Other visitor");
  const auth = {
    user: { id: "supervisor" },
    access: { wildcard: true },
    can: () => true,
    scope: { restricted: true, queueIds: ["support"] },
  };
  const input = { id, section: "queues" };
  const s = await liveSnapshot(db, auth, input);
  assert.deepEqual(
    s.turns.map((t) => t.text),
    ["Question on a bill"],
  );
  assert.equal(s.traffic.waiting, 2);
  assert.equal((await liveSnapshot(db, auth, input)).revision, s.revision);
  const limited = await liveSnapshot(db, { ...auth, can: (k) => k !== "interactions:read" }, input);
  assert.deepEqual(limited.turns, []);
  assert.notEqual(limited.context, s.context);
  await assert.rejects(liveSnapshot(db, { ...auth, scope }, input), { status: 404 });
  await assert.rejects(liveSnapshot(db, { ...auth, can: (k) => k !== "copilot:use" }, input), {
    status: 403,
  });
  await db.query("UPDATE acd_work_items SET terminal_at=now(),state='completed' WHERE id=$1", [id]);
  await assert.rejects(liveSnapshot(db, auth, input), { status: 404 });
});

test("agent view traces an active voice call without consuming monitor events or exposing hidden flow details", async (t) => {
  const db = await prepareAcdTestPool("acd_core_test_live_copilot_voice");
  if (!db) return t.skip("Local PostgreSQL unavailable");
  t.after(() => db.end());
  await seedAgent(db, "agent-a");
  await seedQueue(db, "support", ["agent-a"]);
  const { id } = await createWorkItem(db, {
    channel: "voice",
    direction: "inbound",
    queueId: "support",
    customerAddress: "caller",
    ccAddress: "support",
  });
  const at = (s) => new Date(Date.now() - s * 1000).toISOString();
  await db.query("UPDATE acd_work_items SET state='active',created_at=$2,enqueued_at=$2 WHERE id=$1", [
    id,
    at(90),
  ]);
  await openSegment(db, {
    workItemId: id,
    kind: "agent",
    agentId: "agent-a",
    queueId: "support",
    startedAt: at(50),
    answeredAt: at(50),
  });
  const call = randomUUID();
  await db.query(
    "INSERT INTO acd_legs(id,work_item_id,role,provider_call_id,state) VALUES($1,$2,'customer',$3,'answered')",
    [randomUUID(), id, call],
  );
  const client = await db.connect();
  try {
    await client.query(`CREATE TEMP TABLE voice_flows(id text,name text);
      INSERT INTO voice_flows VALUES('flow-1','Incoming calls');
      CREATE TEMP TABLE aa_workflows(id text,name text,ai_assistant_id text,insight_group_id text,insight_summary_id text,insight_slots_id text);
      CREATE TEMP TABLE aa_ai_handoff_events(work_item_id uuid,created_at timestamptz);
      CREATE TEMP TABLE aa_workflow_sessions(work_item_id uuid,workflow_id text,started_at timestamptz,transcriptions jsonb,ai_summary text,ai_handoff_received_at timestamptz);`);
    await client.query(
      "INSERT INTO aa_workflow_sessions(work_item_id,started_at,transcriptions) VALUES($1,now(),$2)",
      [
        id,
        JSON.stringify([
          {
            transcript: "I have been charged twice.",
            track: "inbound",
            timestamp: at(12),
            sentimentScore: 15,
            sentiment: "negative",
            isFinal: true,
          },
        ]),
      ],
    );
    addNodeExecutionEvent(
      call,
      "schedules",
      "n1",
      "Open hours",
      { private: "hidden" },
      true,
      "open",
      "flow-1",
    );
    const pool = { connect: async () => ({ query: client.query.bind(client), release() {} }) };
    const auth = { user: { id: "supervisor" }, access: { wildcard: true }, can: () => true, scope };
    const input = { id, section: "agents" };
    const first = await liveSnapshot(pool, auth, input);
    assert.equal(first.flow.name, "Incoming calls");
    assert.equal(first.flow.steps[0].label, "Open hours");
    assert.equal(first.monitor.agentUserId, "agent-a");
    assert.equal(sentimentSignal(first.turns).value, -70);
    assert.doesNotMatch(JSON.stringify(first), /hidden/);
    assert.deepEqual((await liveSnapshot(pool, auth, input)).flow, first.flow);
    const limited = await liveSnapshot(pool, { ...auth, can: (k) => k !== "call_flows:monitor" }, input);
    assert.equal(limited.flow, null);
    assert.notEqual(limited.context, first.context);
  } finally {
    client.release(true);
  }
});
