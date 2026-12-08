import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { prepareAcdTestPool } from "./helpers/acd-test-db.mjs";
import { createAssistantEventReceiver, bindEventSession } from "../lib/ai/assistant-event-receiver.mjs";
import {
  ensureMonitorStore,
  acceptMonitorEvents,
  listMonitorCalls,
  readMonitorCall,
  syncMonitorCalls,
  monitorReceiverStatus,
} from "../lib/ai/assistant-monitor-store.mjs";

const pool = await prepareAcdTestPool("acd_standalone_assistant_monitor_test");
after(async () => pool?.end());
const config = { url: "wss://test.example/assistant-events", token: "local-ws-test", identifier: "test-monitor-token" };
const session = {
  assistant_id: "assistant-primary",
  conversation_id: randomUUID(),
  call_control_id: "v3:controlled",
  call_session_id: randomUUID(),
  call_leg_id: randomUUID(),
  direction: "inbound",
};
const metadata = { ...session, to: "+442079460148", from: "+442079460123", telnyx_conversation_channel: "phone_call" };
const conversation = { id: session.conversation_id, metadata };
const assistant = (id) => ({ id, websocket_settings: { enabled: true, url: config.url, auth_ref: config.identifier } });
const options = {
  config,
  request: async (path) =>
    path.startsWith("/ai/assistants/") ? assistant(path.split("/").pop()) : { data: conversation },
};
const bind = (id, opts = options) => bindEventSession(pool, session, id, opts);
const list = () => listMonitorCalls(pool, session.assistant_id, { config });
const read = (binding, id = null) => readMonitorCall(pool, id, binding.monitorId, { config });
const delta = (delta, id = "first") => ({ type: "response.text.delta", item_id: id, delta });
const msg = (text, id = "question") => ({
  type: "conversation.item.created",
  item: { id, role: "user", type: "message", status: "completed", content: text },
});
const run = (name, fn) => test(name, { skip: !pool }, fn);
beforeEach(async () => {
  if (!pool) return;
  await ensureMonitorStore(pool);
  await pool.query("TRUNCATE cc_assistant_monitor_sessions, cc_assistant_monitor_config");
  await pool.query(
    `INSERT INTO cc_assistant_monitor_config(assistant_id,enabled,receiver_url,auth_ref,updated_by)
    VALUES ('assistant-primary',true,$1,$2,'admin'),('assistant-secondary',true,$1,$2,'admin')`,
    [config.url, config.identifier],
  );
});

run("monitor cache isolates provider credentials, endpoints and receiver secrets", async (t) => {
  const previous = { TELNYX_API_KEY: process.env.TELNYX_API_KEY, TELNYX_BASE_PATH: process.env.TELNYX_BASE_PATH };
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const key = randomUUID();
  const base = "https://provider.example.test";
  process.env.TELNYX_API_KEY = key;
  process.env.TELNYX_BASE_PATH = base;
  const binding = await bind("account-a");
  assert.equal((await read(binding)).id, binding.monitorId);
  const { rows } = await pool.query("SELECT account_key FROM cc_assistant_monitor_sessions");
  assert.match(rows[0].account_key, /^[a-f0-9]{64}$/);
  assert.ok(!rows[0].account_key.includes(key));

  process.env.TELNYX_API_KEY = randomUUID();
  assert.deepEqual(await list(), []);
  assert.equal(await read(binding), null);
  const other = await bind("account-b");
  assert.notEqual(other.monitorId, binding.monitorId);
  assert.deepEqual((await list()).map((call) => call.id), [other.monitorId]);

  process.env.TELNYX_API_KEY = key;
  process.env.TELNYX_BASE_PATH = "https://other.example.test";
  assert.equal(await read(binding), null);
  process.env.TELNYX_BASE_PATH = base;
  const rotated = { ...config, token: randomUUID() };
  assert.equal(await readMonitorCall(pool, null, binding.monitorId, { config: rotated }), null);
  assert.deepEqual((await list()).map((call) => call.id), [binding.monitorId]);
});

