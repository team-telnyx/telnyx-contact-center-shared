import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { loadRoute } from "./helpers/route-harness.mjs";
import { authzGuardStub } from "./helpers/authz-harness.mjs";
import { prepareAcdTestPool, seedAgent, seedQueue } from "./helpers/acd-test-db.mjs";
import { ensureOutboundTestSchema } from "./helpers/acd-outbound-db.mjs";
import {
  supervisorJourneyOptions,
  journeysForContacts,
  resolveJourneyContact,
} from "../lib/contact-center/customer-journey.mjs";
import { createWorkItem, openSegment } from "../lib/acd/lifecycle.mjs";
import {
  historySnapshot,
  permitsHistoryCopilot,
  recordingTurns,
} from "../lib/contact-center/history-copilot.mjs";
import { sentimentSignal } from "../lib/contact-center/live-sentiment.mjs";
import { slaTiming, slaVerdict } from "../lib/contact-center/sla-display.mjs";
import { parseJourneyAnalysis, journeyPrompt } from "../lib/contact-center/history-journey-analysis.mjs";
import { livePrompt } from "../lib/contact-center/live-copilot-analysis.mjs";
import { readLiveHandoff } from "../lib/contact-center/live-copilot-handoff.mjs";

test("history requires both screens and both operation grants", () => {
  const keys = [
    "screen:supervisor.analytics.call-history",
    "screen:supervisor.ai-copilot",
    "interactions_history:read",
    "copilot:use",
  ];
  assert.equal(
    permitsHistoryCopilot((k) => keys.includes(k)),
    true,
  );
  for (const key of keys)
    assert.equal(
      permitsHistoryCopilot((k) => key !== k),
      false,
    );
});

test("history API accepts browser history requests only and discards answers when the record changes", async () => {
  let user = { id: "s", roles: ["supervisor"] },
    revision = "a",
    change = false;
  const deps = {
    zod: { z },
    "@/lib/authz/guard": {
      withPermission: (permission, handler, opts) => {
        assert.equal(permission, "interactions_history:read");
        assert.equal(opts.webSessionOnly, true);
        return (req) => authzGuardStub({ user }).withPermission(permission, handler)(req);
      },
      requirePermission: (permission, opts) =>
        authzGuardStub({ user }).withPermission(permission, async (_r, _c, auth) => auth)(opts.request),
    },
    "@/lib/postgres.mjs": { getPostgresPool: () => ({}) },
    "@/lib/contact-center/history-copilot.mjs": {
      historySnapshot: async (_db, auth, input) => {
        assert.ok(permitsHistoryCopilot(auth.can));
        return {
          context: "c",
          revision,
          closed: true,
          ...(input.days && { journey: { days: input.days }, journeyEvidence: [{ excerpt: "private" }] }),
        };
      },
    },
    "@/lib/contact-center/live-copilot-analysis.mjs": {
      analyzeLive: async () => {
        if (change) revision = "b";
        return { answer: "classified answer" };
      },
    },
  };
  const route = await loadRoute("app/api/contact-center/interactions/history/copilot/route.js", {
    ...deps,
    "@/lib/contact-center/interaction-copilot-handler": await loadRoute(
      "lib/contact-center/interaction-copilot-handler.js",
      deps,
    ),
  });
  const id = randomUUID();
  const post = (opts = {}) =>
    route.POST(
      new Request("http://localhost/api/contact-center/interactions/history/copilot", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          section: "history",
          mode: "question",
          question: "How did it end?",
          id,
          ...opts,
        }),
      }),
    );
  const visible = (await post({ mode: "snapshot", question: undefined, days: 7 })).body;
  assert.equal(visible.journey.days, 7);
  assert.ok(!("journeyEvidence" in visible));
  for (const invalid of [
    { id: "bad" },
    { days: 31 },
    { days: 0 },
    { days: "7" },
    { address: "other@example.com" },
    { section: "queues" },
    { turns: [] },
    { mode: "snapshot" },
    { agentId: "x" },
  ])
    assert.equal((await post(invalid)).status, 400);
  assert.equal((await post()).body.result.answer, "classified answer");
  change = true;
  const result = await post();
  assert.equal(result.status, 409);
  assert.doesNotMatch(JSON.stringify(result.body), /classified answer/);
  user = { id: "a", roles: ["agent"] };
  assert.equal((await post()).status, 403);
  user = null;
  assert.equal((await post()).status, 401);
});

