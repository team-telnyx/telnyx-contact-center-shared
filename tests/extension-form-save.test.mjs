import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { prepareAcdTestPool } from "./helpers/acd-test-db.mjs";
import { loadRoute } from "./helpers/route-harness.mjs";
import { ensureStationSchema } from "../lib/telephony/stations-schema.mjs";
import * as extensions from "../lib/telephony/extensions.mjs";
import { readUtilization, saveAdminSettings } from "../lib/acd/utilization.mjs";
import { saveSlaPoliciesInTransaction } from "../lib/acd/sla.mjs";
import { CONFIGURABLE_CHANNELS, defaultChannelPolicy } from "../lib/acd/channel-policy.mjs";
import { ensureAgentState } from "../lib/acd/agent-state.mjs";
import { PgDb } from "../lib/pgdb.js";
import { normalizeMac, SUPPORTED_VENDORS, validatePhoneLineLabel } from "../lib/hardphones/config-generators.mjs";
import { UNRESTRICTED } from "../lib/authz/scope.mjs";

let pool;
before(async () => {
  pool = await prepareAcdTestPool("cc_extension_form_save_test");
  await pool.query(`DROP TABLE IF EXISTS cc_webrtc_takeovers,cc_station_leases,cc_voice_login_choices,cc_extension_assignments,
    cc_extension_pool_types,cc_extension_pools,cc_station_audit,cc_phone_stations,hp_provisioning_events,hp_phones CASCADE;
    DROP TABLE IF EXISTS domains;
    CREATE TABLE domains(domain TEXT,active BOOLEAN DEFAULT true);
    CREATE TABLE IF NOT EXISTS cc_authz_audit (
      id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, target_type TEXT NOT NULL,
      target_id TEXT NOT NULL, before JSONB, after JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ALTER TABLE users ADD COLUMN extension TEXT, ADD COLUMN nick TEXT, ADD COLUMN verified BOOLEAN,
      ADD COLUMN auth_strategy TEXT, ADD COLUMN language TEXT, ADD COLUMN theme TEXT,
      ADD COLUMN invite_token TEXT, ADD COLUMN invite_token_expires TIMESTAMPTZ, ADD COLUMN invite_sent_at TIMESTAMPTZ,
      ADD COLUMN invite_status TEXT, ADD COLUMN agent_groups JSONB, ADD COLUMN preferred_languages TEXT[],
      ADD COLUMN experimental_features BOOLEAN, ADD COLUMN created_at TIMESTAMPTZ DEFAULT now(),
      ADD COLUMN sms_number TEXT, ADD COLUMN headset_controls_enabled BOOLEAN;
    ALTER TABLE cc_queues ADD COLUMN updated_at TIMESTAMPTZ DEFAULT now(), ADD COLUMN created_at TIMESTAMPTZ DEFAULT now(),
      ADD COLUMN IF NOT EXISTS description TEXT, ADD COLUMN IF NOT EXISTS max_wait_time_secs INT,
      ADD COLUMN IF NOT EXISTS max_size INT, ADD COLUMN IF NOT EXISTS timeout_secs INT,
      ADD COLUMN IF NOT EXISTS overflow_queue_id TEXT, ADD COLUMN IF NOT EXISTS overflow_action TEXT,
      ADD COLUMN IF NOT EXISTS priority INT, ADD COLUMN IF NOT EXISTS priority_rules JSONB;
    CREATE TABLE hp_phones(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),phone_name TEXT,mac TEXT,vendor TEXT,model TEXT,label TEXT CHECK(label<>'reject'),
      agent_id TEXT,telnyx_credential_id TEXT,telnyx_connection_id TEXT,telnyx_connection_name TEXT,
      assigned_phone_number_id TEXT,assigned_phone_number TEXT,sip_username TEXT,settings JSONB DEFAULT '{}',
      provisioning_state TEXT,ip_address TEXT,last_ip TEXT,local_bridge_id UUID,last_seen_at TIMESTAMPTZ,last_user_agent TEXT,
      sip_password TEXT,admin_password TEXT,created_by TEXT,sip_registration_status TEXT,sip_registration_status_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now(),updated_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE hp_provisioning_events(id BIGSERIAL PRIMARY KEY,phone_id UUID REFERENCES hp_phones(id),mac TEXT,event_type TEXT,detail JSONB);`);
  await ensureStationSchema(pool);
  for (const [index, type] of ["user", "queue", "phone"].entries()) {
    await extensions.saveExtensionPool(pool, "test", { name: type, digits: 4, start: 7000 + index * 100, end: 7099 + index * 100, types: [type] });
  }
});
after(async () => { await pool?.end(); });

