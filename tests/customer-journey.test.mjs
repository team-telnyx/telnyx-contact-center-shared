import test from "node:test";
import assert from "node:assert/strict";
import {
  addressKey,
  mergeJourney,
  readJourneyAi,
  resolveJourneyContact,
} from "../lib/contact-center/customer-journey.mjs";

const identity = { contact: { id: "contact-1" }, aliases: ["+1 (202) 555-0101", "mara@example.test"] };
const source = {
  id: "conv-1",
  created_at: "2026-11-20T10:00:00Z",
  metadata: {
    contact_id: "contact-1",
    telnyx_end_user_target: "+12025550101",
    telnyx_conversation_channel: "phone_call",
    call_control_id: "leg-ai",
  },
};
function provider(rows) {
  return async (url) => {
    const params = new URL(url).searchParams;
    const [key, filter] = [...params].find(([key]) => key.startsWith("metadata->"));
    return Response.json({
      data: rows.filter((row) => "eq." + row.metadata[key.slice(10)] === filter),
      meta: { total_pages: 1, page_number: 1 },
    });
  };
}

test("phone and email identities are exact and preserve mailbox aliases", () => {
  assert.equal(addressKey("+1 (202) 555-0101"), "12025550101");
  assert.equal(addressKey(" Mara+orders@Example.Test "), "mara+orders@example.test");
  assert.equal(addressKey("001 202 555 0101"), "12025550101");
  assert.equal(addressKey("sip:10023@voice.test"), "");
  assert.equal(addressKey("anonymous"), "");
  assert.notEqual(addressKey("+44 20 2555 0101"), addressKey("+1 202 555 0101"));
});

test("shared addresses cannot join an interaction without explicit contact identity", async () => {
  const queries = [
    { rows: [{ id: "contact-1", phone: "+12025550101", email_address_2: "mara@example.test" }] },
    { rows: [{ key: "12025550101" }] },
  ];
  const identity = await resolveJourneyContact({ query: async () => queries.shift() }, "contact-1", "");
  assert.equal(identity.shared, true);
  assert.deepEqual(identity.aliases, ["mara@example.test"]);
  await assert.rejects(
    resolveJourneyContact({ query: async () => ({ rows: [{ key: "12025550101" }] }) }, null, "+12025550101"),
    { status: 409 },
  );
});

test("multiple matching provider filters yield one AI session and respect a conflicting contact ID", async () => {
  const other = { ...source, id: "other", metadata: { ...source.metadata, contact_id: "another-contact" } };
  const { conversations, partial } = await readJourneyAi(
    identity,
    {},
    { request: provider([source, other]) },
  );
  assert.equal(partial, false);
  assert.deepEqual(
    conversations.map((row) => [row.id, row.channel]),
    [["conv-1", "voice"]],
  );
  assert.equal(mergeJourney([], conversations)[0].key, "ai-conv-1");
  const items = mergeJourney(
    [{ id: "work-1", created_at: source.created_at, ai_call: "leg-ai", agent: "Agent" }],
    conversations,
  );
  assert.deepEqual(
    items.map((row) => [row.key, row.ai_id]),
    [["work-work-1", "conv-1"]],
  );
});

test("an ignored provider filter or outage leaves usable ACD data and marks partial coverage", async () => {
  const { partial, conversations } = await readJourneyAi(
    identity,
    {},
    { request: async () => Response.json({ data: [{ id: "outsider", metadata: {} }] }) },
  );
  assert.equal(partial, true);
  assert.deepEqual(conversations, []);
  const down = await readJourneyAi(identity, {}, { request: async () => new Response("", { status: 503 }) });
  assert.equal(down.partial, true);
  assert.equal(mergeJourney([{ id: "retained" }], down.conversations)[0].key, "work-retained");
});

test("queue and team scopes cannot retrieve unassigned provider conversations", async () => {
  let requests = 0;
  const result = await readJourneyAi(
    identity,
    { restricted: true, queueIds: ["q"] },
    {
      request: async () => {
        requests++;
      },
    },
  );
  assert.equal(requests, 0);
  assert.deepEqual(result.conversations, []);
  const smsOnly = await readJourneyAi(
    identity,
    { restricted: true, channels: ["sms"] },
    { request: provider([source]) },
  );
  assert.deepEqual(smsOnly.conversations, []);
});