test("history sentiment covers the beginning, lowest point and end, ignoring other speakers and unknown scores", () => {
  const turns = [-26, -72, -20, 0, 9, 12, 34].map((score) => ({ score, role: "customer" }));
  turns.push({ role: "agent", score: -99 });
  const signal = sentimentSignal(turns, { requestedSupervisor: true }, true);
  assert.deepEqual([signal.low.score, signal.value, signal.delta, signal.request], [-72, 34, 60, false]);
  assert.equal(sentimentSignal([...turns, { role: "customer" }], null, true).value, null);
  assert.equal(sentimentSignal(turns, null, true, true).value, null);
  const { rows } = recordingTurns({
    transcription_speaker_turns: [{ speaker: "1", text: "Call me at +48123456789", start: 0 }],
  });
  assert.equal(rows[0].role, "unknown");
  assert.equal(rows[0].at, null);
  assert.match(rows[0].text, /\[phone\]/);
  assert.equal(sentimentSignal(rows, null, true).value, null);
});

test("long histories retain both ends, mark sampling, and separate business resolution from closure", () => {
  const turns = Array.from({ length: 240 }, (_, i) => ({ role: "customer", text: "message " + i }));
  const body = livePrompt(
    {
      closed: true,
      turns,
      events: [],
      offers: [],
      channelEvents: [],
      wrapup: ["Escalated"],
      ended: "2026-12-01T10:00:00Z",
    },
    "pl-PL",
  );
  assert.match(body.messages[0].content, /closed interaction/);
  assert.match(body.messages[0].content, /"outcome":.*"turningPoint":/);
  const { evidence: e } = JSON.parse(body.messages[1].content);
  assert.deepEqual(
    [e.turns[0].text, e.turns.at(-1).text, e.partial, e.customerTurns.length],
    ["message 0", "message 239", true, 80],
  );
  assert.deepEqual(e.wrapup, ["Escalated"]);
  assert.equal(e.ended, "2026-12-01T10:00:00Z");
  assert.equal(body.tools, undefined);
});

test("archive handoff follows Telnyx pages, deduplicates turns and reports incomplete reads", async (t) => {
  const old = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-key";
  t.after(() => {
    if (old == null) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = old;
  });
  const link = { ai_assistant_id: "bot", ai_call_control_id: "call" };
  const db = { query: async () => ({ rowCount: 0 }) };
  const turn = (i) => ({
    id: String(i),
    role: "assistant",
    content: "Hi",
    sent_at: "2026-12-01T10:00:0" + i + "Z",
    metadata: { end_user_perceived_latency_ms: 100 * i },
  });
  const request = (fail) => async (url) => {
    if (!String(url).includes("/messages"))
      return Response.json({
        data: [{ id: "c", metadata: { assistant_id: "bot", call_control_id: "call" } }],
      });
    if (String(url).includes("number]=2"))
      return fail ? new Response(null, { status: 503 }) : Response.json({ data: [turn(2), turn(1)] });
    return Response.json({ data: [turn(3), turn(2)], meta: { total_pages: 2 } });
  };
  const result = await readLiveHandoff(db, link, false, request(false), true);
  assert.equal(result.partial, false);
  assert.deepEqual(
    result.latency.turns.map((t) => t.ms),
    [100, 200, 300],
  );
  assert.equal((await readLiveHandoff(db, link, false, request(true), true)).partial, true);
});

