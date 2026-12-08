import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import WebSocket from "ws";
import { createAssistantEventReceiver } from "../lib/ai/assistant-event-receiver.mjs";

test("receiver rejects missing credentials, buffers during correlation and flushes before disconnect", async () => {
  const received = [], disconnected = [];
  const receiver = createAssistantEventReceiver({ config: () => ({ token: "test-only" }), getPool: () => ({}),
    bind: async (_pool, session) => { assert.equal(session.conversation_id, "owned"); await new Promise(r => setTimeout(r, 180)); return "invitation"; },
    accept: async (_pool, id, _connection, events) => { assert.equal(id, "invitation"); received.push(...events); },
    disconnect: async (_pool, id) => disconnected.push(id),
  });
  const server = createServer(); server.on("upgrade", receiver.upgrade);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `ws://127.0.0.1:${server.address().port}/assistant-events`;
  try {
    const rejected = new WebSocket(url); rejected.on("error", () => {});
    const [, response] = await once(rejected, "unexpected-response"); assert.equal(response.statusCode, 401); response.resume(); rejected.terminate();
    const client = new WebSocket(url, { headers: { Authorization: "Bearer test-only" } }); await once(client, "open");
    client.send(JSON.stringify({ type: "session.created", session: { conversation_id: "owned" } }));
    client.send(JSON.stringify({ type: "response.text.delta", item_id: "one", delta: "hello" }));
    await new Promise(resolve => setTimeout(resolve, 250));
    client.send(JSON.stringify({ type: "response.text.delta", item_id: "one", delta: " world" }));
    client.close(); await once(client, "close"); await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(received.map(e => e.delta).join(""), "hello world"); assert.deepEqual(disconnected, ["invitation"]);
  } finally { receiver.close(); await new Promise(resolve => server.close(resolve)); }
});

test("conversation lookup and history stay on the configured provider even on a redirect", async (t) => {
  const { readAssistantConversation } = await import("../lib/ai/assistant-monitor-store.mjs");
  const previous = { TELNYX_API_KEY: process.env.TELNYX_API_KEY, TELNYX_BASE_PATH: process.env.TELNYX_BASE_PATH };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  async function listen(handler) {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    return "http://127.0.0.1:" + server.address().port;
  }
  let redirected = 0;
  const other = await listen((_req, res) => {
    redirected++;
    res.end("{}");
  });
  const hits = [];
  process.env.TELNYX_BASE_PATH = await listen((req, res) => {
    hits.push(req.url);
    if (req.url === "/v2/ai/conversations/valid") return res.end('{"id":"valid"}');
    res.writeHead(307, { Location: other + "/unexpected" });
    res.end();
  });
  process.env.TELNYX_API_KEY = "test-only";
  assert.deepEqual(await readAssistantConversation("valid"), { id: "valid" });
  await assert.rejects(readAssistantConversation("blocked"), { status: 504 });
  await assert.rejects(readAssistantConversation("blocked", { page: 1 }), { status: 504 });
  for (const page of [0, 11, 1.2, "1&other=1"]) await assert.rejects(readAssistantConversation("blocked", { page }));
  assert.equal(redirected, 0);
  assert.deepEqual(hits, [
    "/v2/ai/conversations/valid",
    "/v2/ai/conversations/blocked",
    "/v2/ai/conversations/blocked/messages?page[number]=1&page[size]=100",
  ]);
});