test("provider history reads subsequent pages", async () => {
  const selected = { contact: { id: "contact-1" }, aliases: [] };
  const calls = [];
  const result = await readJourneyAi(
    selected,
    {},
    {
      request: async (url) => {
        const page = Number(new URL(url).searchParams.get("page[number]"));
        calls.push(page);
        return Response.json({
          meta: { total_pages: 2, page_number: page },
          data: Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => ({ ...source, id: page + "-" + i })),
        });
      },
    },
  );
  assert.deepEqual(calls, [1, 2]);
  assert.equal(result.conversations.length, 101);
});

test("distinct AI legs sharing a session keep their own conversations", () => {
  const legs = ["first", "second"].map((id) => ({
    id,
    session: "shared-session",
    created_at: source.created_at,
  }));
  const related = { id: "work", session_id: "shared-session", created_at: source.created_at };
  const ambiguous = mergeJourney([related], legs);
  assert.equal(ambiguous.length, 3);
  assert.equal(ambiguous.find((row) => row.id === "work").ai_id, undefined);
  const explicit = mergeJourney([{ ...related, ai_id: "first" }], legs);
  assert.equal(explicit.find((row) => row.id === "work").ai_id, "first");
  assert(explicit.some((row) => row.key === "ai-second"));
});

test("a campaign-only call and its AI conversation share one timeline entry", () => {
  const attempt = {
    key: "attempt-1",
    attempt_id: "1",
    call_id: "original-ai",
    created_at: source.created_at,
  };
  const conversation = {
    id: "assistant-session",
    call: "original-ai",
    created_at: source.created_at,
    demo: true,
  };
  const [item, ...others] = mergeJourney([], [conversation], [attempt]);
  assert.equal(others.length, 0);
  assert.equal(item.ai_id, conversation.id);
  assert.equal(item.demo, true);
});

test("case-insensitive AI email search verifies the returned address", async () => {
  const selected = { contact: { id: null }, aliases: ["mara@example.test"] };
  const request = async (url) => {
    assert.equal(
      new URL(url).searchParams.get("metadata->telnyx_end_user_target"),
      "ilike.mara@example.test",
    );
    return Response.json({
      data: [{ ...source, metadata: { telnyx_end_user_target: "Mara@Example.Test" } }],
    });
  };
  const result = await readJourneyAi(selected, {}, { request });
  assert.equal(result.partial, false);
  assert.equal(result.conversations[0].id, source.id);
});

test("directory provider filters batch literal values and isolate reserved characters", async () => {
  const identities = [identity, { contact: { id: "second" }, aliases: ["(222) 555-0111"] }];
  const seen = [];
  const result = await readJourneyAi(
    identities,
    {},
    {
      request: async (url) => {
        const params = new URL(url).searchParams;
        const filter = [...params].find(([k]) => k.startsWith("metadata->"))[1];
        seen.push(filter);
        return Response.json({ data: filter === "in.(contact-1,second)" ? [source] : [] });
      },
    },
  );
  assert(seen.includes("in.(contact-1,second)"));
  assert(seen.includes("eq.(222) 555-0111"));
  assert.equal(result.partial, false);
  assert.equal(result.conversations[0].contactId, "contact-1");
});

test("directory counts include distinct channels and both call directions", async () => {
  const { journeyFilters, journeyStats } = await import("../lib/contact-center/customer-journey.mjs");
  assert.throws(() => journeyFilters(new URLSearchParams({ from: "2026-10-01" })), { status: 400 });
  assert.throws(() => journeyFilters(new URLSearchParams({ from: "2026-10-01", to: "2026-10-01" })), {
    status: 400,
  });
  const window = { from: "2026-10-01", to: "2026-10-02", queue: "Returns" };
  assert.deepEqual(journeyFilters(new URLSearchParams(window)), window);
  assert.deepEqual(
    journeyStats([
      { channel: "voice", direction: "inbound" },
      { channel: "voice", direction: "outbound" },
      { channel: "sms" },
    ]),
    { calls: 2, interactions: 3, channels: ["voice", "sms"] },
  );
});

