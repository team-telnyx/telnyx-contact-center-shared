import assert from "node:assert/strict";
import test from "node:test";
import { listTelnyxPhoneNumbers } from "../lib/hardphones/credentials.mjs";

function configureApiKey(t) {
  const original = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test";
  t.after(() => {
    if (original === undefined) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = original;
  });
}

test("flow inventory follows provider pagination across statuses and keeps the purchase sort", async t => {
  t.mock.method(globalThis, "fetch", async input => {
    const params = new URL(input).searchParams;
    assert.equal(params.has("filter[status]"), false);
    assert.equal(params.get("sort"), "-purchased_at");
    const page = Number(params.get("page[number]"));
    assert(page <= 2);
    return Response.json({ data: [{ phone_number: String(page), connection_id: "app" }], meta: { page_number: page, total_pages: 2 } });
  });
  configureApiKey(t);
  const rows = await listTelnyxPhoneNumbers({status: null, sort: "-purchased_at"});
  assert.deepEqual(rows.map(n => n.phone_number), ["1", "2"]);
});


test("inventory lookup reports provider status and code; existing callers still request active numbers", async t => {
  configureApiKey(t);
  t.mock.method(globalThis, "fetch", async input => {
    assert.equal(new URL(input).searchParams.get("filter[status]"), "active");
    return Response.json({errors: [{code: "10011", title: "Too many requests"}]}, {status: 429});
  });
  await assert.rejects(listTelnyxPhoneNumbers(), {status: 429, code: "10011"});
});
