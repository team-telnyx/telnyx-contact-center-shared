import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { flowSipUri, missingSipRoute } from "../lib/flows/sip-routing.mjs";
import { originateGeneratedCall } from "../lib/call-generator/engine.mjs";
import { parseGeneratorInboundIdentity } from "../lib/call-generator/inbound-identity.mjs";
import { loadTransferUri, workflowAgentTools, verifyWorkflowTools } from "../lib/ai/workflow-agent-tools.mjs";

const flowId = "00000000-cc00-4000-8000-000000000001";
const flow = { id: flowId, telnyx_voice_app_id: "1234" };
const uri = "sip:username@custom-cc.sip.telnyx.com";
const application = { id: "1234", sip_subdomain: "custom-cc" };

test("routing uses the assigned application, including legacy UUIDs, and rejects missing or unsafe labels", async () => {
  for (const label of ["custom-cc", flowId, "cc-1234", randomUUID()]) {
    assert.equal(await flowSipUri(flow, "username", async id => ({ id, sip_subdomain: label })), `sip:username@${label}.sip.telnyx.com`);
  }
  for (const label of ["", null, "a.b", "@other", "end-", "x".repeat(64), "x;tag=bad"]) {
    assert.equal(await flowSipUri(flow, "gen", async id => ({ id, sip_subdomain: label })), null);
  }
  for (const app of [{ ...application, active: false }, { ...application, id: "other" }]) {
    assert.equal(await flowSipUri(flow, "gen", async () => app), null);
  }
  assert.equal(await flowSipUri({}, "gen", () => assert.fail()), null);
  assert.deepEqual(missingSipRoute(application), {});
  assert.deepEqual(missingSipRoute({ id: "1234", sip_subdomain_receive_settings: "only_my_connections" }),
    { sip_subdomain: "cc-1234", sip_subdomain_receive_settings: "only_my_connections" });
});

function generator(t, get) {
  const run = { id: randomUUID() }, ledgerRow = { id: randomUUID() };
  const events = [], key = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-only";
  t.after(() => { if (key === undefined) delete process.env.TELNYX_API_KEY; else process.env.TELNYX_API_KEY = key; });
  const pool = { async query(sql, params) {
    if (sql.includes("FROM cg_settings")) return { rows: [{ settings: { enabled: true } }] };
    if (sql.includes("FROM voice_flows")) { assert.deepEqual(params, [flowId]); return { rows: [flow] }; }
    if (sql.startsWith("SELECT status")) return { rows: [{ status: "dialing" }] };
    if (sql.includes("to_number = $2")) events.push(["ledger", params[1]]);
    if (params[0] === "failed") events.push(["failed", JSON.parse(params[1])]);
    return { rowCount: 1 };
  } };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "GET") {
      assert.ok(url.endsWith("/call_control_applications/1234"));
      assert.equal(options.cache, "no-store");
      return get();
    }
    assert.ok(url.endsWith("/calls"));
    events.push(["dial", JSON.parse(options.body)]);
    return Response.json({ data: { call_control_id: "test-leg" } });
  });
  const dial = (routes) => originateGeneratedCall(pool, {
    run, ledgerRow, fromNumber: "+14155550102", task: { target_type: "call_flow", target: flowId }, routes,
  });
  return { dial, events, run, ledgerRow };
}

test("generator persists the actual SIP destination before dialing and signs the original flow ID", async t => {
  let reads = 0;
  const { dial, events, run, ledgerRow } = generator(t, () => Response.json({ data: {
    id: "1234", inbound: { sip_subdomain: ++reads === 1 ? "custom-cc" : "moved" },
  } }));
  const routes = new Map();
  assert.equal((await dial(routes)).ok, true);
  const to = "sip:gen@custom-cc.sip.telnyx.com";
  assert.deepEqual(events[0], ["ledger", to]);
  assert.equal(events[1][1].to, to);
  assert.deepEqual(parseGeneratorInboundIdentity(events[1][1].custom_headers), {
    v: 1, runId: run.id, ledgerId: ledgerRow.id, flowId,
  });
  await dial(routes);
  assert.equal(reads, 1);
  await dial(new Map());
  assert.equal(events.at(-1)[1].to, "sip:gen@moved.sip.telnyx.com");
});

test("a missing address or failed look-up rejects the attempt without sending a dial", async t => {
  const responses = [Response.json({ data: { id: "1234", inbound: {} } }), Response.json({}, { status: 503 })];
  const { dial, events } = generator(t, () => responses.shift());
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await dial(), { ok: false, reason: "flow_sip_route_unavailable" });
    assert.deepEqual(events[i], ["failed", { reason: "flow_sip_route_unavailable", dial_rejected: true }]);
  }
  assert.equal(events.length, 2);
});

test("workflow transfer preview and shared tool use the selected route, reuse IDs and reject stale or inline tools", async t => {
  const library = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === `/api/voice/flows/${flowId}?destination=transfer`) return Response.json({ ok: true, uri });
    if (url === "/api/ai/tools?all=true") return Response.json({ ok: true, items: library });
    assert.equal(url, "/api/ai/tools");
    assert.equal(init.method, "POST");
    const spec = JSON.parse(init.body);
    const tool = { type: spec.type, display_name: spec.display_name, tool_definition: spec[spec.type], id: randomUUID() };
    library.push(tool);
    return Response.json({ ok: true, tool });
  });
  const preview = await loadTransferUri(flowId);
  assert.equal(preview, uri);
  const attachments = await workflowAgentTools(preview);
  assert.deepEqual(await workflowAgentTools(preview), attachments);
  assert.equal(library.length, 2);
  const tools = library.map(tool => ({ type: tool.type, [tool.type]: tool.tool_definition, shared: true, tool_id: tool.id }));
  assert.equal(tools[1].transfer.targets[0].to, preview);
  verifyWorkflowTools({ tools }, attachments);
  assert.throws(() => verifyWorkflowTools({ tools: [{ ...tools[0], shared: false }, tools[1]] }, attachments));
  const moved = await workflowAgentTools("sip:username@new-cc.sip.telnyx.com");
  assert.equal(library.length, 3);
  assert.throws(() => verifyWorkflowTools({ tools }, moved));
  assert.equal(tools[1].transfer.targets[0].to, preview);
});

test("an unavailable transfer route cannot become a guessed SIP URI", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: false }, { status: 409 }));
  await assert.rejects(loadTransferUri(flowId));
});

test("a copied flow retries only the conflicting SIP label without changing its webhook", async t => {
  const { createVoiceApplication } = await import("../lib/telnyx-voice-apps.js");
  const key = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "fixture";
  t.after(() => { if (key === undefined) delete process.env.TELNYX_API_KEY; else process.env.TELNYX_API_KEY = key; });
  const attempts = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    attempts.push(JSON.parse(init.body));
    if (attempts.length === 1) return Response.json({ errors: [{
      detail: "has already been taken", code: "10015", source: { pointer: "/inbound/sip_subdomain" },
    }] }, { status: 422 });
    return Response.json({ data: { id: "1234" } });
  });
  await createVoiceApplication("Copied", "https://cc.example.test/incoming/" + flowId, flowId);
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[1].inbound.sip_subdomain, flowId);
  attempts[1].inbound.sip_subdomain = flowId;
  assert.deepEqual(attempts[0], attempts[1]);
});
