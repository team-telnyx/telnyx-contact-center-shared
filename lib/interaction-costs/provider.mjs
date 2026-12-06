import { createHash } from "node:crypto";
import { buildTelnyxV2Url } from "../telnyx.js";
import { resolveWhatsAppCredentials } from "../whatsapp/provider.mjs";
import { emailConfig } from "../email/provider.mjs";
import { smsConfig } from "../sms/provider.mjs";

const decimal = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const factFields = [
  "rate",
  "rate_measured_in",
  "billed_sec",
  "duration_sec",
  "duration_secs",
  "billing_duration",
  "billing_unit",
  "model",
  "user_prompt_tokens",
  "cached_user_prompt_tokens",
  "completion_tokens",
  "parts",
  "units",
  "characters",
  "tokens",
  "llm_model",
  "stt_model",
  "tts_model_id",
  "tts_provider",
  "carrier_fee",
  "message_type",
];
const productNames = {
  message: "Messaging",
  messaging: "Messaging",
  email: "Email",
  media_storage: "Media storage",
  webrtc: "WebRTC",
  "call-session": "Call session",
  "call-control": "Call Control",
  "callcontrol-cdrs": "Call Control",
  "siptrunking-cdrs": "SIP Trunking",
  "sip-trunking": "SIP Trunking",
  "webrtc-cdrs": "WebRTC",
  "recording-cdrs": "Recording",
  inference: "LLM Inference",
  "ai-voice-assistant": "AI Voice Assistant",
  "ai-messaging-assistant": "AI Messaging Assistant",
  "room-session-event": "Video room",
  "room-session-recording-event": "Video recording",
  "room-session-participant-event": "Video participants",
  "room-session-composition-event": "Video composition",
  "media-storage": "Media storage",
  "text-to-speech": "Text-to-Speech",
  "speech-to-text": "Speech-to-Text",
  "media-streaming": "Media streaming",
};
function eventTime(record) {
  for (const key of [
    "occurred_at",
    "started_at",
    "sent_at",
    "created_at",
    "answered_at",
    "completed_at",
  ]) {
    const time = record[key];
    if (typeof time === "string" && Number.isFinite(Date.parse(time)))
      return new Date(time).toISOString();
  }
  return null;
}

export function readCostTree(body, account) {
  const events = new Map();
  let partial = false;
  function visit(node) {
    if (!node) return;
    const record = node.record || {};
    const type = node.event_name || record.record_type || node.product;
    const id = node.id || record.uuid || record.id;
    const amount = String(node.cost?.event_cost ?? "");
    const currency = node.cost?.currency || body.cost?.currency;
    if (
      !type ||
      !id ||
      !decimal.test(amount) ||
      !/^[A-Z]{3}$/.test(currency || "")
    )
      partial = true;
    else {
      const product =
        productNames[type] ||
        productNames[node.product] ||
        node.product ||
        type;
      const details = Object.fromEntries(
        factFields
          .filter((k) => ["string", "number"].includes(typeof record[k]))
          .map((k) => [k, record[k]]),
      );
      const event_key = JSON.stringify([account, type, id]);
      const previous = events.get(event_key);
      if (
        previous &&
        (Number(previous.amount) !== Number(amount) ||
          currency !== previous.currency)
      )
        partial = true;
      else
        events.set(event_key, {
          event_key,
          product,
          amount,
          currency,
          occurred_at: eventTime(record),
          details,
        });
    }
    for (const child of node.children || []) visit(child);
  }
  visit(body.root);
  const list = [...events.values()];
  // PG sums the original decimals. This comparison only decides coverage.
  const sum = list.reduce((total, item) => total + Number(item.amount), 0);
  if (
    !decimal.test(String(body.cost?.total)) ||
    list.some((item) => item.currency !== body.cost.currency) ||
    (body.root?.cost?.cumulative_cost != null &&
      Math.abs(sum - Number(body.root.cost.cumulative_cost)) > 1e-10) ||
    Math.abs(sum - Number(body.cost.total)) > 1e-10
  )
    partial = true;
  return { events: list, partial };
}