test("PostgreSQL history isolates terminal data by channel, queue, agent and content permission", async (t) => {
  const db = await prepareAcdTestPool("acd_core_test_history_copilot");
  if (!db) return t.skip("Local PostgreSQL unavailable");
  t.after(() => db.end());
  await seedAgent(db, "sam");
  await seedQueue(db, "support", ["sam"]);
  const conversationId = randomUUID();
  await db.query("INSERT INTO acd_conversations(id,channel) VALUES($1,'chat')", [conversationId]);
  const { id } = await createWorkItem(db, {
    channel: "chat",
    direction: "inbound",
    conversationId,
    queueId: "support",
    customerAddress: "caller",
    ccAddress: "support",
  });
  const auth = {
    user: { id: "supervisor" },
    access: { wildcard: true },
    can: () => true,
    scope: { restricted: true, channels: ["chat"], queueIds: ["support"] },
  };
  const get = (override = {}) => historySnapshot(db, { ...auth, ...override }, { id });
  await assert.rejects(get(), { status: 404 });
  await db.query(
    "UPDATE acd_work_items SET state='queued',created_at=now()-interval '2 minutes',enqueued_at=now()-interval '2 minutes' WHERE id=$1",
    [id],
  );
  await openSegment(db, {
    workItemId: id,
    kind: "queue_wait",
    queueId: "support",
    startedAt: "2026-01-01T10:00:00Z",
  });
  await db.query("UPDATE acd_segments SET ended_at=started_at+interval '38 seconds' WHERE work_item_id=$1", [
    id,
  ]);
  await openSegment(db, {
    workItemId: id,
    kind: "agent",
    agentId: "sam",
    queueId: "support",
    startedAt: "2026-01-01T10:00:38Z",
    answeredAt: "2026-01-01T10:00:38Z",
  });
  await db.query(
    "UPDATE acd_segments SET ended_at=started_at+interval '82 seconds' WHERE work_item_id=$1 AND kind='agent'",
    [id],
  );
  await db.query("UPDATE acd_work_items SET state='completed',terminal_at=now() WHERE id=$1", [id]);
  await db.query(
    "INSERT INTO acd_messages(id,conversation_id,work_item_id,sender_role,sender_id,client_id,body) VALUES($1::uuid,$2,$3,'customer','visitor',$1::text,$4)",
    [randomUUID(), conversationId, id, "Refund question"],
  );
  const snapshot = await get();
  assert.deepEqual(
    [snapshot.closed, snapshot.waitSeconds, snapshot.talkSeconds, snapshot.turns[0].text],
    [true, 38, 82, "Refund question"],
  );
  assert.equal(snapshot.revision, (await get()).revision);
  for (const scope of [{ channels: ["voice"] }, { queueIds: ["private"] }, { teamAgentIds: ["other"] }])
    await assert.rejects(get({ scope: { restricted: true, ...scope } }), { status: 404 });
  await assert.rejects(get({ can: (k) => k !== "copilot:use" }), { status: 403 });
  for (const key of ["interactions:read", "monitor:read"]) {
    const limited = await get({ can: (k) => k !== key });
    assert.deepEqual(limited.turns, []);
    assert.notEqual(limited.revision, snapshot.revision);
  }
});

test("SLA uses recorded service or closure, never the current clock for a closed unserved visit", () => {
  const base = {
    started: "2026-12-01T10:00:00Z",
    deadline: "2026-12-01T10:00:30Z",
    ended: "2026-12-01T10:00:42Z",
  };
  assert.equal(slaTiming({ ...base, state: "met", served: base.deadline }).margin, 0);
  assert.equal(slaTiming({ ...base, state: "breached", served: "2026-12-01T10:00:38Z" }).margin, -8);
  assert.equal(slaTiming({ ...base, state: "breached" }, "2026-12-02T10:00:00Z").margin, -12);
  assert.equal(slaTiming({ ...base, state: "excluded" }), null);
  assert.equal(slaVerdict(["breached", "met"]), "breached");
  assert.equal(slaVerdict([]), "unavailable");
});

