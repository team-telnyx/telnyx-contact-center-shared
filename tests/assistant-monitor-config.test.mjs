import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prepareAcdTestPool } from "./helpers/acd-test-db.mjs";
import { loadRoute } from "./helpers/route-harness.mjs";
import { authzGuardStub } from "./helpers/authz-harness.mjs";
import * as admin from "../lib/ai/assistant-monitor-admin.mjs";
import { settingLocation } from "../lib/ai/assistant-settings-index.mjs";
import {
  assertAssistantEventWriteAccess,
  assistantEventDestinationConflict,
} from "../lib/ai/assistant-event-config.mjs";
import {
  ensureMonitorConfig,
  listMonitorAssistants,
  monitorEnrolled,
  readMonitorSettings,
  updateMonitorSettings,
  verifyMonitorAssistant,
} from "../lib/ai/assistant-monitor-config.mjs";

const id = "assistant-00000000-0000-0000-0000-000000000001";
const actor = "admin-id";
const config = {
  url: "wss://cc.example.test/assistant-events",
  token: "local-private-token",
  identifier: "local-secret-id",
};
const local = { enabled: true, url: config.url, auth_ref: config.identifier };
const remote = { enabled: true, url: "wss://dev.example.test/path-token?access=private", auth_ref: "remote-key" };

test("the editor routes WebSocket searches to their own Integrations tab", () => {
  assert.deepEqual(settingLocation("websocket_settings.url"), ["integrations", "websocket"]);
  assert.deepEqual(settingLocation("observability_settings.host"), ["integrations", "observability"]);
});

test("the monitoring API requires the read and update grant for this object", async () => {
  const roles = [
    { key: "read", permissions: ["ai_assistants:read"] },
    {
      key: "write",
      permissions: ["ai_assistants:update"],
      scopes: { objects: { ai_assistants: { mode: "list", ids: [id] } } },
    },
    {
      key: "narrow",
      permissions: ["ai_assistants:update"],
      scopes: { channels: { mode: "list", ids: ["voice"] } },
    },
  ];
  const writes = [],
    reads = [];
  const route = (user) =>
    loadRoute("app/api/admin/ai/assistants/[id]/monitoring/route.js", {
      "@/lib/authz/guard": authzGuardStub({ user, roles }),
      "@/lib/postgres.mjs": { getPostgresPool: () => null, getAssistantConfigurationPool: () => null },
      "@/lib/ai/assistant-monitor-admin.mjs": admin,
      "@/lib/ai/assistant-monitor-config.mjs": {
        readMonitorSettings: async (_, key) => {
          reads.push(key);
          return { id: key };
        },
        updateMonitorSettings: async (_, key, userId) => {
          writes.push([key, userId]);
          return { id: key };
        },
      },
    });
  const get = { method: "GET" },
    put = { method: "PUT", json: async () => ({ enabled: true }) };
  const context = { params: Promise.resolve({ id }) };
  assert.equal((await (await route(null)).GET(get, context)).status, 401);
  const readOnly = await route({ id: actor, roles: ["read"] });
  const response = await readOnly.GET(get, context);
  assert.equal((await response.json()).monitoring.canUpdate, false);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.equal((await readOnly.PUT(put, context)).status, 403);
  assert.equal((await (await route({ id: actor, roles: ["write"] })).PUT(put, context)).status, 403);
  const scoped = await route({ id: actor, roles: ["read", "write", "narrow"] });
  assert.equal((await scoped.PUT(put, { params: { id: "assistant-other" } })).status, 403);
  assert.equal((await scoped.PUT(put, context)).status, 200);
  assert.deepEqual(reads, [id]);
  assert.deepEqual(writes, [[id, actor]]);
});

test("flow confirmation also covers a different secret on the same URL", () => {
  const conflict = assistantEventDestinationConflict(
    { id, websocket_settings: { ...local, auth_ref: "other-reference" } },
    config,
  );
  assert.equal(conflict.currentUrl, config.url);
  assert.doesNotMatch(JSON.stringify(conflict), /other-reference|local-private-token/);
  assert.throws(
    () =>
      assertAssistantEventWriteAccess(
        [
          {
            websocket_settings: remote,
            delegation_settings: { mode: "client", enabled: true },
          },
        ],
        config,
        true,
      ),
    { status: 409 },
  );
});

