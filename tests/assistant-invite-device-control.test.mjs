import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { prepareAcdTestPool, seedAgent } from "./helpers/acd-test-db.mjs";
import * as endpoints from "../lib/acd/voice-endpoints.mjs";
import * as invitations from "../lib/acd/assistant-invites.mjs";
import { heartbeatAgentSession } from "../lib/acd/sessions.mjs";

const pool = await prepareAcdTestPool("cc_assistant_device_control_test");
const commands = [];
const provider = { send: async command => {
  commands.push(command);
  return { outcome: "accepted", response: { data: { call_control_id: `ai-${command.commandId}` } } };
} };
globalThis.__inviteDeviceTest = { pool, endpoints, invitations, user: null, provider };
after(async () => { delete globalThis.__inviteDeviceTest; await pool.end(); });

// Exercise the real route, permission guard, PostgreSQL ownership checks and
// invitation lifecycle. Only authentication/RBAC and provider I/O are fixtures.
const root = fileURLToPath(new URL("../", import.meta.url));
const stubs = {
  "next/server": "export const NextResponse={json:(data,options)=>Response.json(data,options)};",
  "@/lib/auth-server": "export async function getAuthenticatedUser(){return globalThis.__inviteDeviceTest.user;}",
  "@/lib/authz/effective.mjs": "export const effectiveAccess=async()=>({wildcard:true});export const can=()=>true;export const canAny=()=>true;export const onAuthzChanged=()=>()=>{};",
  "@/lib/authz/scope.mjs": "export const UNRESTRICTED={};export const resolveScopeForKeys=async()=>({});",
  "@/lib/security-logging.mjs": "export const authLogger={warn(){}};",
  "@/lib/authz/stream.mjs": "export const guardEventStream=()=>{throw Error('Unexpected stream')};",
  "@/lib/auth-refresh-sessions.mjs": "export const hasAuthSession=()=>true;",
  "@/lib/pgdb": "export const PgDb={};",
  "@/lib/postgres.mjs": "export const getPostgresPool=()=>globalThis.__inviteDeviceTest.pool;",
  "@/lib/webhook-base-url.mjs": "export const resolveWebhookBaseUrl=()=> 'https://controlled.example.test';",
  "@/lib/acd/voice-endpoints.mjs": "export const {withVoiceControl,voiceControlPresentation}=globalThis.__inviteDeviceTest.endpoints;",
  "@/lib/acd/assistant-invites.mjs": `const f=globalThis.__inviteDeviceTest;
    export const {readAssistantInvite,removeVoiceAssistant}=f.invitations;
    export const inviteVoiceAssistant=(pool,args)=>f.invitations.inviteVoiceAssistant(pool,args,{provider:f.provider,connectionId:'controlled',from:'+12025550100',prepareTranscription:async()=>null});
    export const reconcileAssistantInvites=(pool)=>f.invitations.reconcileAssistantInvites(pool,{provider:f.provider,request:async()=>({is_alive:true})});`,
};
const bundled = await build({ entryPoints: [root + "app/api/contact-center/interactions/[id]/assistant/route.js"], bundle: true, write: false, platform: "node", format: "esm", alias: { "@": root }, plugins: [{ name: "boundaries", setup(builder) {
  builder.onResolve({ filter: /.*/ }, args => Object.hasOwn(stubs, args.path) ? { path: args.path, namespace: "fixture" } : undefined);
  builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: stubs[args.path] }));
} }] });
const route = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);