test("published zeros, absent amounts, different message types and service outages remain distinct", async () => {
  const { resolveJourneyCharges } = await import("../lib/contact-center/customer-journey-costs.mjs");
  const ref = (id) => ({ type: "message", id });
  const refs = ["billed", "billed", "missing", "wa", "blank"].map(ref);
  const get = async (path) => {
    const id = path.split("/").pop().split("?")[0];
    if (id === "missing") return null;
    return {
      session_id: id,
      cost: { total: id === "blank" ? "" : "0.000000", currency: "USD" },
      root: { id, record: { message_type: id === "wa" ? "WHATSAPP" : "SMS" } },
    };
  };
  const costs = await resolveJourneyCharges("sms", refs, get);
  assert.equal(costs.incomplete, true);
  assert.deepEqual(costs.charges, [{ type: "message", id: "billed", amount: "0.000000", currency: "USD", events: [] }]);
  await assert.rejects(
    resolveJourneyCharges("sms", [ref("err")], async () => {
      throw Error();
    }),
    { status: 502 },
  );
});

test("email charges require exact linked detail records and verified session ownership", async () => {
  const { resolveJourneyCharges } = await import("../lib/contact-center/customer-journey-costs.mjs");
  const seen = [];
  const result = await resolveJourneyCharges(
    "email",
    [{ type: "email-lookup", id: "provider-msg" }],
    async (path) => {
      seen.push(path);
      if (path.startsWith("/detail_records"))
        return {
          data: [
            { uuid: "bill", message_id: "provider-msg" },
            { uuid: "other", message_id: "wrong" },
          ],
        };
      return {
        session_id: "bill",
        cost: { total: "0.000300", currency: "USD" },
        root: { id: "bill", record: { message_id: "provider-msg" } },
      };
    },
  );
  assert(result.incomplete);
  assert.equal(result.charges[0].amount, "0.000300");
  assert.equal(seen.length, 2);
});

test("voice looks up the customer session in its service-day index", async () => {
  const { resolveJourneyCharges } = await import("../lib/contact-center/customer-journey-costs.mjs");
  const result = await resolveJourneyCharges(
    "voice",
    [{ type: "call-session", id: "leg", date: "2026-09-01T21:00:00Z" }],
    async (path) => {
      const params = new URL(path, "https://example.test").searchParams;
      assert.equal(params.get("date_time"), "2026-09-01");
      assert.equal(params.get("include_children"), "true");
      return { session_id: "leg", cost: { total: "0.012345", currency: "EUR" }, root: { id: "leg" } };
    },
  );
  assert.equal(result.charges[0].currency, "EUR");
});

test("a historical call control ID uses only exact recording or Call Events evidence for its billing session", async () => {
  const { resolveJourneyCharges } = await import("../lib/contact-center/customer-journey-costs.mjs");
  const requests = [];
  const result = await resolveJourneyCharges(
    "voice",
    [{ type: "call-lookup", id: "control-A", date: source.created_at }],
    async (path) => {
      requests.push(path);
      if (path.startsWith("/recordings?"))
        return { data: [{ call_control_id: "another", call_session_id: "unrelated" }] };
      if (path.startsWith("/call_events?"))
        return {
          data: [{ payload: { payload: { call_control_id: "control-A", call_session_id: "session-A" } } }],
        };
      assert(path.startsWith("/session_analysis/call-session/session-A?"));
      assert(path.includes("date_time=2026-11-20"));
      return {
        session_id: "session-A",
        cost: { total: "0.016396", currency: "USD" },
        root: { product: "voice", cost: { event_cost: "0.016396" } },
      };
    },
  );
  assert.equal(result.charges[0].amount, "0.016396");
  assert.deepEqual(result.charges[0].events, [{ product: "voice", cost: 0.016396, record: {} }]);
  assert.equal(requests.length, 3);
});

test("messaging product tiles preserve direct charges, credits and counts while omitting unrelated record fields", async () => {
  const { resolveJourneyCharges } = await import("../lib/contact-center/customer-journey-costs.mjs");
  const result = await resolveJourneyCharges("whatsapp", [{ type: "message", id: "wa" }], async () => ({
    session_id: "wa",
    cost: { total: "0.004000", currency: "USD" },
    root: {
      product: "whatsapp", cost: { event_cost: "0", cumulative_cost: "0.004000" },
      record: { message_type: "WHATSAPP", units: 1, message_body: "private" },
      children: [
        { product: "messaging", cost: { event_cost: "0.006", currency: "USD" } },
        { product: "credit", cost: { event_cost: "-0.002" } },
        { product: "unrelated", cost: { event_cost: "1.00", currency: "EUR" } },
      ],
    },
  }));
  assert.deepEqual(result.charges[0].events, [
    { product: "whatsapp", cost: 0, record: { units: 1 } },
    { product: "messaging", cost: 0.006, record: {} },
    { product: "credit", cost: -0.002, record: {} },
  ]);
});

