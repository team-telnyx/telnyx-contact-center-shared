import assert from "node:assert/strict";
import { test } from "node:test";
import { clearLegacyHardphoneCallerId, syncHardphonePhoneNumberAssignment, syncHardphonePhoneNumbersFromTelnyx } from "../lib/hardphones/number-sync.mjs";

const marker = "caller_id_override_cleared_connection_id";
function fixture(t, { configured = true, apiKey = "test-key" } = {}) {
  const before = process.env.TELNYX_API_KEY;
  if (apiKey) process.env.TELNYX_API_KEY = apiKey;
  else delete process.env.TELNYX_API_KEY;
  t.after(() => {
    if (before === undefined) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = before;
  });
  const phone = { id: "phone-1", telnyx_connection_id: "connection-1", assigned_phone_number_id: "personal-did",
    assigned_phone_number: "+15555550101", settings: { outbound_caller_id_configured: configured, unrelated: { keep: true } } };
  const queries = [], requests = [];
  const pool = { async query(sql, args) {
    queries.push({ sql, args });
    if (sql.includes("RETURNING settings")) {
      if (args[1] !== (phone.telnyx_connection_id || phone.telnyx_credential_id)) return { rows: [] };
      phone.settings = { ...phone.settings, [marker]: args[1] };
      return { rows: [{ settings: phone.settings }] };
    }
    if (sql.includes("SELECT id, mac")) return { rows: [phone] };
    return { rows: [] };
  } };
  const response = { fail: false, omit: false, uncleared: false, listFail: false };
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("/phone_numbers")) {
      return Response.json({ data: [] }, { status: response.listFail ? 503 : 200 });
    }
    return Response.json({ data: response.omit ? null : { id: phone.telnyx_connection_id || phone.telnyx_credential_id,
      outbound: { ani_override: response.uncleared ? "+15555550101" : "" } } }, { status: response.fail ? 503 : 200 });
  });
  return { phone, pool, queries, requests, response };
}

test("migrates an explicitly configured old phone once without changing its DID or other settings", async t => {
  const f = fixture(t);
  const result = await syncHardphonePhoneNumbersFromTelnyx(f.pool, [structuredClone(f.phone)]);
  assert.equal(result[0].settings[marker], "connection-1");
  assert.equal(result[0].assigned_phone_number_id, "personal-did");
  assert.deepEqual(result[0].settings.unrelated, { keep: true });
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].options.method, "PATCH");
  assert.deepEqual(JSON.parse(f.requests[0].options.body), { outbound: { ani_override: "" } });
  assert.ok(f.queries.every(q => !q.sql.includes("SET assigned_phone_number")));
  await syncHardphonePhoneNumbersFromTelnyx(f.pool, result);
  assert.equal(f.requests.length, 1, "Already migrated connections must not be patched again");
});

test("Numbers assignment clears legacy ANI before the manual-DID early return", async t => {
  const f = fixture(t);
  const result = await syncHardphonePhoneNumberAssignment(f.pool, {
    id: "inbound-number", phone_number: "+15555550202", connection_id: "connection-1",
  });
  assert.equal(result, null);
  assert.equal(f.requests.length, 1);
  assert.equal(f.phone.settings[marker], "connection-1");
  assert.equal(f.phone.assigned_phone_number_id, "personal-did");
  assert.ok(f.queries.every(q => !q.sql.includes("SET assigned_phone_number")));
});

test("API failures and missing or uncleared responses do not mark success and are retried", async t => {
  const f = fixture(t);
  for (const failure of ["fail", "omit", "uncleared"]) {
    f.response[failure] = true;
    const result = await clearLegacyHardphoneCallerId(f.pool, f.phone);
    assert.equal(result.settings[marker], undefined);
    assert.equal(f.queries.length, 0);
    f.response[failure] = false;
  }
  const result = await clearLegacyHardphoneCallerId(f.pool, f.phone);
  assert.equal(result.settings[marker], "connection-1");
  assert.equal(f.requests.length, 4);
});

test("a database write failure remains retryable after a successful idempotent API clear", async t => {
  const f = fixture(t);
  const result = await clearLegacyHardphoneCallerId({ query: async () => { throw Error("unavailable"); } }, f.phone);
  assert.equal(result.settings[marker], undefined);
  await clearLegacyHardphoneCallerId(f.pool, result);
  assert.equal(f.requests.length, 2);
  assert.equal(f.phone.settings[marker], "connection-1");
});

test("a replacement connection is cleaned even when its predecessor was marked", async t => {
  const f = fixture(t);
  f.phone.settings[marker] = "previous-connection";
  await clearLegacyHardphoneCallerId(f.pool, f.phone);
  assert.equal(f.phone.settings[marker], "connection-1");
  assert.equal(f.requests.length, 1);
});

