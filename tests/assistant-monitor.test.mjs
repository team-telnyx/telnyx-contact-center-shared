import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { effectiveAccess, can } from "../lib/authz/effective.mjs";
import { SYSTEM_ROLES } from "../lib/authz/permissions.mjs";
import * as monitor from "../lib/contact-center/assistant-monitor.mjs";
import { assistantStream } from "../lib/contact-center/assistant-monitor-stream.mjs";
import { livePrompt } from "../lib/contact-center/live-copilot-analysis.mjs";
import { loadRoute } from "./helpers/route-harness.mjs";
import { authzGuardStub } from "./helpers/authz-harness.mjs";
const base = SYSTEM_ROLES.find((r) => r.key === "supervisor");
const limited = {
  ...base,
  key: "limited",
  scopes: {
    objects: { ai_assistants: { mode: "list", ids: ["assistant-test"] } },
    channels: { mode: "list", ids: ["voice"] },
  },
};
async function grant(...roles) {
  const catalogue = new Map(roles.map((r) => [r.key, r]));
  const access = await effectiveAccess({ roles: roles.map((r) => r.key) }, catalogue);
  return { access, can: (k) => can(access, k) };
}
test("monitor grants require all read permissions and respect each role's object and voice scope", async () => {
  const agent = SYSTEM_ROLES.find((r) => r.key === "agent");
  assert.throws(() => monitor.monitorAccess({ can: () => true }), { status: 403 });
  const standard = await grant(base);
  assert(monitor.monitorAccess(standard, true)("assistant-other"));
  const scoped = await grant(limited, agent);
  assert(monitor.monitorAccess(scoped, true)("assistant-test"));
  assert(!monitor.monitorAccess(scoped)("assistant-other"));
  for (const restriction of [
    { channels: { mode: "list", ids: ["chat"] } },
    { queues: { mode: "own" } },
    { campaigns: { mode: "list", ids: ["campaign"] } },
    { teams: { mode: "own" } },
  ]) {
    const blocked = await grant({ ...limited, scopes: restriction }, agent);
    assert.throws(() => monitor.monitorAccess(blocked), { status: 403 });
  }
  const viewer = await grant({ ...limited, permissions: limited.permissions.filter((k) => k !== "copilot:use") });
  assert(monitor.monitorAccess(viewer)("assistant-test"));
  assert.throws(() => monitor.monitorAccess(viewer, true), { status: 403 });
});
const id = randomUUID();
const fixture = () => ({
  id,
  assistantId: "assistant-test",
  conversationId: "conv",
  caller: "+12125550100",
  connected: true,
  status: "active",
  startedAt: new Date().toISOString(),
  turns: [
    { role: "customer", text: "Where is my orange parcel?", isFinal: true },
    { role: "unknown", text: "Hello", isFinal: true },
    { role: "assistant", text: "unstable", isFinal: false },
  ],
  events: [
    { type: "conversation.item.created", kind: "tool_call", toolName: "tracking", detail: "private arguments" },
    { type: "response.text.delta", detail: "unconfirmed" },
    {
      type: "conversation.item.created",
      kind: "tool_result",
      status: "failed",
      toolName: "tracking",
      detail: "tracking · failed",
    },
  ],
});
test("analysis uses final text, excludes private arguments and only scores confirmed callers", () => {
  const call = fixture(),
    snap = monitor.assistantSnapshot(call);
  assert.equal(snap.partial, true);
  const prompt = livePrompt(snap, "en-US");
  assert.match(prompt.messages[0].content, /standalone phone/);
  assert.doesNotMatch(JSON.stringify(prompt), /12125550100|private arguments|unstable|unconfirmed/);
  const { evidence } = JSON.parse(prompt.messages[1].content);
  assert.equal(evidence.customerTurns.length, 1);
  assert.equal(evidence.turns.length, 2);
  assert.match(JSON.stringify(evidence.events), /failed/);
  call.turns[2].text += " text";
  assert.equal(monitor.assistantSnapshot(call).revision, snap.revision);
  call.turns[2].isFinal = true;
  const next = monitor.assistantSnapshot(call);
  assert.notEqual(next.revision, snap.revision);
  assert.equal(next.customerRevision, snap.customerRevision);
  call.events.push({ id: "7", type: "conversation.item.deleted" });
  assert.notEqual(monitor.assistantSnapshot(call).context, snap.context);
});
test("analysis rechecks ownership and refuses ended, missing or out-of-scope calls", async () => {
  const scoped = await grant(limited);
  const snapshot = (call) =>
    monitor.readAssistantSnapshot(null, scoped, { id }, async (_db, assistant, selected) => {
      assert.equal(assistant, null);
      assert.equal(selected, id);
      return call;
    });
  assert.equal((await snapshot(fixture())).kind, "assistant");
  for (const invalid of [null, { ...fixture(), assistantId: "assistant-other" }, { ...fixture(), status: "ended" }])
    await assert.rejects(snapshot(invalid), { status: 404 });
});
test("directory strips provider data and blocks unauthorized subscriptions before reading calls", async () => {
  const auth = authzGuardStub({ user: { roles: ["limited"] }, roles: [limited] });
  const route = await loadRoute("app/api/contact-center/monitor/assistants/route.js", {
    "@/lib/authz/guard": {
      withPermission: (k, h, o) => {
        assert(o.webSessionOnly);
        return auth.withPermission(k, h, o);
      },
    },
    "@/lib/postgres.mjs": { getPostgresPool: () => ({}) },
    "@/lib/ai/assistant-monitor-config.mjs": {
      listMonitorAssistants: async () => [
        { id: "assistant-test", instructions: "private", auth_ref: "private", name: "Test" },
        { id: "assistant-other" },
      ],
    },
    "@/lib/ai/assistant-monitor-store.mjs": {},
    "@/lib/contact-center/assistant-monitor.mjs": monitor,
    "@/lib/contact-center/assistant-monitor-stream.mjs": { assistantStream: () => assert.fail() },
  });
  const get = (params = "") =>
    route.GET(new Request("http://localhost/api/contact-center/monitor/assistants" + params));
  const res = await get();
  assert.deepEqual(await res.json(), { assistants: [{ id: "assistant-test", name: "Test" }] });
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.equal((await get("?assistantId=assistant-other")).status, 403);
  assert.equal((await get("?assistantId=assistant-test&callId=not-a-uuid")).status, 400);
});
test(
  "a subscription stays on the selected caller, propagates revisions and closes on disable",
  { timeout: 4000 },
  async () => {
    const control = new AbortController();
    const call = { id, revision: 1, status: "active" };
    const other = { ...call, id: randomUUID() };
    let live = true,
      selected = call;
    const stream = assistantStream({
      signal: control.signal,
      assistantId: "assistant-test",
      callId: id,
      interval: 10,
      enrolled: async () => live,
      list: async () => (selected ? [other, selected] : [other]),
      read: async (_pool, aid, key) => {
        assert.equal(aid, "assistant-test");
        assert.equal(key, id);
        return selected;
      },
    });
    const reader = stream.body.getReader();
    const next = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
    try {
      assert.equal((await next()).detail.id, id);
      selected = { ...call, revision: 2 };
      assert.equal((await next()).detail.revision, 2);
      selected = null;
      assert.equal((await next()).detail, null);
      live = false;
      assert.equal((await next()).type, "disabled");
      assert((await reader.read()).done);
    } finally {
      control.abort();
    }
  },
);