async function setup(kind = "ios") {
  const id = randomUUID(); await seedAgent(pool, id);
  const web = { id, authSessionId: randomUUID() }, mobile = { id, authSessionId: randomUUID() };
  const register = async (user, kind, label) => {
    const value = await endpoints.registerVoiceEndpoint(pool, user, { kind, label, deviceId: randomUUID() }, async id => ({ id: `cred-${id}`, username: `sip-${id}` }));
    const endpoint = await endpoints.authenticateVoiceEndpoint(pool, user, value.registration.token);
    await heartbeatAgentSession(pool, { agentId: id, sessionId: endpoint.id, voiceEndpoint: endpoint, voiceReady: true });
    return value.registration;
  };
  const a = await register(web, "web", "Computer"), b = await register(mobile, kind, kind === "ios" ? "My iPad" : "Pixel test");
  const interactionId = randomUUID(), assistantId = `assistant-${randomUUID()}`;
  await pool.query(`INSERT INTO acd_work_items(id,channel,direction,state,attributes) VALUES($1,'voice','inbound','active',$2)`, [interactionId, { agent_assist_config: { enable_assistant_invite: true, invite_assistant_ids: [assistantId], invite_assistants: [{ id: assistantId, name: "Controlled AI" }] } }]);
  await pool.query(`INSERT INTO acd_segments(id,work_item_id,seq,kind,agent_id,started_at) VALUES($1,$2,1,'agent',$3,now())`, [randomUUID(), interactionId, id]);
  await pool.query(`INSERT INTO acd_legs(id,work_item_id,role,agent_id,provider_call_id,state,bridged_at) VALUES($1,$2,'agent_device',$3,$4,'bridged',now())`, [randomUUID(), interactionId, id, randomUUID()]);
  // Model the already selected device of a live interaction without attempting
  // an idle-device switch while the test call is active.
  const select = (registration, generation) => pool.query("UPDATE cc_agent_voice_preferences SET endpoint_id=$2,generation=$3 WHERE agent_id=$1", [id, registration?.id || null, generation]);
  return { id, web, mobile, a, b, interactionId, assistantId, select };
}
async function call(f, user, registration, generation = "1", body) {
  globalThis.__inviteDeviceTest.user = user;
  const headers = new Headers({ "Content-Type": "application/json" });
  if (registration) headers.set("X-CC-Endpoint-Token", registration.token);
  if (generation != null) headers.set("X-CC-Voice-Generation", generation);
  const request = new Request(`http://localhost/api/contact-center/interactions/${f.interactionId}/assistant`, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
  return route[body ? "POST" : "GET"](request, { params: Promise.resolve({ id: f.interactionId }) });
}

for (const kind of ["ios", "android"]) test(`${kind}: monitor reads the owner; only the owner can invite and remove AI`, async () => {
  const f = await setup(kind); await f.select(f.b, "1");
  const response = await call(f, f.web, f.a), state = await response.json();
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(state.deviceControl.canControl, false); assert.equal(state.deviceControl.reason, "other_device");
  assert.equal(state.deviceControl.label, kind === "ios" ? "My iPad" : "Pixel test");
  assert.deepEqual(state.assistants, [{ id: f.assistantId, name: "Controlled AI", unavailable: false }]);
  assert.equal(JSON.stringify(state).includes(f.b.token), false);
  const body = { action: "invite", assistantId: f.assistantId, requestId: randomUUID() }, before = commands.length;
  const denied = await call(f, f.web, f.a, "1", body);
  assert.equal(denied.status, 409); assert.equal((await denied.json()).details.code, "VOICE_CONTROL_UNAVAILABLE");
  assert.equal(commands.length, before);
  assert.equal((await (await call(f, f.mobile, f.b)).json()).deviceControl.canControl, true);
  const joined = await call(f, f.mobile, f.b, "1", body);
  assert.equal(joined.status, 202); const invite = (await joined.json()).invite;
  assert.equal(invite.state, "joining");
  assert.equal((await call(f, f.mobile, f.b, "1", body)).status, 202);
  assert.equal(commands.length, before + 1, "same request UUID never dials twice");
  const removed = { action: "remove", inviteId: invite.id };
  assert.equal((await call(f, f.web, f.a, "1", removed)).status, 409);
  assert.equal((await (await call(f, f.web, f.a)).json()).invite.stopping, false);
  assert.equal((await call(f, f.mobile, f.b, "1", removed)).status, 202);
  const monitor = await (await call(f, f.web, f.a)).json();
  assert.equal(monitor.invite.stopping, true); assert.equal(monitor.deviceControl.canControl, false);
  assert.equal((await pool.query("SELECT state FROM acd_work_items WHERE id=$1", [f.interactionId])).rows[0].state, "active");
});

test("missing, forged, revoked and cross-session tokens allow monitoring but never controls", async () => {
  const f = await setup(); await f.select(f.b, "1");
  for (const registration of [null, { token: "invalid" }, f.b]) {
    const state = await (await call(f, f.web, registration)).json();
    assert.equal(state.deviceControl.canControl, false); assert.equal(state.deviceControl.reason, "device_session_required");
    assert.equal(state.deviceControl.label, "My iPad");
    const denied = await call(f, f.web, registration, "1", { action: "invite", assistantId: f.assistantId, requestId: randomUUID() });
    assert.ok([403, 409].includes(denied.status));
  }
  await pool.query("UPDATE cc_voice_endpoints SET revoked_at=now() WHERE id=$1", [f.b.id]);
  assert.equal((await (await call(f, f.mobile, f.b)).json()).deviceControl.canControl, false);
});

test("stale generation and device changes between GET and POST cannot mutate a call", async () => {
  const f = await setup(); await f.select(f.a, "2");
  const stale = await (await call(f, f.web, f.a)).json();
  assert.equal(stale.deviceControl.reason, "stale_generation"); assert.equal(stale.deviceControl.canControl, false);
  assert.equal((await (await call(f, f.web, f.a, "2")).json()).deviceControl.canControl, true);
  await f.select(f.b, "3");
  const before = commands.length;
  const denied = await call(f, f.web, f.a, "2", { action: "invite", assistantId: f.assistantId, requestId: randomUUID() });
  assert.equal(denied.status, 409); assert.equal((await denied.json()).details.deviceControl.label, "My iPad");
  assert.equal(commands.length, before);
  await f.select(f.a, "4");
  assert.equal((await (await call(f, f.web, f.a, "4")).json()).deviceControl.canControl, true);
});

test("no selected device fails closed; legacy agents retain their established policy", async () => {
  const f = await setup();
  const none = await (await call(f, f.web, f.a, "0")).json();
  assert.equal(none.deviceControl.reason, "no_device_selected"); assert.equal(none.deviceControl.canControl, false);
  await pool.query("DELETE FROM cc_agent_voice_preferences WHERE agent_id=$1", [f.id]);
  const legacy = await (await call(f, f.web, null)).json();
  assert.equal(legacy.deviceControl.managed, false); assert.equal(legacy.deviceControl.canControl, true);
});

test("read-only device metadata does not bypass agent ownership or authentication", async () => {
  const f = await setup(); await f.select(f.b, "1");
  assert.equal((await call(f, { id: randomUUID() }, null)).status, 403);
  assert.equal((await call(f, null, null)).status, 401);
});