async function fixture(type, canAssign = true, dependencies = {}) {
  const id = randomUUID();
  if (type === "user") await pool.query("INSERT INTO users(id,username,first_name) VALUES($1,$1,'Original')", [id]);
  if (type === "queue") await pool.query("INSERT INTO cc_queues(id,name) VALUES($1,'Original')", [id]);
  if (type === "phone") await pool.query("INSERT INTO hp_phones(id,mac,phone_name,vendor,model,label,provisioning_state) VALUES($1,'0004f2000010','Original','polycom','VVX 300','Original','provisioned')", [id]);
  const display = [];
  const route = await loadRoute(`app/api/admin/${type === "phone" ? "phones-provisioning/phones" : `${type}s`}/[id]/route.js`, {
    "@/lib/authz/guard": { withPermission: (_permissions, handler) => (request, context) => handler(request, context, {
      user: { id: "test", experimental_features: true }, scope: UNRESTRICTED, can: permission => permission !== "extensions:assign" || canAssign,
    }) },
    "@/lib/postgres.mjs": { getPostgresPool: () => pool },
    "@/lib/telephony/extensions.mjs": extensions,
    "@/lib/acd/utilization.mjs": { saveAdminSettings },
    "@/lib/acd/sla.mjs": { saveSlaPoliciesInTransaction },
    "@/lib/pgdb": { PgDb: { updateUserById: (userId, set, tx) => tx.query("UPDATE users SET first_name=$2 WHERE id=$1", [userId, set.firstName]) } },
    "@/lib/runtime-logging.mjs": { adminRuntimeLogger: { error() {} }, runtimePayload: value => value },
    "@/lib/telephony/stations.mjs": { withStationMaintenance: (_pool, _id, work) => work() },
    "@/lib/hardphones/config-generators.mjs": { SUPPORTED_VENDORS, validatePhoneLineLabel },
    "@/lib/hardphones/polycom-provisioning.mjs": { synchronizePolycomLineLabel: async (db, phone) => {
      const saved = await extensions.extensionChoices(db, "phone", phone.id);
      display.push({ label: phone.label || saved.current, extension: saved.current });
      return { ok: true };
    } },
    ...dependencies,
  });
  const put = body => route.PUT({ json: async () => body }, { params: Promise.resolve({ id }) });
  const read = async () => {
    const table = type === "user" ? "users" : type === "queue" ? "cc_queues" : "hp_phones";
    const field = type === "user" ? "first_name" : type === "queue" ? "name" : "label";
    return { name: (await pool.query(`SELECT ${field} AS name FROM ${table} WHERE id=$1`, [id])).rows[0].name,
      extension: (await extensions.extensionChoices(pool, type, id)).current };
  };
  const settings = name => ({ [type === "user" ? "firstName" : type === "queue" ? "name" : "label"]: name });
  return { id, put, read, settings, display };
}

test("queue settings and SLA use one revision-checked transaction", async () => {
  const f = await fixture("queue");
  const sla = { revision: 0, policies: { task: { mode: "disabled" } } };
  const snapshot = async () => (await pool.query(
    "SELECT name,sla_revision::int,sla_policies FROM cc_queues WHERE id=$1", [f.id],
  )).rows[0];
  const initial = await snapshot();
  assert.equal((await f.put({ name: "Revised", sla })).status, 200);
  const saved = await snapshot();
  assert.deepEqual(saved, { name: "Revised", sla_revision: 1, sla_policies: { ...initial.sla_policies, ...sla.policies } });
  assert.equal((await f.put({ name: "Stale", sla })).status, 409);
  assert.equal((await f.put({ name: "Invalid", sla: { revision: 1, policies: { task: { mode: "invalid" } } } })).status, 400);
  assert.equal((await f.put({ name: "Invalid capacity", sla: { ...sla, revision: 1 }, utilization: {} })).status, 400);
  assert.deepEqual(await snapshot(), saved);
  assert.equal((await f.put({ name: "Renamed" })).status, 200);
  assert.deepEqual(await snapshot(), { ...saved, name: "Renamed" });
  assert.equal((await pool.query("SELECT * FROM cc_sla_policy_audit WHERE queue_id=$1", [f.id])).rowCount, 1);
});