test("journey analysis restricts citations and sentiment to supplied customer evidence", () => {
  const sources = [
    { number: 1, customer: "Thanks!" },
    { number: 2, customer: "" },
    { number: 3, customer: "Bad", score: -65 },
  ];
  const request = journeyPrompt(
    { journey: { items: [{ id: "private-id" }] }, journeyEvidence: sources },
    "en",
  );
  assert.doesNotMatch(JSON.stringify(request), /private-id/);
  const analysis = parseJourneyAnalysis(
    {
      summary: "Update",
      topics: [{ label: "Payment", sources: [1, 1, 5] }],
      scores: [1, 2, 3, 5].map((number) => ({ number, value: 60 })),
    },
    sources,
  );
  assert.deepEqual(analysis.scores, { 1: 60 });
  assert.deepEqual(analysis.topics[0].sources, [1]);
});

test("archived journey links unique aliases within the selected closure window and respects per-record grants", async (t) => {
  const db = await prepareAcdTestPool("acd_core_test_copilot_journey");
  if (!db) return t.skip("Local PostgreSQL unavailable");
  t.after(() => db.end());
  await seedQueue(db, "main", []);
  await seedQueue(db, "other", []);
  await ensureOutboundTestSchema(db);
  await db.query(`ALTER TABLE contacts ADD COLUMN IF NOT EXISTS email_address_1 text,ADD COLUMN IF NOT EXISTS email_address_2 text;
 CREATE TABLE IF NOT EXISTS aa_workflow_sessions(work_item_id uuid,started_at timestamptz,transcriptions jsonb);
 CREATE TABLE IF NOT EXISTS cc_email_threads(conversation_id uuid,subject text);
 INSERT INTO contacts(id,phone,email_address_1) VALUES('c','+48 555 123 400','test@example.org')`);
  const phone = "0048555123400";
  async function add(
    days,
    channel = "sms",
    customerAddress = phone,
    queueId = "main",
    direction = "inbound",
    attributes = {},
  ) {
    const conversationId = randomUUID();
    await db.query("INSERT INTO acd_conversations(id,channel) VALUES($1,$2)", [conversationId, channel]);
    const { id } = await createWorkItem(db, {
      channel,
      customerAddress,
      queueId,
      conversationId,
      direction,
      attributes,
    });
    await db.query(
      `UPDATE acd_work_items SET created_at='2026-12-02T09:58:00Z'::timestamptz-$2*interval '24 hours',terminal_at='2026-12-02T10:00:00.123456Z'::timestamptz-$2*interval '24 hours',state='completed' WHERE id=$1`,
      [id, days],
    );
    await db.query(
      "INSERT INTO acd_messages(id,conversation_id,work_item_id,sender_role,sender_id,client_id,body) VALUES($1::uuid,$2,$3,'customer','sender',$1::text,$4)",
      [randomUUID(), conversationId, id, "Refund test@example.org"],
    );
    return id;
  }
  const id = await add(0);
  const email = await add(3, "email", "TEST@example.org");
  await add(7, "whatsapp", phone, "main", "outbound");
  await add(30);
  await add(-1);
  await add(2, "sms", phone, "other");
  await add(2, "sms", phone, "main", "inbound", { contact_id: "someone-else" });
  await db.query("DELETE FROM acd_sla_measurements");
  for (const [work, queue, sec] of [
    [id, "main", 42],
    [id, "main", 18],
    [email, "main", 12],
    [id, "other", 48],
  ]) {
    await db.query(
      `INSERT INTO acd_sla_measurements(id,work_item_id,scope_key,channel,queue_id,policy,started_at,deadline_at,served_at)
 SELECT $1::uuid,id,$1::text,channel,$3,'{"status":"configured","targetPercentage":80}',created_at,created_at+interval '30 seconds',created_at+$4*interval '1 second' FROM acd_work_items WHERE id=$2`,
      [randomUUID(), work, queue, sec],
    );
  }
  const auth = {
    user: { id: "supervisor" },
    access: { wildcard: true },
    can: () => true,
    scope: { restricted: true, queueIds: ["main"] },
  };
  const get = (days, opts = {}) => historySnapshot(db, { ...auth, ...opts }, { id, days });
  const week = await get(7);
  assert.deepEqual(
    week.journey.items.map((r) => r.id),
    [id, email],
  );
  assert.equal(week.journey.sla.denominator, 3);
  assert.equal(week.journey.sla.met, 2);
  assert.equal(week.journey.sla.target, 80);
  assert.equal(week.journey.coverage, 2);
  const compare = async (snapshot, authz) => {
    const options = await supervisorJourneyOptions(db, authz, {
      from: snapshot.journey.from,
      to: snapshot.journey.until,
    });
    const identity = await resolveJourneyContact(db, "c", "");
    const [full] = await journeysForContacts(db, [identity], options.scopes, options);
    assert.deepEqual(
      snapshot.journey.items.map((r) => r.key),
      full.items.map((r) => r.key),
    );
    assert.deepEqual(
      snapshot.journey.items.map((r) => r.at),
      full.items.map((r) => r.created_at),
    );
    assert.equal(snapshot.journey.aiPartial, full.aiPartial);
  };
  await compare(week, auth);
  assert.doesNotMatch(JSON.stringify(week), /test@example.org/i);
  assert.equal(week.revision, (await get(7)).revision);
  const month = await get(30);
  assert.deepEqual(month.journey.channels, { sms: 1, email: 1, whatsapp: 1 });
  await compare(month, auth);
  assert.equal(month.journey.inbound, 2);
  assert.equal((await get(7, { can: (k) => k !== "interactions:read" })).journey.coverage, 0);
  assert.equal(
    (await get(7, { scope: { restricted: true, channels: ["sms"], queueIds: ["main"] } })).journey.total,
    1,
  );
  for (const key of ["contacts:read", "reports:read", "screen:supervisor.analytics.customer-journey"])
    await assert.rejects(get(7, { can: (k) => k !== key }), { status: 403 });
  await assert.rejects(get(7, { scope: { restricted: true, queueIds: ["other"] } }), { status: 404 });
  await assert.rejects(get(31), { status: 400 });
  // The same standalone campaign and AI conversation must appear in both surfaces.
  // A handoff linked by AI ID must still be just one entry.
  const campaign = randomUUID();
  await db.query("INSERT INTO outbound_campaigns(id,name,channel) VALUES($1,'Updates','sms')", [campaign]);
  await db.query(
    `INSERT INTO outbound_attempt_ledger(campaign_id,status,channel,to_address,provider_message_id,created_at)
    VALUES($1,'completed','sms',$2,'fixture','2026-11-29T12:30:00Z')`,
    [campaign, phone],
  );
  await db.query(
    `UPDATE acd_work_items SET attributes=attributes || '{"ai_conversation_id":"linked"}' WHERE id=$1`,
    [id],
  );
  t.mock.method(globalThis, "fetch", async (url) => {
    const query = new URL(url).searchParams;
    const data =
      query.get("metadata->contact_id") === "eq.c"
        ? ["linked", "standalone"].map((name) => ({
            id: name,
            created_at: "2026-11-29T12:31:00Z",
            metadata: {
              contact_id: "c",
              telnyx_conversation_channel: "phone_call",
              telnyx_call_direction: "incoming",
            },
          }))
        : [];
    return Response.json({ data });
  });
  const broad = { ...auth, scope: { restricted: false } };
  const extended = await get(7, broad);
  await compare(extended, broad);
  assert.equal(extended.journey.items.filter((r) => r.key.startsWith("attempt-")).length, 1);
  assert.equal(extended.journey.items.filter((r) => r.key === "ai-standalone").length, 1);
  assert.equal(extended.journey.items.find((r) => r.id === id).ai, true);
  assert.ok(!extended.journey.items.some((r) => r.key === "ai-linked"));
  assert.equal(extended.journey.outbound, 1);
  const withoutAI = await get(7, { ...broad, can: (key) => !Array.isArray(key) });
  assert.ok(!withoutAI.journey.items.some((r) => r.key === "ai-standalone"));
  assert.ok(!withoutAI.journeyEvidence.some((r) => r.ai_id));
  assert.ok((await get(7)).journey.items.every((r) => r.id));
  await db.query("INSERT INTO contacts(id,phone) VALUES('c2',$1)", [phone]);
  const shared = await get(30);
  assert.equal(shared.journey.match, "single");
  assert.equal(shared.journey.total, 1);
});