const pool = await prepareAcdTestPool("acd_assistant_monitor_settings_test");
after(async () => pool?.end());
beforeEach(async () => {
  if (!pool) return;
  await ensureMonitorConfig(pool);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS voice_flows (id text PRIMARY KEY, nodes jsonb NOT NULL);
    TRUNCATE cc_assistant_monitor_config, cc_assistant_monitor_audit, voice_flows;
  `);
});
const run = (name, fn) => test(name, { skip: !pool }, fn);

function fixture(ws) {
  const assistant = {
    id,
    name: "Assistant",
    instructions: "private prompt",
    websocket_settings: ws,
    privacy_settings: { data_retention: false, pii_redaction: "redact" },
  };
  const writes = [],
    secrets = [],
    calls = [];
  const options = {
    config,
    request: async (path, { method = "GET", body } = {}) => {
      calls.push(path);
      if (path.startsWith("/integration_secrets")) {
        if (method === "POST") secrets.push(body);
        return { data: structuredClone(secrets) };
      }
      assert.equal(path, "/ai/assistants/" + id);
      if (method === "POST") {
        writes.push(body);
        Object.assign(assistant, structuredClone(body));
      }
      return { data: structuredClone(assistant) };
    },
  };
  const read = () => readMonitorSettings(pool, id, actor, options);
  const save = (row, input = {}, who = actor) =>
    updateMonitorSettings(pool, id, who, { enabled: true, revision: row.revision, ...input }, options);
  return { assistant, writes, secrets, calls, options, read, save };
}

run(
  "enable patches only the socket, verifies it independently, stores explicit enrollment and audits without credentials",
  async () => {
    const f = fixture();
    const before = await f.read();
    assert.equal(before.state, "off");
    const after = await f.save(before, { url: "wss://untrusted", auth_ref: "unknown" });
    assert.equal(after.enrolled, true);
    assert.equal(after.state, "local");
    assert.deepEqual(f.writes, [{ websocket_settings: local }]);
    assert.deepEqual(f.secrets, [{ identifier: config.identifier, type: "bearer", token: config.token }]);
    assert.equal(f.calls.at(-1), "/ai/assistants/" + id);
    assert.equal(await monitorEnrolled(pool, id, { config: { ...config, identifier: "other" } }), false);
    const verified = await verifyMonitorAssistant(pool, id, f.options);
    assert.equal(verified.redactPii, true);
    assert.equal(verified.historyEnabled, false);
    f.assistant.websocket_settings = remote;
    assert.equal(await verifyMonitorAssistant(pool, id, f.options), null);
    const audit = (await pool.query("SELECT * FROM cc_assistant_monitor_audit")).rows;
    assert.equal(audit[0].actor_id, actor);
    assert.equal(audit[0].action, "enable");
    assert.doesNotMatch(
      JSON.stringify([before, after, verified, audit]),
      /private prompt|local-secret-id|local-private-token/,
    );
  },
);

run(
  "inventory requests one page at a time, exposes safe destinations and keeps flow-only sockets unenrolled",
  async () => {
    const f = fixture(local);
    assert.equal(await verifyMonitorAssistant(pool, id, f.options), null);
    assert.equal(f.calls.length, 0);
    const pages = [];
    const inventory = await listMonitorAssistants(pool, {
      config,
      request: async (path) => {
        pages.push(path);
        const first = pages.length === 1;
        return {
          meta: { total_pages: 2 },
          data: [first ? f.assistant : { id: "assistant-two", name: "B", websocket_settings: remote }],
        };
      },
    });
    assert.equal(pages.length, 2);
    assert.deepEqual(
      inventory.map((x) => [x.state, x.enrolled]),
      [
        ["local", false],
        ["remote", false],
      ],
    );
    assert.doesNotMatch(JSON.stringify(inventory), /path-token|private|local-secret-id|remote-key/);
    const active = await f.save(await f.read());
    assert.equal(active.enrolled, true);
    const stopped = await f.save(active, { enabled: false, confirmed: true });
    assert.equal(stopped.enrolled, false);
    assert.equal(stopped.state, "local");
    assert.equal(f.writes.length, 0);
  },
);

run(
  "remote and same-URL conflicts require fresh consent from the same actor, including after secret provisioning",
  async () => {
    for (const socket of [remote, { ...local, auth_ref: "another-secret" }]) {
      const f = fixture(socket);
      const row = await f.read();
      assert.equal(row.state, socket.url === local.url ? "mismatch" : "remote");
      await assert.rejects(f.save(row), { status: 409 });
      await assert.rejects(f.save(row, { confirmed: true }, "different-admin"), { status: 409 });
      await assert.rejects(f.save({ ...row, revision: "1234.expired" }, { confirmed: true }), { status: 409 });
      const request = f.options.request;
      f.options.request = async (path, opts) => {
        if (path.startsWith("/integration_secrets"))
          f.assistant.websocket_settings = { ...socket, auth_ref: "changed-again" };
        return request(path, opts);
      };
      await assert.rejects(f.save(row, { confirmed: true }), { status: 409 });
      assert.equal(f.writes.length, 0);
      const verified = await f.save(await f.read(), { confirmed: true });
      assert.equal(verified.state, "local");
      await assert.rejects(f.save(row, { confirmed: true }), { status: 409 });
    }
  },
);

run("client delegation and a locked flow prevent replacement; a shared flow prevents disconnection", async () => {
  const f = fixture(remote);
  f.assistant.delegation_settings = { enabled: true, mode: "client" };
  await assert.rejects(f.save(await f.read(), { confirmed: true }), /delegation/);
  f.assistant.delegation_settings.enabled = false;
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,814028))", [id]);
    await assert.rejects(f.save(await f.read(), { confirmed: true }), { status: 409 });
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
  assert.equal(f.writes.length, 0);
  const enabled = await f.save(await f.read(), { confirmed: true });
  await pool.query("INSERT INTO voice_flows VALUES ('flow',$1)", [
    JSON.stringify([
      {
        data: { nodeType: "agent_assist", config: { enable_assistant_invite: true, invite_assistant_ids: [id] } },
      },
    ]),
  ]);
  const disconnect = { enabled: false, confirmed: true, disconnect: true };
  await assert.rejects(f.save(enabled, disconnect), { status: 409 });
  const shared = await f.read();
  assert.equal(shared.flowCount, 1);
  await assert.rejects(f.save(shared, disconnect), /shared/);
  assert.equal(f.writes.length, 1);
  await pool.query("DELETE FROM voice_flows");
  const result = await f.save(await f.read(), disconnect);
  assert.equal(result.state, "off");
  assert.equal(result.enrolled, false);
  assert.deepEqual(f.writes.at(-1), { websocket_settings: { ...local, enabled: false } });
});

run(
  "a failed readback rolls back provider and database changes without overwriting a concurrent edit",
  async () => {
    for (const changed of [false, true]) {
      const f = fixture(remote);
      const request = f.options.request;
      let interrupted = false;
      f.options.request = async (path, opts) => {
        if (f.writes.length === 1 && !interrupted) {
          interrupted = true;
          if (changed) f.assistant.websocket_settings = { ...remote, auth_ref: "newer" };
          throw new Error("verification unavailable");
        }
        return request(path, opts);
      };
      await assert.rejects(
        f.save(await f.read(), { confirmed: true }),
        changed ? /could not be restored/ : /verification unavailable/,
      );
      assert.equal(f.assistant.websocket_settings.auth_ref, changed ? "newer" : remote.auth_ref);
      assert.equal(await monitorEnrolled(pool, id, { config }), false);
      assert.equal((await pool.query("SELECT * FROM cc_assistant_monitor_audit")).rowCount, 0);
    }
  },
);