test("a connection replaced during cleanup is not incorrectly marked complete", async t => {
  const f = fixture(t);
  const stale = structuredClone(f.phone);
  const result = await clearLegacyHardphoneCallerId({ async query(sql, args) {
    f.phone.telnyx_connection_id = "replacement";
    return f.pool.query(sql, args);
  } }, stale);
  assert.equal(result.settings[marker], undefined);
  assert.equal(f.phone.settings[marker], undefined);
});

test("a MAC-matched incoming connection is cleared without marking a stale inventory connection", async t => {
  const f = fixture(t);
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    f.requests.push({ url: String(url), options });
    return Response.json({ data: { id: "incoming-connection", connection_name: "phone_020000000001",
      tags: ["hardphone", "mac_020000000001"], outbound: { ani_override: "" } } });
  });
  const pool = { async query(sql, args) {
    if (sql.includes("WHERE telnyx_connection_id")) return { rows: [] };
    if (sql.includes("WHERE mac")) return { rows: [f.phone] };
    return f.pool.query(sql, args);
  } };
  await syncHardphonePhoneNumberAssignment(pool, { id: "inbound", phone_number: "+15555550202", connection_id: "incoming-connection" });
  const patches = f.requests.filter(r => r.options.method === "PATCH");
  assert.equal(patches.length, 1);
  assert.ok(patches[0].url.endsWith("/incoming-connection"));
  assert.equal(f.phone.settings[marker], undefined);
});

test("cleanup runs for legacy connection IDs and phones without an assigned DID", async t => {
  const f = fixture(t);
  f.phone.telnyx_credential_id = f.phone.telnyx_connection_id;
  delete f.phone.telnyx_connection_id;
  f.phone.assigned_phone_number_id = null;
  f.phone.assigned_phone_number = null;
  const [result] = await syncHardphonePhoneNumbersFromTelnyx(f.pool, [f.phone]);
  assert.equal(result.settings[marker], "connection-1");
  assert.equal(result.assigned_phone_number, null);
});

test("missing API credentials or connection leaves inventory untouched", async t => {
  const f = fixture(t, { apiKey: "" });
  assert.deepEqual(await syncHardphonePhoneNumbersFromTelnyx(f.pool, [f.phone]), [f.phone]);
  assert.equal(await clearLegacyHardphoneCallerId(f.pool, f.phone), f.phone);
  process.env.TELNYX_API_KEY = "test-key";
  delete f.phone.telnyx_connection_id;
  await clearLegacyHardphoneCallerId(f.pool, f.phone);
  assert.equal(f.requests.length, 0);
  assert.equal(f.queries.length, 0);
});

test("phone-number inventory failure cannot prevent cleanup or erase the selected DID", async t => {
  const f = fixture(t, { configured: false });
  f.response.listFail = true;
  const [result] = await syncHardphonePhoneNumbersFromTelnyx(f.pool, [f.phone]);
  assert.equal(result.settings[marker], "connection-1");
  assert.equal(result.assigned_phone_number_id, "personal-did");
  assert.equal(f.requests.length, 2);
  assert.ok(f.queries.every(q => !q.sql.includes("SET assigned_phone_number")));
});

test("automatic assignment still synchronizes numbers after cleanup", async t => {
  const f = fixture(t, { configured: false });
  const result = await syncHardphonePhoneNumberAssignment(f.pool, {
    id: "inbound-number", phone_number: "+15555550202", voice: { connection_id: "connection-1" },
  });
  assert.equal(result.assigned_phone_number_id, "inbound-number");
  assert.equal(f.phone.settings[marker], "connection-1");
  assert.ok(f.queries.some(q => q.sql.includes("SET assigned_phone_number_id = $2") && q.args[1] === "inbound-number"));
});

test("a 500-phone fleet returns before cleanup and runs at most four PATCHes concurrently", async t => {
  const f = fixture(t);
  const phones = Array.from({ length: 500 }, (_, index) => ({ ...f.phone, id: `phone-${index}`, telnyx_connection_id: `connection-${index}` }));
  let release, active = 0, peak = 0, requests = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const scheduled = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests++; active++; peak = Math.max(peak, active);
    assert.equal(options.method, "PATCH");
    assert.ok(options.signal instanceof AbortSignal, "External cleanup requests must have a deadline");
    await gate;
    active--;
    return Response.json({ data: { id: String(url).split("/").at(-1), outbound: { ani_override: "" } } });
  });
  const result = await syncHardphonePhoneNumbersFromTelnyx(f.pool, phones, { scheduleCleanup: task => scheduled.push(task) });
  assert.equal(requests, 0, "The HTTP read must not wait on any cleanup PATCH");
  assert.deepEqual(result, phones);
  assert.equal(scheduled.length, 1);
  const work = scheduled[0]();
  assert.equal(requests, 4);
  release();
  await work;
  assert.equal(requests, 500);
  assert.equal(peak, 4);
  assert.equal(active, 0);
});
