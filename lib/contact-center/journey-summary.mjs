import { z } from "zod";
import { transcriptSpeaker } from "../agent-assist/transcription-speaker.mjs";
import { buildTelnyxV2Url } from "../telnyx.js";
import { normalizeConversationContent } from "../ai/conversation-content.mjs";
import { resolveScope, interactionScopeSql } from "../authz/scope.mjs";
import { prepareAiOperation } from "../ai-operations/runtime.mjs";
import { journeySummaryRequest, parseJourneySummary } from "../ai-operations/prompts/journey-summary.mjs";
import { isUiLocale } from "../i18n/locales.mjs";
import { isQualityInferenceModel } from "../quality/models.mjs";

import { JOURNEY_SUMMARY_LIMIT } from "./journey-summary-limits.mjs";

const excerptSize = 1800;
const fail = (status, message) => Object.assign(new Error(message), { status });
const changed = () => fail(409, "History changed. Refresh and try again.");
const inputSchema = z.object({
  channel: z.string().min(1).max(100),
  locale: z.string().refine(isUiLocale),
  expectedKeys: z.array(z.string().min(1).max(256)).max(JOURNEY_SUMMARY_LIMIT),
  model: z.string().trim().min(1).max(200).optional(),
}).strict();

export function redactExcerpt(value) {
  return String(value ?? "")
    .replace(/https?:\/\/[^\s<>]+/gi, "[link]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replace(/\+\d[\d ().-]{6,}\d/g, "[phone]")
    .replace(/\b(?:Bearer\s+[^\s]+|KEY[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{12,})/gi, "[redacted]")
    .replace(/\b(password|api[_ -]?key|token|secret)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .trim();
}

function bounded(text) {
  if (text.length <= excerptSize) return text;
  return text.slice(0, 550) + "\n[…]\n" + text.slice(-(excerptSize - 557));
}

// Use the last submitted turns from this episode. Composers, attachments and delivery payloads
// live in separate tables. A previous handler's messages are visible in the contextual journey.
async function localExcerpts(db, items, authz, agentView) {
  const ids = items.filter(i => i.id && i.key.startsWith("work-")).map(i => i.id);
  if (!ids.length) return new Map();
  const canReadDetails = authz.can("interactions:read");
  const monitor = canReadDetails && authz.can("monitor:read");
  const params = [ids, String(authz.user.id), canReadDetails, agentView || authz.can(["agent:self", "interactions:read"])];
  let elevated = "FALSE";
  if (monitor) {
    const scope = await resolveScope(db, authz.user, authz.access, "monitor:read");
    elevated = interactionScopeSql(scope, { workItem: "w.id", channel: "w.channel", queue: "w.queue_id" }, params).join(" AND ") || "TRUE";
  }
  const columns = { workItem: "w.id", channel: "w.channel", queue: "w.queue_id" };
  const allowed = async key => {
    if (!authz.can(key)) return "FALSE";
    const scope = await resolveScope(db, authz.user, authz.access, key);
    return interactionScopeSql(scope, columns, params).join(" AND ") || "TRUE";
  };
  const details = agentView ? "TRUE" : await allowed("interactions:read");
  const recordings = agentView ? "TRUE" : await allowed("recordings:read");
  const { rows } = await db.query(
    `SELECT w.id, m.turns, m.customer, t.transcript, t.segments FROM acd_work_items w
     LEFT JOIN LATERAL (
       SELECT string_agg(d.speaker || ': ' || d.body, E'\n' ORDER BY d.seq) AS turns,
         (array_agg(d.body ORDER BY d.seq DESC) FILTER (WHERE d.speaker='customer'))[1] AS customer FROM (
         SELECT seq, sender_role AS speaker, left(body,1801) AS body FROM acd_messages
         WHERE work_item_id=w.id AND sender_role IN ('agent','customer') AND body <> ''
         ORDER BY seq DESC LIMIT 16
       ) d
     ) m ON $4
     LEFT JOIN LATERAL (
       SELECT left(text,600) || CASE WHEN length(text)>1800 THEN E'\n[…]\n' || right(text,1200) ELSE substr(text,601) END AS transcript,
         CASE WHEN source_event_id='agent-assist-history:'||w.id::text THEN segments END AS segments
       FROM acd_transcripts WHERE work_item_id=w.id AND text <> '' AND (source <> 'recording' OR (${recordings}))
       ORDER BY (source='recording') DESC, updated_at DESC, id LIMIT 1
     ) t ON $3 AND ((${elevated}) OR EXISTS (
       SELECT 1 FROM acd_segments participant WHERE participant.work_item_id=w.id AND participant.agent_id=$2))
     WHERE w.id=ANY($1::uuid[]) AND (${details})`, params);
  return new Map(rows.map(r => {
    const last = Array.isArray(r.segments) && r.segments.findLast(t => t?.track && !t.deleted &&
      t.isFinal !== false && t.is_final !== false && transcriptSpeaker(t.track)==="customer" &&
      t.source !== "telnyx_assistant_history" && (t.transcript || t.text));
    const score = !r.customer && last?.sentiment && Number.isFinite(last.sentimentScore) &&
      last.sentimentScore>=0 && last.sentimentScore<=100 ? Math.round(last.sentimentScore*2-100) : null;
    return [r.id, { text: [r.transcript,r.turns].filter(Boolean).join("\n"),
      customer: r.customer || last?.transcript || last?.text, score }];
  }));
}

async function conversationExcerpt(item, signal) {
  const apiKey = item.demo ? process.env.TELNYX_DEMO_PORTAL_API_KEY : process.env.TELNYX_API_KEY;
  if (!apiKey) return { partial: true };
  try {
    const url = buildTelnyxV2Url("/ai/conversations/" + encodeURIComponent(item.ai_id) + "/messages?page[number]=1&page[size]=100");
    const res = await fetch(url, { headers: { Authorization: "Bearer " + apiKey }, cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    if (!res.ok) return { partial: true };
    const payload = await res.json();
    if (!Array.isArray(payload.data)) return { partial: true };
    // The provider returns newest first and uses both text and typed content.
    const turns = payload.data.filter(m => ["user", "assistant"].includes(m.role) && !m.tool_calls?.length)
      .map(normalizeConversationContent).filter(m => m.text?.trim()).reverse();
    return { customer: turns.findLast(m=>m.role==="user")?.text, text: turns.map(m => m.role + ": " + m.text).join("\n"),
      partial: payload.meta?.total_pages > 1 || payload.data.length >= 100 };
  } catch {
    signal.throwIfAborted();
    return { partial: true };
  }
}

export function summarySelection(journey, input) {
  const filtered = journey.items.filter(i => input.channel === "all" || i.channel === input.channel);
  const items = filtered.slice(0, JOURNEY_SUMMARY_LIMIT);
  if (items.length !== input.expectedKeys.length || items.some((i, n) => i.key !== input.expectedKeys[n])) throw changed();
  if (!items.length) throw fail(422, "No interactions found");
  return { items, total: filtered.length };
}

// Keep provider IDs server-side. Only fetch message bodies for an analysis, never to render a timeline.
export async function prepareJourneyEvidence(db, items, authz, agentView, aiAllowed) {
  const local = await localExcerpts(db, items, authz, agentView);
  return items.map((item,i) => {
    const entry = local.get(item.id);
    return {
      number:i+1, date:item.created_at, channel:item.channel, direction:item.direction, state:item.state,
      excerpt:bounded(redactExcerpt([entry?.text,item.rendered_text].filter(Boolean).join("\n"))),
      customer:redactExcerpt(entry?.customer).slice(-500), score:entry?.score ?? null,
      ...(aiAllowed && item.ai_id && {ai_id:item.ai_id, demo:item.demo, standalone:!item.id}),
    };
  });
}

export async function completeJourneyEvidence(prepared, signal) {
  const evidence = [];
  for (let offset = 0; offset < prepared.length; offset += 4) {
    signal.throwIfAborted();
    evidence.push(...await Promise.all(prepared.slice(offset, offset + 4).map(async (item) => {
      const { ai_id, demo, standalone, ...source } = item;
      const ai = ai_id ? await conversationExcerpt({ai_id,demo}, signal) : {};
      const excerpt = bounded([source.excerpt, redactExcerpt(ai.text)].filter(Boolean).join("\n"));
      return { ...source, excerpt:excerpt || null, partial:Boolean(ai.partial),
        customer:source.customer || (standalone ? redactExcerpt(ai.customer).slice(-500) : "") };
    })));
  }
  return evidence;
}

export async function generateJourneySummary({ db, request, authz, readJourney, agentView = false }) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw fail(415, "JSON required");
  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) throw fail(400, "Invalid summary request");
  const { channel, model, locale } = input.data;
  if (model && (agentView || !authz.can("system_settings:update") || !authz.can("ai_models:read"))) throw fail(403, "Forbidden");
  const journey = await readJourney();
  const { items, total } = summarySelection(journey, input.data);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(100000)]);
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey) throw fail(503, "Telnyx AI is not configured.");
  const headers = { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" };
  if (model) {
    const models = await fetch(buildTelnyxV2Url("/ai/openai/models"), { headers, cache: "no-store", signal });
    if (!models.ok) throw fail(502, "Model catalog unavailable");
    const list = (await models.json()).data;
    if (!Array.isArray(list) || !list.some(m => m.id === model && isQualityInferenceModel(m))) throw fail(400, "Choose an available inference model.");
  }
  const prepared = await prepareJourneyEvidence(db, items, authz, agentView, journey.aiAllowed);
  const evidence = await completeJourneyEvidence(prepared, signal);
  const body = await prepareAiOperation("journey-summary", journeySummaryRequest(evidence, locale), { pool: db, preferredModel: model });
  let res;
  try {
    res = await fetch(buildTelnyxV2Url("/ai/chat/completions"), { method: "POST", headers, body: JSON.stringify(body), cache: "no-store", signal });
  } catch {
    throw fail(504, "The model did not respond. Please retry.");
  }
  if (!res.ok) throw fail(res.status === 429 ? 429 : 502, "Summary generation failed. Please retry.");
  const choice = (await res.json()).choices?.[0];
  let sections;
  try {
    if (!choice || choice.finish_reason === "length") throw Error();
    sections = parseJourneySummary(choice.message.content, items.length);
  } catch {
    throw fail(502, "The model returned an incomplete or unsupported summary. Please retry.");
  }
  // A reassignment, contact edit or a changed timeline during inference invalidates these citations.
  const current = await readJourney();
  summarySelection(current, input.data);
  if (current.contact.id !== journey.contact.id || current.contact.address !== journey.contact.address) throw changed();
  return { sections, channel, total, generatedAt: new Date().toISOString(), model: body.model,
    partial: Boolean(journey.aiPartial || evidence.some(s => s.partial)), sources: items.map((item, i) => ({
      key: item.key, metadataOnly: !evidence[i].excerpt, date: item.created_at, channel: item.channel,
    })) };
}
