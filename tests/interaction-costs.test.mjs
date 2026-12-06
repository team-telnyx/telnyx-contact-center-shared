import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  collectCostReference,
  readCostTree,
} from "../lib/interaction-costs/provider.mjs";
import { readInteractionCosts } from "../lib/interaction-costs/report.mjs";
import { processCostBatch } from "../lib/interaction-costs/worker.mjs";

function node(id, type, amount, record = {}, children = []) {
  return {
    id,
    event_name: type,
    cost: { currency: "USD", event_cost: amount },
    record,
    children,
  };
}
function response(root, total = root.cost.event_cost) {
  return { session_id: root.id, cost: { currency: "USD", total }, root };
}

test("uses direct amounts, preserves zero and signed adjustments, and collapses overlapping nodes", () => {
  const child = node("turn", "inference", "0.000001");
  const tree = response(
    node("call", "call-session", "0.000000", {}, [
      child,
      child,
      node("credit", "recording", "-0.000004"),
    ]),
    "-0.000003",
  );
  const result = readCostTree(tree, "account");
  assert.equal(result.partial, false);
  assert.deepEqual(
    result.events.map((e) => e.amount),
    ["0.000000", "0.000001", "-0.000004"],
  );
  assert(
    readCostTree({ ...tree, cost: { currency: "USD", total: "5" } }, "account")
      .partial,
  );
});

test("rejects a different message channel and distinguishes explicit zero from missing records", async () => {
  const ref = { channel: "sms", kind: "message", provider_id: "message-id" };
  const record = response(
    node("message-id", "message", "0.000000", { message_type: "SMS" }),
  );
  assert.equal(
    (await collectCostReference(ref, async () => record, "account")).status,
    "matched",
  );
  assert.equal(
    (
      await collectCostReference(
        { ...ref, channel: "whatsapp" },
        async () => record,
        "account",
      )
    ).status,
    "unavailable",
  );
  assert.equal(
    (await collectCostReference(ref, async () => null, "account")).events
      .length,
    0,
  );
});

test("resolves email billing UUID separately and drops unrelated recipient evidence", async () => {
  const ref = {
    channel: "email",
    kind: "email-lookup",
    provider_id: "message-id",
  };
  const get = async (path) =>
    path.startsWith("/detail_records")
      ? {
          data: [
            { message_id: "other", uuid: "ignore", cost: "2" },
            { message_id: "message-id", uuid: "billing-id", cost: "0.000300" },
          ],
        }
      : response(
          node("billing-id", "email", "0.000300", {
            message_id: "message-id",
            cost: "0.000300",
          }),
        );
  const result = await collectCostReference(ref, get, "account");
  assert.equal(result.status, "partial");
  assert.deepEqual(
    result.events.map((e) => e.amount),
    ["0.000300"],
  );
});

test("retains priced inference if the separate chat assistant lookup is delayed", async () => {
  const ref = {
    channel: "chat",
    kind: "chat-lookup",
    provider_id: "conversation",
  };
  async function get(path) {
    if (path.startsWith("/detail_records")) {
      if (path.includes("ai-messaging-assistant"))
        throw Object.assign(new Error("busy"), { retrySeconds: 180 });
      return {
        data: [{ id: "turn", conversation_id: "conversation", cost: "0.003" }],
      };
    }
    return response(
      node("turn", "inference", "0.003", {
        conversation_id: "conversation",
        cost: "0.003",
      }),
    );
  }
  const result = await collectCostReference(ref, get, "account");
  assert.equal(result.status, "partial");
  assert.equal(result.retrySeconds, 180);
  assert.equal(result.events.length, 1);
});