for (const [index, type] of ["user", "queue", "phone"].entries()) {
  test(`${type}: one form request saves settings and extension, rejects conflicts, and clears the number`, async () => {
    const f = await fixture(type), number = String(7000 + index * 100);
    let result = await f.put({ ...f.settings("Updated"), extensionAssignment: { number, expectedNumber: null, type: "wrong", targetId: "wrong" } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(await f.read(), { name: "Updated", extension: number });
    result = await f.put({ ...f.settings("Must not save"), extensionAssignment: { number: String(Number(number) + 1), expectedNumber: null } });
    assert.equal(result.status, 409);
    assert.deepEqual(await f.read(), { name: "Updated", extension: number });
    const second = await fixture(type);
    result = await second.put({ ...second.settings("Must not save"), extensionAssignment: { number, expectedNumber: null } });
    assert.equal(result.status, 409);
    assert.deepEqual(await second.read(), { name: "Original", extension: null });
    result = await f.put({ ...f.settings("Cleared"), extensionAssignment: { number: null, expectedNumber: number } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(await f.read(), { name: "Cleared", extension: null });
    if (type === "phone") assert.deepEqual(f.display, [{ label: "Updated", extension: number }, { label: "Cleared", extension: null }]);
  });
  test(`${type}: failures after assignment roll back both changes`, async () => {
    const f = await fixture(type), number = String(7001 + index * 100);
    const result = await f.put({ ...f.settings(type === "phone" ? "reject" : "Must roll back"),
      extensionAssignment: { number, expectedNumber: null }, ...(type !== "phone" ? { utilization: null } : {}) });
    assert.ok(result.status >= 400, JSON.stringify(result.body));
    assert.deepEqual(await f.read(), { name: "Original", extension: null });
    assert.equal((await pool.query("SELECT 1 FROM cc_extension_assignments WHERE number=$1", [number])).rowCount, 0);
    assert.deepEqual(f.display, []);
  });
  test(`${type}: assignment requires its own permission and a valid payload`, async () => {
    const f = await fixture(type, false);
    assert.equal((await f.put({ ...f.settings("Forbidden"), extensionAssignment: { number: null } })).status, 403);
    assert.deepEqual(await f.read(), { name: "Original", extension: null });
    assert.equal((await f.put(f.settings("Allowed"))).status, 200);
    const allowed = await fixture(type);
    for (const extensionAssignment of [null, "bad", {}, 1]) {
      assert.equal((await allowed.put({ ...allowed.settings("Invalid"), extensionAssignment })).status, 400);
    }
    assert.deepEqual(await allowed.read(), { name: "Original", extension: null });
  });
}

test("phone: default display uses the newly committed extension and custom labels remain editable", async () => {
  const f = await fixture("phone");
  const saved = await f.put({ label: "", extensionAssignment: { number: "7202", expectedNumber: null } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.phone.extension, "7202");
  assert.deepEqual(f.display.at(-1), { label: "7202", extension: "7202" });
  assert.equal((await f.put({ label: "Reception" })).status, 200);
  assert.deepEqual(f.display.at(-1), { label: "Reception", extension: "7202" });
});

if (process.env.EXTENSION_FORM_TELNYX_LIVE === "true") test("phone: combined save exercises live Telnyx PATCH and independent GET on a disposable connection", async () => {
  const credentials = await import("../lib/hardphones/credentials.mjs");
  const { ownedVoiceNumber } = await import("../lib/telephony/dialing.mjs");
  const connection = await credentials.createPhoneSipConnection({ mac: `02${randomBytes(5).toString("hex")}`, vendor: "yealink", model: "extension-form-test" });
  let deleted = false;
  try {
    const f = await fixture("phone", true, {
      "@/lib/hardphones/credentials.mjs": credentials,
      "@/lib/telephony/dialing.mjs": { ownedVoiceNumber },
    });
    await pool.query("UPDATE hp_phones SET telnyx_connection_id=$2 WHERE id=$1", [f.id, connection.id]);
    const before = await credentials.getPhoneSipConnection(connection.id);
    const result = await f.put({ label: "Live validation", assigned_phone_number_id: "", extensionAssignment: { number: "7203", expectedNumber: null } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(await f.read(), { name: "Live validation", extension: "7203" });
    const after = await credentials.getPhoneSipConnection(connection.id);
    assert.ok(!after.outbound.ani_override);
    assert.equal(after.user_name, before.user_name);
    assert.equal(after.outbound.outbound_voice_profile_id, before.outbound.outbound_voice_profile_id);
    const invalid = await f.put({ label: "Must not save", assigned_phone_number_id: "00000000-0000-0000-0000-000000000000", extensionAssignment: { number: "7204", expectedNumber: "7203" } });
    assert.ok(invalid.status >= 400);
    assert.deepEqual(await f.read(), { name: "Live validation", extension: "7203" });
    assert.equal(await credentials.deletePhoneSipConnection(connection.id), true);
    deleted = true;
    const missingConnection = await f.put({ label: "Must not save", assigned_phone_number_id: "", extensionAssignment: { number: "7204", expectedNumber: "7203" } });
    assert.ok(missingConnection.status >= 400);
    assert.deepEqual(await f.read(), { name: "Live validation", extension: "7203" });
  } finally {
    if (!deleted) assert.equal(await credentials.deletePhoneSipConnection(connection.id), true, "Delete the disposable Telnyx connection");
  }
});

async function subjectCreationFixture(type, canAssign = true) {
  const route = await loadRoute(`app/api/admin/${type}s/route.js`, {
    crypto: { randomUUID, randomBytes },
    "@/lib/authz/guard": { withPermission: (_permissions, handler) => (request, context) => handler(request, context, {
      user: { id: "test" }, scope: UNRESTRICTED, can: permission => permission !== "extensions:assign" || canAssign,
    }) },
    "@/lib/postgres.mjs": { getPostgresPool: () => pool },
    "@/lib/pgdb": { PgDb },
    "@/lib/telephony/extensions.mjs": extensions,
    "@/lib/acd/utilization.mjs": { saveAdminSettings },
    "@/lib/acd/agent-state.mjs": { ensureAgentState },
    "@/lib/authz/effective.mjs": { effectiveAccess: async () => ({}) },
    "@/lib/authz/roles-store.mjs": { validateRoleAssignment: async (_db, { nextRoles }) => nextRoles },
    "@/lib/runtime-logging.mjs": { adminRuntimeLogger: { error() {} }, runtimePayload: value => value },
  });
  const input = (number, overrides = {}) => ({
    ...(type === "user" ? { username: `${randomUUID()}@example.com`, firstName: "New", lastName: "User", sendInvite: false, active: true }
      : { name: `New queue ${randomUUID()}`, description: "Created together with its extension" }),
    ...(number ? { extensionAssignment: { number, expectedNumber: null } } : {}), ...overrides,
  });
  const find = async body => (await pool.query(type === "user" ? "SELECT * FROM users WHERE username=$1" : "SELECT * FROM cc_queues WHERE name=$1", [body.username || body.name])).rows[0];
  return { post: body => route.POST({ json: async () => body }, {}), input, find, status: type === "user" ? 201 : 200 };
}

for (const [index, type] of ["user", "queue"].entries()) {
  const base = 7080 + index * 100;
  test(`new ${type}: choices are available before creation and one request persists settings and extension`, async () => {
    const choices = await extensions.extensionChoices(pool, type, null, String(base));
    assert.equal(choices.current, null);
    assert.ok(choices.numbers.includes(String(base)));
    const f = await subjectCreationFixture(type), input = f.input(String(base));
    input.utilization = { policies: CONFIGURABLE_CHANNELS.map(defaultChannelPolicy), budget: 1, expectedRevision: null };
    // Client-provided targets cannot divert the assignment to an existing object.
    Object.assign(input.extensionAssignment, { type: "phone", targetId: "wrong", expectedNumber: "9999" });
    const result = await f.post(input);
    assert.equal(result.status, f.status, JSON.stringify(result.body));
    const saved = await f.find(input);
    assert.equal(saved.id, type === "user" ? result.body.user.id : result.body.id);
    assert.equal((await extensions.extensionChoices(pool, type, saved.id)).current, String(base));
    assert.deepEqual((await readUtilization(pool, type === "user" ? "agent" : "queue", saved.id)).policies, input.utilization.policies);
    assert.ok(!(await extensions.extensionChoices(pool, type)).numbers.includes(String(base)));
    if (type === "user") {
      assert.equal(saved.extension, String(base));
      assert.equal(saved.first_name, input.firstName);
      assert.equal(saved.invite_status, "none");
      assert.equal(saved.invite_token, null);
      const { rows } = await pool.query("SELECT actor_id, after FROM cc_authz_audit WHERE action='user.roles.update' AND target_id=$1", [saved.id]);
      assert.deepEqual(rows, [{ actor_id: "test", after: { roles: saved.roles } }]);
    } else assert.equal(saved.description, input.description);
    const unassigned = f.input();
    assert.equal((await f.post(unassigned)).status, f.status);
    assert.equal((await extensions.extensionChoices(pool, type, (await f.find(unassigned)).id)).current, null);
  });
  test(`new ${type}: conflicts and later failures roll back the object and extension together`, async () => {
    const f = await subjectCreationFixture(type);
    for (const [number, overrides, expectedStatus] of [[String(base), {}, 409], ["6999", {}, 400], [String(base + 1), { utilization: null }, 400]]) {
      const input = f.input(number, overrides);
      const result = await f.post(input);
      assert.equal(result.status, expectedStatus, JSON.stringify(result.body));
      assert.equal(await f.find(input), undefined);
    }
    assert.equal((await pool.query("SELECT 1 FROM cc_extension_assignments WHERE number=$1", [String(base + 1)])).rowCount, 0);
    assert.equal((await pool.query("SELECT 1 FROM cc_station_audit WHERE action='extension_assigned' AND detail->>'number'=$1", [String(base + 1)])).rowCount, 0);
    const retry = f.input(String(base + 1));
    assert.equal((await f.post(retry)).status, f.status);
    assert.equal((await extensions.extensionChoices(pool, type, (await f.find(retry)).id)).current, String(base + 1));
  });
  test(`new ${type}: assignment permission and payload validation happen before creation`, async () => {
    const denied = await subjectCreationFixture(type, false), input = denied.input(String(base + 2));
    assert.equal((await denied.post(input)).status, 403);
    assert.equal(await denied.find(input), undefined);
    assert.equal((await denied.post(denied.input())).status, denied.status);
    const f = await subjectCreationFixture(type);
    for (const extensionAssignment of [null, "bad", {}]) {
      const invalid = f.input(null, { extensionAssignment });
      assert.equal((await f.post(invalid)).status, 400);
      assert.equal(await f.find(invalid), undefined);
    }
  });
  test(`new ${type}: concurrent creations cannot claim the same number`, async () => {
    const f = await subjectCreationFixture(type), inputs = [f.input(String(base + 3)), f.input(String(base + 3))];
    const results = await Promise.all(inputs.map(f.post));
    assert.deepEqual(results.map(result => result.status).sort(), [f.status, 409]);
    assert.equal((await Promise.all(inputs.map(f.find))).filter(Boolean).length, 1);
    assert.equal((await pool.query("SELECT 1 FROM cc_extension_assignments WHERE number=$1", [String(base + 3)])).rowCount, 1);
  });
}

async function creationFixture({ canAssign = true, live = false } = {}) {
  const credentials = live ? await import("../lib/hardphones/credentials.mjs") : null;
  const created = [], deleted = [];
  const route = await loadRoute("app/api/admin/phones-provisioning/phones/route.js", {
    env: { TELNYX_PHONE_ADMIN_PASSWORD: "test-only-password", TELNYX_OUTBOUND_VOICE_PROFILE: "test-only-profile" },
    "@/lib/authz/guard": { withPermission: (_permissions, handler) => (request, context) => handler(request, context, {
      user: { id: "test", experimental_features: true }, can: permission => permission !== "extensions:assign" || canAssign,
    }) },
    "@/lib/postgres.mjs": { getPostgresPool: () => pool },
    "@/lib/telephony/extensions.mjs": extensions,
    "@/lib/hardphones/config-generators.mjs": { normalizeMac, SUPPORTED_VENDORS, validatePhoneLineLabel },
    "@/lib/runtime-logging.mjs": { adminRuntimeLogger: { error() {} }, runtimePayload: value => value },
    "@/lib/hardphones/credentials.mjs": {
      createPhoneSipConnection: async input => {
        const value = credentials ? await credentials.createPhoneSipConnection(input) : { id: randomUUID(), sip_username: `phone${input.mac}` };
        created.push(value.id);
        return value;
      },
      deletePhoneSipConnection: async id => {
        const ok = credentials ? await credentials.deletePhoneSipConnection(id) : true;
        if (ok) deleted.push(id);
        return ok;
      },
    },
  });
  return { created, deleted, credentials, post: body => route.POST({ json: async () => body }, {}) };
}
const newPhone = (number, overrides = {}) => ({ mac: `02${randomBytes(5).toString("hex")}`, vendor: "yealink", model: "T46U", label: "",
  ...(number ? { extensionAssignment: { number, expectedNumber: null } } : {}), ...overrides });

test("new phone: choices can be loaded and searched before the object exists, without allocating a number", async () => {
  const before = (await pool.query("SELECT count(*)::int AS count FROM cc_extension_assignments")).rows[0].count;
  const route = await loadRoute("app/api/admin/extensions/route.js", {
    "@/lib/authz/guard": { withPermission: (_permissions, handler) => handler },
    "@/lib/postgres.mjs": { getPostgresPool: () => pool },
    "@/lib/telephony/extensions.mjs": extensions,
  });
  const result = await route.GET(new Request("http://localhost/api/admin/extensions?choices=1&type=phone&search=729"));
  assert.equal(result.status, 200);
  assert.equal(result.body.object, null);
  assert.equal(result.body.current, null);
  assert.ok(result.body.numbers.length > 0);
  assert.ok(result.body.numbers.every(number => number.startsWith("729")));
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM cc_extension_assignments")).rows[0].count, before);
  await assert.rejects(extensions.extensionChoices(pool, "invalid"), { status: 400 });
});

test("new phone: creation returns the assigned extension and persists a custom or default label", async () => {
  const f = await creationFixture();
  for (const [number, label] of [["7290", ""], ["7291", "Reception"]]) {
    const result = await f.post(newPhone(number, { label }));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.phone.extension, number);
    assert.equal(result.body.phone.label, label || null);
    assert.equal((await extensions.extensionChoices(pool, "phone", result.body.phone.id)).current, number);
    assert.equal((await pool.query("SELECT count(*)::int n FROM hp_provisioning_events WHERE phone_id=$1", [result.body.phone.id])).rows[0].n, 1);
  }
  const noExtension = await f.post(newPhone());
  assert.equal(noExtension.status, 201);
  assert.equal(noExtension.body.phone.extension, null);
});

test("new phone: conflict rolls back creation and cleans up the temporary SIP connection", async () => {
  const f = await creationFixture(), input = newPhone("7290");
  const result = await f.post(input);
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.equal((await pool.query("SELECT 1 FROM hp_phones WHERE mac=$1", [input.mac])).rowCount, 0);
  assert.equal((await pool.query("SELECT 1 FROM hp_provisioning_events WHERE mac=$1", [input.mac])).rowCount, 0);
  assert.deepEqual(f.deleted, f.created);
  const invalid = await f.post(newPhone("6999"));
  assert.equal(invalid.status, 400);
  assert.deepEqual(f.deleted, f.created);
});

test("new phone: assignment permission and malformed payloads fail before creating any SIP connection", async () => {
  const denied = await creationFixture({ canAssign: false });
  assert.equal((await denied.post(newPhone("7292"))).status, 403);
  assert.equal(denied.created.length, 0);
  const f = await creationFixture();
  for (const extensionAssignment of [null, "bad", {}]) assert.equal((await f.post(newPhone(null, { extensionAssignment }))).status, 400);
  assert.equal(f.created.length, 0);
});

test("new phone: simultaneous creations cannot claim the same extension", async () => {
  const f = await creationFixture();
  const results = await Promise.all([f.post(newPhone("7294")), f.post(newPhone("7294"))]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  assert.equal((await pool.query("SELECT 1 FROM cc_extension_assignments WHERE number='7294'")).rowCount, 1);
  assert.equal(f.created.length, 2);
  assert.equal(f.deleted.length, 1);
});

if (process.env.EXTENSION_FORM_TELNYX_LIVE === "true") test("new phone: live creation and conflicting extension use the real Telnyx create and cleanup path", async () => {
  const f = await creationFixture({ live: true });
  try {
    const result = await f.post(newPhone("7295", { label: "Live new phone" }));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal((await extensions.extensionChoices(pool, "phone", result.body.phone.id)).current, "7295");
    const connection = await f.credentials.getPhoneSipConnection(result.body.phone.telnyx_connection_id);
    assert.equal(connection.user_name, result.body.phone.sip_username);
    const conflict = await f.post(newPhone("7295"));
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.equal(f.deleted.length, 1);
    await assert.rejects(f.credentials.getPhoneSipConnection(f.deleted[0]));
  } finally {
    for (const id of f.created.filter(id => !f.deleted.includes(id))) assert.equal(await f.credentials.deletePhoneSipConnection(id), true, "Delete disposable live connection");
  }
});