run(
  "authenticated WebSocket on a direct number delivers both turns, never creates ACD work and marks a gap on disconnect",
  async () => {
    const receiver = createAssistantEventReceiver({
      config: () => config,
      request: options.request,
      getPool: () => pool,
    });
    const server = createServer();
    server.on("upgrade", receiver.upgrade);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const connect = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/assistant-events`, {
        headers: { Authorization: "Bearer " + config.token },
      });
      await once(ws, "open");
      return ws;
    };
    const poll = async (check) => {
      for (let i = 0; i < 100; i++) {
        const result = await check();
        if (result) return result;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw Error("Session did not update");
    };
    try {
      const ws = await connect();
      for (const event of [
        { type: "session.created", session },
        { type: "heartbeat" },
        msg("Where is it?"),
        delta("In transit"),
      ])
        ws.send(JSON.stringify(event));
      const call = await poll(async () => {
        const row = (await list())[0];
        return row?.messageCount === 2 && row;
      });
      assert.equal(call.eventCount, 3);
      assert.equal(call.status, "active");
      assert.equal(call.lastMessageFinal, false);
      assert.equal(call.caller, metadata.from);
      const status = await monitorReceiverStatus(pool, session.assistant_id, { config });
      assert.equal(status.connected, true);
      assert.ok(Date.parse(status.lastSeenAt));
      assert.deepEqual(await monitorReceiverStatus(pool, "assistant-secondary", { config }), {
        lastSeenAt: null,
        connected: false,
      });
      assert.equal((await pool.query("SELECT count(*) FROM acd_work_items")).rows[0].count, "0");
      const detail = await readMonitorCall(pool, null, call.id, { config });
      assert.deepEqual(
        detail.turns.map((x) => x.role),
        ["customer", "assistant"],
      );
      assert.doesNotMatch(JSON.stringify(detail), /v3:controlled|local-ws-test/);
      ws.close();
      await once(ws, "close");
      await poll(async () => (await list())[0]?.status === "reconnecting");
      assert.equal((await monitorReceiverStatus(pool, session.assistant_id, { config })).connected, false);
      assert.equal((await readMonitorCall(pool, null, call.id, { config })).gaps.length, 1);
    } finally {
      receiver.close();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

run(
  "unknown UUID invitation, spoofed metadata, remote settings, closed calls, ACD and disabled enrollments fail closed",
  async () => {
    const bad = async (data) =>
      assert.rejects(
        bind("bad", {
          config,
          request: async (path) => (path.startsWith("/ai/assistants/") ? assistant(session.assistant_id) : data),
        }),
      );
    await bad({ ...conversation, metadata: { ...metadata, to: randomUUID() + "@assistant-primary.sip.telnyx.com" } });
    await bad({ ...conversation, metadata: { ...metadata, telnyx_conversation_channel: "web_chat" } });
    await bad({ ...conversation, metadata: { ...metadata, assistant_id: "assistant-fake" } });
    await bad({ ...conversation, metadata: { ...metadata, call_control_id: "v3:other" } });
    await bad({ ...conversation, id: randomUUID() });
    await bad({ ...conversation, status: "ended" });
    await assert.rejects(
      bind("bad", {
        config,
        request: async (path) =>
          path.startsWith("/ai/assistants/")
            ? { id: session.assistant_id, websocket_settings: { enabled: true, url: "wss://remote.example" } }
            : conversation,
      }),
    );
    const id = randomUUID();
    await pool.query(
      "INSERT INTO acd_work_items(id,channel,direction,state,provider_session_id) VALUES ($1,'voice','inbound','active',$2)",
      [id, session.call_session_id],
    );
    await assert.rejects(bind("bad"));
    await pool.query("DELETE FROM acd_work_items WHERE id=$1", [id]);
    await pool.query("UPDATE cc_assistant_monitor_config SET enabled=false");
    await assert.rejects(bind("bad"));
    assert.deepEqual(await list(), []);
  },
);

run(
  "concurrent sockets fence older writes, history backfills and revoking enrollment invalidates reads and writes",
  async () => {
    const old = await bind("older");
    await acceptMonitorEvents(pool, old, "older", [delta("Green bicy")], options);
    await acceptMonitorEvents(pool, old, "older", [], { ...options, disconnect: true });
    const next = await bind("newer");
    assert.equal(next.monitorId, old.monitorId);
    await assert.rejects(acceptMonitorEvents(pool, old, "older", [delta("stale")], options));
    assert.equal(await read(next, "assistant-secondary"), null);
    const at = new Date().toISOString();
    await syncMonitorCalls(pool, {
      config,
      request: async () => ({
        data: [
          { role: "assistant", text: "Green bicycle", sent_at: at },
          { role: "user", text: "Parcel?", sent_at: at },
        ],
      }),
    });
    const state = await read(next);
    assert.equal(state.turns.length, 2);
    assert.ok(state.turns.some((t) => t.text === "Green bicycle" && t.isFinal));
    assert.ok(state.gaps[0].end);
    assert.ok(state.partial);
    await pool.query("UPDATE cc_assistant_monitor_config SET enabled=false,updated_at=clock_timestamp()");
    assert.deepEqual(await list(), []);
    assert.equal(await read(next), null);
    await assert.rejects(acceptMonitorEvents(pool, next, "newer", [delta("something")], options));
    await pool.query("UPDATE cc_assistant_monitor_config SET enabled=true,updated_at=clock_timestamp()");
    assert.equal(await read(next), null);
  },
);

run("invalid conversation IDs cannot issue provider requests on admission or history refresh", async () => {
  await bind("safe");
  const requests = [];
  const request = async (path) => {
    requests.push(path);
    return { data: [] };
  };
  for (const id of ["..", "../other", "https://invalid.example", "//other", "a?b", "a#b", "%2e%2e", "a".repeat(161)]) {
    await assert.rejects(
      bindEventSession(pool, { ...session, conversation_id: id }, "invalid", { config, request }),
      /Missing conversation identity/,
    );
    await pool.query("UPDATE cc_assistant_monitor_sessions SET conversation_id=$1, next_poll_at=now()", [id]);
    await syncMonitorCalls(pool, { config, request });
    assert.deepEqual(requests, []);
  }
  await pool.query("UPDATE cc_assistant_monitor_sessions SET conversation_id=$1, next_poll_at=now()", ["valid_01-ab"]);
  await syncMonitorCalls(pool, { config, request });
  assert.deepEqual(requests, ["/ai/conversations/valid_01-ab/messages?page[number]=1&page[size]=100"]);
});

run("history backfills three pages of redacted messages up to the monitor window", async () => {
  const binding = await bind("pages", {
    ...options,
    request: async (path) =>
      path.startsWith("/ai/assistants/")
        ? { ...assistant(session.assistant_id), privacy_settings: { pii_redaction: "redact" } }
        : { data: conversation },
  });
  await pool.query("UPDATE cc_assistant_monitor_sessions SET next_poll_at=now()");
  const pages = [];
  const now = Date.now();
  await syncMonitorCalls(pool, {
    config,
    request: async (path) => {
      const page = Number(new URL(path, "https://example.org").searchParams.get("page[number]"));
      pages.push(page);
      return {
        meta: { total_pages: 5, page_number: page },
        data: Array.from({ length: 100 }, (_, i) => {
          const n = (page - 1) * 100 + i;
          return { role: "user", text: "Turn " + n, sent_at: new Date(now - n * 1000).toISOString() };
        }),
      };
    },
  });
  assert.deepEqual(pages, [1, 2, 3]);
  const result = await read(binding);
  assert.equal(result.turns.length, 240);
  assert.equal(result.turns[0].text, "Turn 239");
  assert.equal(result.turns.at(-1).text, "Turn 0");
  assert.ok(result.partial);
});

run("a failed later history page cannot publish the first page before handoff checks", async () => {
  const binding = await bind("pages");
  await pool.query("UPDATE cc_assistant_monitor_sessions SET next_poll_at=now()");
  let requests = 0;
  await syncMonitorCalls(pool, {
    config,
    request: async () => {
      if (++requests === 2) throw Error("Second page unavailable");
      return { meta: { total_pages: 2 }, data: [{ role: "user", text: "Hold", sent_at: new Date().toISOString() }] };
    },
  });
  assert.equal(requests, 2);
  assert.deepEqual((await read(binding)).turns, []);
});

run("reconnect cannot let an earlier slow lookup take ownership", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const old = bind("older", {
    config,
    request: async (path) => {
      await gate;
      return options.request(path);
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  const current = await bind("newer");
  release();
  await assert.rejects(old);
  await acceptMonitorEvents(pool, current, "newer", [msg("ok")], options);
  assert.equal((await read(current)).turns[0].text, "ok");
});

run(
  "authorized handoff cuts over mid-batch with no previous transcript; unassigned handoff suppresses all subsequent frames",
  async () => {
    const binding = await bind("test");
    const oldId = binding.monitorId;
    await acceptMonitorEvents(
      pool,
      binding,
      "test",
      [msg("old"), { type: "telnyx.assistant.handoff", to_assistant_id: "assistant-secondary" }, msg("new")],
      options,
    );
    assert.equal(await readMonitorCall(pool, null, oldId, { config }), null);
    assert.deepEqual(await list(), []);
    const moved = await read(binding, "assistant-secondary");
    assert.equal(moved.turns.length, 1);
    assert.equal(moved.turns[0].text, "new");
    await assert.rejects(
      acceptMonitorEvents(
        pool,
        binding,
        "test",
        [{ type: "telnyx.assistant.handoff", to_assistant_id: "assistant-external" }, msg("private", "elsewhere")],
        options,
      ),
    );
    await acceptMonitorEvents(pool, binding, "test", [msg("private", "new")], options);
    assert.equal((await read(binding)).status, "ended");
    assert.doesNotMatch(JSON.stringify(await read(binding)), /private/);
    await assert.rejects(bind("reconnect"));
  },
);

run("hangup removes the call immediately and bounded reconciliation expires the detail cache", async () => {
  const binding = await bind("test");
  await acceptMonitorEvents(
    pool,
    binding,
    "test",
    [msg("question"), { type: "telnyx.call.hangup", cause: "normal_clearing" }],
    options,
  );
  await acceptMonitorEvents(
    pool,
    binding,
    "test",
    [{ type: "session.ended", reason: "hangup", duration_sec: 55 }],
    options,
  );
  assert.deepEqual(await list(), []);
  assert.equal((await read(binding)).durationSeconds, 55);
  let requests = 0;
  const history = async () => {
    requests++;
    return { data: [{ role: "assistant", text: "Delayed answer", sent_at: new Date(Date.now() - 500).toISOString() }] };
  };
  await syncMonitorCalls(pool, { config, request: history });
  await syncMonitorCalls(pool, { config, request: history });
  assert.equal(requests, 1);
  assert.ok((await read(binding)).turns.some((t) => t.text === "Delayed answer" && t.isFinal));
  await pool.query("UPDATE cc_assistant_monitor_sessions SET ended_at=now()-interval '100 seconds',next_poll_at=now()");
  await syncMonitorCalls(pool, { config, request: history });
  assert.equal(requests, 1);
  await pool.query("UPDATE cc_assistant_monitor_sessions SET ended_at=now()-interval '4 minutes'");
  assert.equal(await read(binding), null);
  await syncMonitorCalls(pool, options);
  assert.equal((await pool.query("SELECT count(*) FROM cc_assistant_monitor_sessions")).rows[0].count, "0");
});

run("disabled provider history is never polled and live data is removed on hangup", async () => {
  const binding = await bind("test", {
    config,
    request: async (path) =>
      path.startsWith("/ai/assistants/")
        ? { ...assistant(session.assistant_id), privacy_settings: { data_retention: false } }
        : conversation,
  });
  await acceptMonitorEvents(pool, binding, "test", [msg("question")], options);
  assert.equal((await read(binding)).historyEnabled, false);
  let polls = 0;
  await syncMonitorCalls(pool, {
    config,
    request: async () => {
      polls++;
    },
  });
  assert.equal(polls, 0);
  await acceptMonitorEvents(pool, binding, "test", [{ type: "telnyx.call.hangup" }], options);
  await acceptMonitorEvents(pool, binding, "test", [{ type: "session.ended" }], options);
  assert.equal(await read(binding), null);
});

run("history revealing a missed handoff closes the old scope before exposing any unlabeled messages", async () => {
  const binding = await bind("test");
  await acceptMonitorEvents(pool, binding, "test", [msg("before the gap")], options);
  await acceptMonitorEvents(pool, binding, "test", [], { ...options, disconnect: true });
  const at = new Date().toISOString();
  await syncMonitorCalls(pool, {
    config,
    request: async () => ({
      data: [
        { role: "assistant", text: "foreign", sent_at: at, metadata: { assistant_id: "assistant-secondary" } },
        { role: "user", text: "unlabeled", sent_at: at },
      ],
    }),
  });
  assert.deepEqual(await list(), []);
  const stopped = await read(binding);
  assert.equal(stopped.endReason, "assistant_changed");
  assert.deepEqual(stopped.turns, []);
  assert.equal((await pool.query("SELECT next_poll_at FROM cc_assistant_monitor_sessions")).rows[0].next_poll_at, null);
  await assert.rejects(bind("reconnected"));
});
