import { interactionScopeSql } from "../authz/scope.mjs";
import { businessScopeSql } from "../ai-reporting/business-access.mjs";
import { buildTelnyxV2Url } from "../telnyx.js";
import { resolveWhatsAppCredentials } from "../whatsapp/provider.mjs";

const messagingTables = {
  sms: "cc_sms_messages",
  whatsapp: "cc_whatsapp_messages",
  email: "cc_email_messages",
};
const notFound = () => Object.assign(new Error("Interaction unavailable"), { status: 404 });

async function billingReferences(db, key, scopes) {
  const match = /^(work|attempt)-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(key);
  if (!match) throw notFound();
  const [, kind, id] = match;
  const values = [id];
  if (kind === "attempt") {
    const conditions = businessScopeSql("outbound_attempts", { scopes }, values);
    const {
      rows: [row],
    } = await db.query(
      `SELECT f.channel, f.call_session_id, f.provider_message_id,f.created_at,f.call_control_id
      FROM (SELECT channel, campaign_id::text, call_session_id, provider_message_id,created_at,call_control_id FROM outbound_attempt_ledger
        WHERE id=$1) f WHERE ${conditions.join(" AND ")}`,
      values,
    );
    if (!row) throw notFound();
    return {
      channel: row.channel,
      refs: [
        {
          type:
            row.channel === "voice"
              ? row.call_session_id
                ? "call-session"
                : "call-lookup"
              : row.channel === "email"
                ? "email-lookup"
                : "message",
          id: row.channel === "voice" ? row.call_session_id || row.call_control_id : row.provider_message_id,
          date: row.created_at,
        },
      ],
    };
  }
  const conditions = scopes.flatMap((scope) =>
    interactionScopeSql(scope, { workItem: "w.id", queue: "w.queue_id", channel: "w.channel" }, values),
  );
  const {
    rows: [work],
  } = await db.query(
    `SELECT w.channel, w.created_at, COALESCE(w.provider_session_id,w.attributes->>'call_session_id') AS provider_session_id,
      w.attributes->>'customer_call_control_id' AS customer_control FROM acd_work_items w
    WHERE w.id=$1 ${conditions.map((sql) => "AND " + sql).join(" ")}`,
    values,
  );
  if (!work) throw notFound();
  const channel = work.channel;
  let refs = [];
  if (channel === "voice") {
    const { rows: legs } = await db.query(
      `SELECT l.provider_call_id AS control,COALESCE(l.provider_session_id, r.session) AS session,l.created_at AS date
      FROM acd_legs l LEFT JOIN LATERAL (SELECT min(provider_session_id) AS session FROM acd_recordings
        WHERE work_item_id=l.work_item_id AND provider_call_id=l.provider_call_id
        HAVING count(DISTINCT provider_session_id)=1) r ON TRUE
      WHERE l.work_item_id=$1 AND l.role='customer'`,
      [id],
    );
    const customerLegs = legs.length ? legs : [{ control: work.customer_control, date: work.created_at }];
    refs = customerLegs.map((leg) => {
      const session = leg.session || (customerLegs.length === 1 && work.provider_session_id);
      return { type: session ? "call-session" : "call-lookup", id: session || leg.control, date: leg.date };
    });
  } else if (messagingTables[channel]) {
    const { rows } = await db.query(
      `SELECT p.provider_message_id AS id FROM acd_messages m LEFT JOIN ${messagingTables[channel]} p ON p.message_id=m.id
      WHERE m.work_item_id=$1 AND m.sender_role IN ('customer','agent','assistant') ORDER BY m.created_at`,
      [id],
    );
    refs = rows.map((row) => ({ type: channel === "email" ? "email-lookup" : "message", id: row.id }));
  } else if (channel === "video") {
    const { rows } = await db.query(
      "SELECT room_session_id,participants,composition_id,recordings FROM acd_video_sessions WHERE work_item_id=$1",
      [id],
    );
    refs = rows.flatMap((row) => [
      { type: "room-session-event", id: row.room_session_id },
      ...(row.participants || []).map((p) => ({
        type: "room-session-participant-event",
        id: p.participant_id,
      })),
      ...(row.composition_id ? [{ type: "room-session-composition-event", id: row.composition_id }] : []),
      ...(row.recordings?.length ? [{ type: "recording-lookup", id: row.room_session_id }] : []),
    ]);
  }
  return { channel, refs };
}