export async function collectCostReference(ref, get, account) {
  const events = new Map(),
    seen = new Set();
  let partial = false,
    retrySeconds = 0,
    rateLimited = false;
  async function session(kind, id, field, value, expectedCost) {
    const query = new URLSearchParams({
      include_children: "true",
      max_depth: "5",
      expand: "record",
    });
    const path =
      "/session_analysis/" +
      encodeURIComponent(kind) +
      "/" +
      encodeURIComponent(id) +
      "?";
    if (kind === "call-session")
      query.set(
        "date_time",
        new Date(ref.service_at).toISOString().slice(0, 10),
      );
    let data = await get(path + query);
    if (!data && query.has("date_time")) {
      query.delete("date_time");
      data = await get(path + query);
    }
    const record = data?.root?.record || {};
    const identity = [
      data?.session_id,
      data?.root?.id,
      record.uuid,
      record.id,
      record.session_id,
      record.participant_id,
      record.composition_id,
      record.conversation_id,
    ];
    if (
      !data?.root ||
      !identity.includes(id) ||
      (field && record[field] !== value) ||
      (expectedCost != null && Number(record.cost) !== Number(expectedCost)) ||
      (kind === "message" &&
        !(ref.channel === "whatsapp" ? ["WHATSAPP"] : ["SMS", "MMS"]).includes(
          record.message_type,
        ))
    ) {
      partial = true;
      return;
    }
    if (kind === "message" && Number(record.carrier_fee) > 0) partial = true;
    const tree = readCostTree(data, account);
    partial ||= tree.partial;
    for (const item of tree.events) events.set(item.event_key, item);
  }
  async function lookup(type, field, idField, optional = false) {
    let matches = 0;
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({
        "filter[record_type]": type,
        ["filter[" + field + "]"]: ref.provider_id,
        "page[number]": String(page),
        "page[size]": "100",
      });
      const body = await get("/detail_records?" + query);
      if (!Array.isArray(body?.data)) throw new Error("Invalid billing rows");
      let advanced = false;
      for (const row of body.data) {
        if (
          row[field] !== ref.provider_id ||
          !(row[idField] || (type === "media-streaming" && row.uuid))
        ) {
          partial = true;
          continue;
        }
        const id = row[idField] || (type === "media-streaming" && row.uuid),
          identity = type + ":" + id;
        if (seen.has(identity)) {
          partial = true;
          continue;
        }
        seen.add(identity);
        matches++;
        advanced = true;
        await session(type, id, field, ref.provider_id, row.cost);
      }
      const pages = body.meta?.total_pages;
      if (pages != null ? page >= Number(pages) : body.data.length < 100) break;
      if (!advanced) throw new Error("Repeated billing page");
    }
    if (
      (!matches && !optional) ||
      (type === "email" && matches < (ref.expectedRecipients || 1))
    )
      partial = true;
  }
  try {
    switch (ref.kind) {
      case "email-lookup":
        await lookup("email", "message_id", "uuid");
        break;
      case "recording-lookup":
        await lookup(
          "room-session-recording-event",
          "session_id",
          "participant_id",
        );
        break;
      case "streaming-lookup":
        await lookup("media-streaming", "call_session_id", "id", true);
        break;
      case "storage-lookup":
        await lookup("media_storage", "asset_id", "id", true);
        break;
      case "ai-voice-assistant":
        await session(ref.kind, ref.provider_id);
        // An assistant root may be missing while its independently billed turns are published.
        if (
          ![...events.values()].some(
            (event) => event.product === "LLM Inference",
          )
        ) {
          await lookup("inference", "conversation_id", "id", true);
        }
        break;
      case "chat-lookup":
        await lookup("inference", "conversation_id", "id");
        await lookup("ai-messaging-assistant", "conversation_id", "uuid");
        break;
      default:
        await session(ref.kind, ref.provider_id);
    }
  } catch (error) {
    if (!events.size) throw error;
    partial = true;
    rateLimited = error.status === 429;
    retrySeconds = Math.max(60, Number(error.retrySeconds) || 300);
  }
  return {
    events: [...events.values()],
    retrySeconds,
    rateLimited,
    status: events.size
      ? partial
        ? "partial"
        : "matched"
      : ["storage-lookup", "streaming-lookup"].includes(ref.kind) && !partial
        ? "empty"
        : "unavailable",
  };
}

export async function fetchCostReference(ref) {
  const key =
    ref.channel === "whatsapp"
      ? (await resolveWhatsAppCredentials()).apiKey
      : ref.channel === "sms"
        ? smsConfig().apiKey
        : ref.channel === "email"
          ? emailConfig().apiKey
          : process.env.TELNYX_API_KEY;
  if (!key) throw new Error("Billing credentials unavailable");
  const account = createHash("sha256").update(key).digest("hex").slice(0, 24);
  return collectCostReference(
    ref,
    async (path) => {
      const res = await fetch(buildTelnyxV2Url(path), {
        headers: { Authorization: "Bearer " + key },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        const retry = res.headers.get("retry-after");
        throw Object.assign(new Error("Billing lookup failed"), {
          status: res.status,
          retrySeconds:
            retry &&
            (/^\d+$/.test(retry)
              ? Number(retry)
              : Math.ceil((Date.parse(retry) - Date.now()) / 1000)),
        });
      }
      return res.json();
    },
    account,
  );
}