test("conflicting carrier sessions cannot be attributed to one control ID", async () => {
  const { resolveJourneyCharges } = await import("../lib/contact-center/customer-journey-costs.mjs");
  const result = await resolveJourneyCharges(
    "voice",
    [{ type: "call-lookup", id: "control" }],
    async (path) => {
      assert(path.startsWith("/recordings?"));
      return {
        data: ["session-1", "session-2"].map((id) => ({ call_control_id: "control", call_session_id: id })),
      };
    },
  );
  assert(result.incomplete);
  assert.deepEqual(result.charges, []);
});

test("AI visitor discovery excludes registered, out-of-range and unauthorized channel records", async () => {
  const { discoverJourneyAddresses } = await import("../lib/contact-center/customer-journey.mjs");
  const base = {
    created_at: "2026-11-20T08:00:00Z",
    metadata: { telnyx_end_user_target: "guest@example.test", telnyx_conversation_channel: "sms_chat" },
  };
  const result = await discoverJourneyAddresses([{ restricted: true, channels: ["sms"] }], {
    actor: null,
    linkedAssistants: [],
    aiAllowed: true,
    filters: { from: "2026-11-20T00:00:00Z", to: "2026-11-21T00:00:00Z" },
    request: async () =>
      Response.json({
        data: [
          base,
          {
            ...base,
            created_at: "2026-11-19T10:00:00Z",
            metadata: { ...base.metadata, telnyx_end_user_target: "old@example.test" },
          },
          {
            ...base,
            metadata: { ...base.metadata, contact_id: "saved", telnyx_end_user_target: "saved@example.test" },
          },
          {
            ...base,
            metadata: {
              ...base.metadata,
              telnyx_conversation_channel: "phone_call",
              telnyx_end_user_target: "voice@example.test",
            },
          },
        ],
      }),
  });
  assert.deepEqual(result, { addresses: ["guest@example.test"], partial: false });
});

test("the agent shortcut selects persisted, actively handled work across channels", async () => {
  const { activeJourneyId } = await import("../lib/contact-center/active-journey-id.mjs");
  const id = "11111111-1111-4111-8111-111111111111";
  assert.equal(activeJourneyId({ id, state: "connected" }), id);
  assert.equal(activeJourneyId({ id, state: "active", channel: "email" }), id);
  for (const state of ["ringing", "queued", "wrapup", "completed"]) {
    assert.equal(activeJourneyId({ id, state }), null);
  }
  assert.equal(activeJourneyId({ id, state: "active", terminal_at: "2026-11-20" }), null);
  assert.equal(activeJourneyId({ id: "temp-offer", state: "connected" }), null);
});

test("a shared number or an unidentified widget does not open another profile", async () => {
  const { activeJourneyIdentity } = await import("../lib/contact-center/customer-journey.mjs");
  const ambiguous = { query: async () => ({ rows: [{ id: "family-a" }, { id: "family-b" }] }) };
  const shared = await activeJourneyIdentity(ambiguous, { customer_address: "+1 202 555 0124" });
  assert.equal(shared.contact.id, null);
  assert.equal(shared.shared, true);
  assert.deepEqual(shared.aliases, []);
  const visitor = await activeJourneyIdentity({ query: () => assert.fail("names must not be searched") },
    { customer_address: "Alex", customer_name: "Alex" });
  assert.equal(visitor.contact.name, "Alex");
  assert.deepEqual(visitor.aliases, []);
});

test("a directory journey requires access to Contacts as well as Customer Journey", async () => {
  const { readAgentJourney } = await import("../lib/contact-center/agent-customer-journey.mjs");
  const db = { query: () => assert.fail("permission checks must precede every data read") };
  const authz = { user: { id: "agent" }, can: key => key !== "screen:agent.desktop.contacts" };
  await assert.rejects(readAgentJourney(db, authz, { contactId: "saved" }), { status: 403 });
  const allowed = { ...authz, can: () => true };
  await assert.rejects(readAgentJourney(db, allowed, { contactId: "saved", interactionId: "active" }), { status: 404 });
  await assert.rejects(readAgentJourney(db, allowed, { contactId: "" }), { status: 404 });
});