async function billingKey(channel) {
  if (channel === "whatsapp") return (await resolveWhatsAppCredentials()).apiKey;
  if (channel === "sms") return process.env.TELNYX_MESSAGING_API_KEY || process.env.TELNYX_API_KEY;
  if (channel === "email") return process.env.TELNYX_EMAIL_API_KEY || process.env.TELNYX_API_KEY;
  return process.env.TELNYX_API_KEY;
}

// Only fields displayed on product tiles may leave the interaction billing endpoint.
const billingFields = [
  "billed_sec", "duration_sec", "duration_secs", "duration", "billable_duration_secs", "billable_secs",
  "characters", "tokens", "units", "rate", "rate_measured_in", "billing_unit", "model", "llm_model", "stt_model", "tts_model_id",
  "tts_provider", "user_prompt_tokens", "cached_user_prompt_tokens", "completion_tokens",
];

function billingEvents(root, currency) {
  const events = [];
  function collect(node) {
    if (!node) return;
    const amount = node.cost?.event_cost;
    const product = node.product || node.event_name;
    if (typeof product === "string" && product && amount != null && String(amount).trim()
      && Number.isFinite(Number(amount)) && (!node.cost.currency || node.cost.currency === currency)) {
      const record = {};
      for (const key of billingFields) {
        const value = node.record?.[key];
        if (typeof value === "number" || typeof value === "string") record[key] = value;
      }
      events.push({ product, cost: Number(amount), record });
    }
    for (const child of node.children || []) collect(child);
  }
  collect(root);
  return events;
}