test("keeps independently billed inference on its voice widget when the assistant root is missing", async () => {
  const ref = {
    channel: "voice",
    kind: "ai-voice-assistant",
    provider_id: "voice-conversation",
  };
  const get = async (path) => {
    if (path.startsWith("/session_analysis/ai-voice-assistant/")) return null;
    if (path.startsWith("/detail_records"))
      return {
        data: [
          {
            id: "turn",
            conversation_id: "voice-conversation",
            cost: "0.002089",
          },
        ],
      };
    return response(
      node("turn", "inference", "0.002089", {
        conversation_id: "voice-conversation",
        cost: "0.002089",
      }),
    );
  };
  const result = await collectCostReference(ref, get, "account");
  assert.equal(result.status, "partial");
  assert.equal(result.events[0].product, "LLM Inference");
});

test("empty optional media search leaves coverage neutral", async () => {
  for (const kind of ["streaming-lookup", "storage-lookup"]) {
    assert.equal(
      (
        await collectCostReference(
          { kind, provider_id: "artifact" },
          async () => ({ data: [] }),
          "account",
        )
      ).status,
      "empty",
    );
  }
});

test(
  "attribution, range, scope, currency, coverage, and refresh preserve financial evidence",
  { skip: !process.env.TEST_COST_DATABASE_URL },
  async () => {
    const client = new pg.Client({
      connectionString: process.env.TEST_COST_DATABASE_URL,
    });
    await client.connect();
    const id = "00000000-0000-4000-a000-000000000001",
      other = id.slice(0, -1) + "2",
      pending = id.slice(0, -1) + "3";
    try {
      await client.query(`CREATE TEMP TABLE cc_cost_sources(interaction_id uuid,work_id uuid,channel text,direction text,base_queue text,kind text,provider_id text,service_at timestamptz);
      CREATE TEMP TABLE cc_cost_lookups(channel text,kind text,provider_id text,service_at timestamptz DEFAULT now(),checked_at timestamptz,status text,lease uuid,next_at timestamptz DEFAULT now(),attempts int DEFAULT 0, PRIMARY KEY(channel,kind,provider_id));
      CREATE TEMP TABLE cc_cost_collection_limits(provider text PRIMARY KEY,retry_at timestamptz NOT NULL);
      CREATE TEMP TABLE cc_cost_events(channel text,kind text,provider_id text,event_key text,product text,amount numeric,currency text,occurred_at timestamptz, details jsonb, PRIMARY KEY(channel,kind,provider_id,event_key));
      CREATE TEMP TABLE acd_segments(work_item_id uuid,queue_id text,agent_id text,started_at timestamptz,ended_at timestamptz,seq int);
      CREATE TEMP TABLE cc_queues(id text,name text);
      INSERT INTO cc_queues VALUES('A','North'),('B','South');`);
      await client.query(
        `INSERT INTO acd_segments VALUES ($1,'A','agent-a','2026-03-28','2026-03-29 01:00Z',1),($1,'B','agent-b','2026-03-29 01:00Z','2026-04-02',2)`,
        [id],
      );
      for (const [owner, ref, queue] of [
        [id, "carrier", "B"],
        [id, "copy", "B"],
        [other, "unknown", "A"],
        [pending, "pending", "B"],
      ]) {
        await client.query(
          "INSERT INTO cc_cost_sources VALUES($1,$1,'voice','inbound',$2,'call-session',$3,'2026-03-28 20:00Z')",
          [owner, queue, ref],
        );
        await client.query(
          "INSERT INTO cc_cost_lookups(channel,kind,provider_id,status) VALUES('voice','call-session',$1,$2)",
          [
            ref,
            ref === "unknown"
              ? "unavailable"
              : ref === "pending"
                ? "pending"
                : "matched",
          ],
        );
      }
      for (const [ref, event, time, amount, currency] of [
        ["carrier", "first", "2026-03-28 23:58Z", "0.000001", "USD"],
        ["copy", "first", "2026-03-28 23:58Z", "0.000001", "USD"],
        ["carrier", "later", "2026-03-29 01:01Z", "0.004000", "USD"],
        ["carrier", "euro", "2026-03-31 23:30Z", "5", "EUR"],
      ])
        await client.query(
          "INSERT INTO cc_cost_events VALUES('voice','call-session',$1,$2,'Call Control',$3,$4,$5,'{}')",
          [ref, event, amount, currency, time],
        );
      const params = new URLSearchParams({
        from: "2026-03-28T00:00Z",
        to: "2026-04-02T00:00Z",
        timezone: "Europe/London",
        currency: "USD",
      });
      const scoped = { restricted: true, queueIds: ["A"], channels: ["voice"] };
      for (const interval of ["day", "week", "month"]) {
        params.set("interval", interval);
        for (const group of ["channel", "queue", "product", "direction"]) {
          params.set("group", group);
          const r = await readInteractionCosts(client, params);
          assert.equal(r.totals.spend, "0.004001");
          assert.equal(r.totals.interactions, 3);
          assert.equal(r.totals.unavailable, 1);
          assert.equal(r.totals.pending, 1);
          assert.equal(
            r.timeline.reduce(
              (n, b) => n + Math.round(Number(b.spend) * 1e6),
              0,
            ),
            4001,
          );
          const a = await readInteractionCosts(client, params, scoped);
          assert.equal(a.totals.spend, "0.000001");
        }
      }
      params.set("interaction", id);
      assert.equal(
        (await readInteractionCosts(client, params, scoped)).events.length,
        1,
      );
      params.set("interaction", pending);
      await assert.rejects(readInteractionCosts(client, params, scoped), {
        status: 404,
      });
      params.delete("interaction");
      params.set("currency", "EUR");
      const euro = await readInteractionCosts(client, params);
      assert.equal(
        euro.timeline.find((b) => b.spend != null).bucket,
        "2026-04-01",
      );
      // A billing event claimed by two different work items cannot disclose an amount in either queue.
      await client.query(
        "INSERT INTO cc_cost_sources VALUES($1,$1,'voice','inbound','A','call-session','copy','2026-03-28 20:00Z')",
        [other],
      );
      params.set("currency", "USD");
      params.set("group", "product");
      const ambiguous = await readInteractionCosts(client, params, scoped);
      assert.equal(ambiguous.totals.spend, null);
      assert.equal(ambiguous.groups.length, 0);
      await client.query("UPDATE cc_cost_lookups SET next_at='infinity'");
      const pool = {
        query: (...args) => client.query(...args),
        connect: async () => ({
          query: (...args) => client.query(...args),
          release() {},
        }),
      };
      for (const status of ["matched", "unavailable", "matched"]) {
        await client.query(
          "UPDATE cc_cost_lookups SET next_at=now() WHERE provider_id='pending'",
        );
        await processCostBatch(pool, {
          limit: 1,
          fetchReference: async () => ({
            status,
            events:
              status === "matched"
                ? [
                    {
                      event_key: "zero",
                      amount: "0.000000",
                      product: "Call Control",
                      currency: "USD",
                      details: {},
                    },
                  ]
                : [],
          }),
        });
        assert.equal(
          (
            await client.query(
              "SELECT count(*)::int AS n FROM cc_cost_events WHERE provider_id='pending'",
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await client.query(
              "SELECT status FROM cc_cost_lookups WHERE provider_id='pending'",
            )
          ).rows[0].status,
          status === "unavailable" ? "partial" : "matched",
        );
      }
      await client.query(
        "UPDATE cc_cost_lookups SET next_at=now() WHERE provider_id='pending'",
      );
      await processCostBatch(pool, {
        limit: 1,
        fetchReference: async () => {
          throw Object.assign(new Error("Throttled"), {
            status: 429,
            retrySeconds: 120,
          });
        },
      });
      await client.query(
        "UPDATE cc_cost_lookups SET next_at=now() WHERE provider_id='unknown'",
      );
      assert.equal(
        await processCostBatch(pool, {
          fetchReference: () =>
            assert.fail("Provider cooldown must apply across references"),
        }),
        0,
      );
    } finally {
      await client.end();
    }
  },
);