// Return only billing facts attributed to the selected local interaction.
export async function resolveJourneyCharges(channel, refs, get) {
  const charges = new Map();
  let missing = 0,
    failed = 0;
  const seen = new Set();
  async function session(type, id, expected, date) {
    const params = new URLSearchParams({
      include_children: String(type === "call-session"),
      max_depth: "5",
      expand: "record",
    });
    const path = "/session_analysis/" + type + "/" + encodeURIComponent(id) + "?";
    if (date && type === "call-session") params.set("date_time", new Date(date).toISOString().slice(0, 10));
    let data = await get(path + params);
    if (!data && params.has("date_time")) {
      params.delete("date_time");
      data = await get(path + params);
    }
    const record = data?.root?.record || {};
    if (
      !data ||
      ![
        data.session_id,
        data.root?.id,
        record.uuid,
        record.id,
        record.participant_id,
        record.session_id,
        record.call_session_id,
        record.composition_id,
      ].includes(id) ||
      (expected && record[expected.field] !== expected.value) ||
      (type === "message" &&
        (channel === "whatsapp"
          ? record.message_type !== "WHATSAPP"
          : !["SMS", "MMS"].includes(record.message_type))) ||
      data.cost?.total == null ||
      !String(data.cost.total).trim() ||
      !Number.isFinite(Number(data.cost.total)) ||
      !/^[A-Z]{3}$/.test(data.cost.currency || "")
    ) {
      missing++;
      return;
    }
    const charge = {
      type, id, amount: String(data.cost.total), currency: data.cost.currency,
      events: billingEvents(data.root, data.cost.currency),
    };
    charges.set(type + ":" + id, charge);
  }

  async function fromCallControl(ref) {
    // Historical calls can be absent from the live Calls API. Resolve the original customer
    // control ID from retained recordings or Call Events, verifying the nested payload.
    const candidates = new Set();
    for (const route of ["/recordings", "/call_events"]) {
      let previous;
      for (let page = 1; ; page++) {
        const params = new URLSearchParams({
          "filter[call_control_id]": ref.id,
          "page[size]": "100",
          "page[number]": String(page),
        });
        const body = await get(route + "?" + params);
        if (!body) break;
        if (!Array.isArray(body.data)) throw Error("Invalid call evidence");
        for (const row of body.data) {
          const record = route === "/recordings" ? row : row.payload?.payload || row.payload;
          if (record?.call_control_id === ref.id && record.call_session_id)
            candidates.add(record.call_session_id);
        }
        if (body.data.length < 100 || page >= Number(body.meta?.total_pages)) break;
        const token = body.data.at(-1)?.id;
        if (!token || token === previous) throw Error("Repeated call evidence page");
        previous = token;
      }
      if (candidates.size) break;
    }
    if (!candidates.size) {
      const body = await get("/calls/" + encodeURIComponent(ref.id)),
        call = body?.data;
      if (call?.call_session_id && (!call.call_control_id || call.call_control_id === ref.id))
        candidates.add(call.call_session_id);
    }
    if (candidates.size !== 1) {
      missing++;
      return;
    }
    await session("call-session", [...candidates][0], null, ref.date);
  }
  async function detailRecords(ref) {
    const email = ref.type === "email-lookup";
    const type = email ? "email" : "room-session-recording-event";
    const field = email ? "message_id" : "session_id";
    const matched = new Set();
    for (let page = 1; ; page++) {
      const params = new URLSearchParams({
        "filter[record_type]": type,
        ["filter[" + field + "]"]: ref.id,
        "page[size]": "100",
        "page[number]": String(page),
      });
      const body = await get("/detail_records?" + params);
      if (!Array.isArray(body?.data)) throw Error("Invalid billing response");
      let newIds = 0;
      for (const row of body.data) {
        if (row[field] !== ref.id) {
          missing++;
          continue;
        }
        const id = email ? row.uuid || row.id : row.participant_id;
        if (!id || matched.has(id)) continue;
        matched.add(id);
        newIds++;
        await session(type, id, { field, value: ref.id });
      }
      if (body.data.length < 100 || page >= Number(body.meta?.total_pages)) break;
      if (!newIds) throw Error("Repeated billing page");
    }
    if (!matched.size) missing++;
  }
  const pending = [];
  for (const ref of refs) {
    if (!ref.id) {
      missing++;
      continue;
    }
    const key = ref.type + ":" + ref.id;
    if (!seen.has(key)) {
      seen.add(key);
      pending.push(ref);
    }
  }
  // Keep provider traffic bounded on long message threads.
  for (let i = 0; i < pending.length; i += 4) {
    const results = await Promise.allSettled(
      pending
        .slice(i, i + 4)
        .map((ref) =>
          ref.type === "call-lookup"
            ? fromCallControl(ref)
            : ref.type.endsWith("-lookup")
              ? detailRecords(ref)
              : session(ref.type, ref.id, null, ref.date),
        ),
    );
    failed += results.filter((result) => result.status === "rejected").length;
  }
  if (failed && !charges.size) throw Object.assign(new Error("Billing service unavailable"), { status: 502 });
  return { charges: [...charges.values()], incomplete: Boolean(missing || failed) };
}

export async function readJourneyCosts(db, key, scopes, signal) {
  const { channel, refs } = await billingReferences(db, key, scopes);
  if (!refs.some((ref) => ref.id)) return { charges: [], incomplete: false };
  const apiKey = await billingKey(channel);
  return resolveJourneyCharges(channel, refs, async (path) => {
    const timeout = AbortSignal.timeout(15000);
    const res = await fetch(buildTelnyxV2Url(path), {
      headers: { Authorization: "Bearer " + apiKey },
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.status === 404 || (path.startsWith("/calls/") && res.status === 422)) return null;
    if (!res.ok) throw Error("Billing lookup failed");
    return res.json();
  });
}
