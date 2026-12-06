import { createHash } from "node:crypto";
import { callerNameFromRecord } from "./caller-identity.mjs";
import { interactionScopeSql, queueScopeSql, resolveScope } from "../authz/scope.mjs";
import { businessScopeSql } from "../ai-reporting/business-access.mjs";
import { buildTelnyxV2Url } from "../telnyx.js";

const phoneColumns = [
  "phone",
  "mobile",
  "business_phone_1",
  "business_phone_2",
  "home_phone_1",
  "home_phone_2",
];
const emailColumns = ["email_address_1", "email_address_2"];
const columns = [...phoneColumns, ...emailColumns];
const projection = ["id", "display_name", "first_name", "last_name", ...columns].join(", ");
const contactValues = "ARRAY[" + columns.map((column) => "c." + column).join(", ") + "]";
const phonePattern = "^[+0-9(). -]+$";
const normalizedSql = (value) =>
  `CASE WHEN btrim(${value}) ~ '${phonePattern}' THEN regexp_replace(regexp_replace(${value}, '[^0-9]', '', 'g'), '^00', '') ELSE lower(btrim(${value})) END`;
const contextAddresses = (context) =>
  ["customer.phone", "customer_phone", "phone", "customer.email", "customer_email", "email"]
    .map((key) => context + "->>'" + key + "'")
    .join(", ");
const fail = (status, message) => Object.assign(new Error(message), { status });

export function addressKey(value) {
  const raw = String(value || "").trim();
  if (/^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(raw)) return raw.toLowerCase();
  if (!new RegExp(phonePattern).test(raw)) return "";
  const digits = raw.replace(/\D/g, "").replace(/^00/, "");
  return /^\d{5,15}$/.test(digits) ? digits : "";
}

function unsavedContact(address) {
  const email = address.includes("@");
  return { id: null, address, name: address, phones: email ? [] : [address], emails: email ? [address] : [] };
}

function contactSummary(row) {
  return {
    id: row.id,
    name: callerNameFromRecord(row) || row.phone || row.email_address_1 || row.id,
    phones: [...new Set(phoneColumns.map((col) => row[col]).filter(Boolean))],
    emails: [...new Set(emailColumns.map((col) => row[col]).filter(Boolean))],
  };
}

export async function searchJourneyContacts(db, query, { limit = 30, offset = 0 } = {}) {
  const q = query.trim();
  if (q.length > 254) throw fail(400, "Invalid search");
  const key = addressKey(q);
  const { rows } = await db.query(
    `SELECT ${projection} FROM contacts c WHERE c.deleted_at IS NULL AND
    (strpos(lower(concat_ws(' ', display_name, first_name, last_name)), lower($1)) > 0
     OR EXISTS (SELECT 1 FROM unnest(${contactValues}) a WHERE
       strpos(lower(a), lower($1)) > 0 OR ($2 <> '' AND strpos(${normalizedSql("a")}, $2) > 0)))
    ORDER BY lower(COALESCE(display_name, last_name, first_name, id)), id LIMIT $3 OFFSET $4`,
    [q, key, limit, offset],
  );
  return rows.map(contactSummary);
}

export async function resolveJourneyContact(db, id, address) {
  if (!id && !addressKey(address))
    throw fail(400, "Choose a contact or enter a phone number or email address");
  let contact;
  if (id) {
    const { rows } = await db.query(`SELECT ${projection} FROM contacts WHERE id=$1 AND deleted_at IS NULL`, [
      id,
    ]);
    if (!rows.length) throw fail(404, "Contact unavailable");
    contact = contactSummary(rows[0]);
  } else {
    contact = unsavedContact(address);
  }
  const aliases = [...contact.phones, ...contact.emails].filter((value) => addressKey(value));
  // Explicit contact IDs remain authoritative when relatives share a number or mailbox.
  const { rows: conflicts } = await db.query(
    `SELECT DISTINCT ${normalizedSql("a")} AS key
    FROM contacts c CROSS JOIN LATERAL unnest(${contactValues}) a
    WHERE c.deleted_at IS NULL AND c.id IS DISTINCT FROM $1 AND ${normalizedSql("a")} = ANY($2::text[])`,
    [id || null, aliases.map(addressKey)],
  );
  if (!id && conflicts.length) throw fail(409, "Select the matching contact");
  const shared = new Set(conflicts.map((row) => row.key));
  return {
    contact,
    aliases: aliases.filter((value) => !shared.has(addressKey(value))),
    shared: shared.size > 0,
  };
}

const workContactId =
  "COALESCE(NULLIF(w.attributes->>'contact_id',''),NULLIF(w.attributes#>>'{context,contact_id}',''))";

export async function closedJourneyAnchor(db, id, scopes) {
  const params = [id];
  const bounds = scopes.flatMap(scope =>
    interactionScopeSql(scope, { workItem: "w.id", queue: "w.queue_id", channel: "w.channel" }, params));
  const { rows } = await db.query(
    `SELECT w.id, w.customer_address, ${workContactId} AS contact_id, w.terminal_at,
       CASE WHEN w.attributes ? 'widget_id' THEN ARRAY[${contextAddresses("(w.attributes->'context')")}] END AS widget_addresses
     FROM acd_work_items w WHERE w.id=$1 AND w.terminal_at IS NOT NULL
     ${bounds.map(condition => "AND " + condition).join(" ")}`, params);
  if (!rows.length) throw fail(404, "Interaction unavailable");
  return rows[0];
}

// The desktop supplies only the work item ID. Contact selection comes from its
// current handling segment and the customer side of that interaction.
export async function activeJourneyAnchor(db, id, agentId, scopes) {
  const params = [id, agentId];
  const bounds = scopes.flatMap(scope =>
    interactionScopeSql(scope, { workItem: "w.id", queue: "w.queue_id", channel: "w.channel" }, params));
  const { rows } = await db.query(
    `SELECT w.id, w.customer_address, ${workContactId} AS contact_id,
       CASE WHEN w.attributes ? 'widget_id' THEN ARRAY[${contextAddresses("(w.attributes->'context')")}] END AS widget_addresses,
       c.customer_name, s.id AS segment_id
     FROM acd_work_items w JOIN acd_segments s ON s.work_item_id=w.id
     LEFT JOIN acd_conversations c ON c.id=w.conversation_id
     WHERE w.id=$1 AND w.state='active' AND w.terminal_at IS NULL
       AND s.kind='agent' AND s.agent_id=$2 AND s.ended_at IS NULL
       AND s.outcome IS DISTINCT FROM 'transferred'
       ${bounds.map(condition => "AND " + condition).join(" ")}
     ORDER BY s.seq DESC LIMIT 1`, params);
  if (!rows.length) throw fail(404, "Interaction unavailable");
  return rows[0];
}

export async function activeJourneyIdentity(db, anchor) {
  const addresses = [anchor.customer_address, ...(anchor.widget_addresses || [])].filter(value => addressKey(value));
  const address = addresses[0];
  let id = anchor.contact_id;
  let shared = false;
  if (!id && address) {
    const { rows } = await db.query(
      `SELECT c.id FROM contacts c WHERE c.deleted_at IS NULL AND EXISTS
       (SELECT 1 FROM unnest(${contactValues}) a WHERE ${normalizedSql("a")}=ANY($1::text[])) LIMIT 2`, [addresses.map(addressKey)]);
    shared = rows.length > 1;
    id = rows.length === 1 ? rows[0].id : null;
  }
  if (id || (address && !shared)) {
    try {
      return await resolveJourneyContact(db, id, address);
    } catch (error) {
      if (![404, 409].includes(error.status)) throw error;
    }
  }
  // A shared address, deleted contact or anonymous visitor identifies only this episode.
  const contact = address ? unsavedContact(address) : { id: null, name: anchor.customer_name, phones: [], emails: [] };
  return { contact, shared, aliases: [] };
}

export async function journeyLinkedAssistants(db, aiAllowed) {
  if (!aiAllowed || !process.env.TELNYX_DEMO_PORTAL_API_KEY) return [];
  const { rows } = await db.query("SELECT DISTINCT ai_assistant_id FROM aa_workflows WHERE ai_assistant_id IS NOT NULL");
  return rows.map(row => row.ai_assistant_id);
}

function journeyQueueSql(queue, scopes, params) {
  if (!queue) return null;
  const queueParam = params.push(queue);
  const queueConditions = scopes.flatMap((scope) => queueScopeSql(scope, "handled.id", params));
  return `EXISTS (SELECT 1 FROM cc_queues handled WHERE handled.name = $${queueParam}
      ${queueConditions.map((condition) => "AND " + condition).join(" ")}
      AND (handled.id=w.queue_id OR EXISTS (
        SELECT 1 FROM acd_segments seg WHERE seg.work_item_id=w.id AND seg.queue_id=handled.id)))`;
}

export async function readJourneyWork(db, { contact, aliases }, scopes, conversations = [], filters = {}) {
  const params = [
    contact.id,
    aliases.map(addressKey),
    conversations.map((ai) => ai.id),
    conversations.map((ai) => ai.call).filter(Boolean),
    conversations.map((ai) => ai.session).filter(Boolean),
  ];
  const aiId =
    "COALESCE(w.attributes->>'ai_conversation_id',w.attributes#>>'{handoff,provider_conversation_id}')";
  const aiCall = "COALESCE(w.attributes->>'ai_call_control_id',w.attributes->>'ai_call_id')";

  const conditions = scopes.flatMap((scope) =>
    interactionScopeSql(scope, { workItem: "w.id", queue: "w.queue_id", channel: "w.channel" }, params),
  );
  const period = [];
  if (filters.from) period.push(`w.created_at >= $${params.push(filters.from)}::timestamptz`);
  if (filters.to) period.push(`w.created_at < $${params.push(filters.to)}::timestamptz`);
  // Include linked episodes while correlating AI legs. Apply the period to the merged start time.
  if (period.length)
    conditions.push(`((${period.join(" AND ")}) OR ${aiId} = ANY($3::text[])
    OR ${aiCall} = ANY($4::text[]) OR w.provider_session_id = ANY($5::text[]))`);
  if (filters.workId) conditions.push(`w.id=$${params.push(filters.workId)}`);
  const anchorCondition = filters.anchorId ? `w.id=$${params.push(filters.anchorId)} OR ` : "";
  const selectedQueue = journeyQueueSql(filters.queue, scopes, params);
  if (selectedQueue) conditions.push(selectedQueue);
  const { rows } = await db.query(
    `SELECT w.id, w.channel, w.direction, w.state, w.created_at, w.terminal_at, w.conversation_id, w.queue_id,
      w.customer_address, w.cc_address, q.name AS queue, agent.name AS agent, COALESCE(e.subject,w.attributes->>'subject') AS subject,
      ${aiId} AS ai_id, ${aiCall} AS ai_call,
      EXISTS (SELECT 1 FROM acd_segments s WHERE s.work_item_id=w.id AND s.kind='ai_assistant') AS ai_handled,
      w.provider_session_id AS session_id
    FROM acd_work_items w LEFT JOIN cc_queues q ON q.id=w.queue_id
    LEFT JOIN cc_email_threads e ON e.conversation_id=w.conversation_id
    LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(concat_ws(' ',u.first_name,u.last_name),''),u.username,s.agent_id) AS name
      FROM acd_segments s LEFT JOIN users u ON u.id=s.agent_id
      WHERE s.work_item_id=w.id AND s.kind='agent' ORDER BY s.seq DESC LIMIT 1) agent ON TRUE
    WHERE (${anchorCondition}${workContactId} = $1 OR (${workContactId} IS NULL AND (${normalizedSql("w.customer_address")} = ANY($2::text[])
        OR ${aiId} = ANY($3::text[]) OR ${aiCall} = ANY($4::text[]) OR w.provider_session_id = ANY($5::text[])
        OR (w.attributes ? 'widget_id' AND EXISTS (SELECT 1 FROM unnest(ARRAY[${contextAddresses("(w.attributes->'context')")}]) a
          WHERE ${normalizedSql("a")} = ANY($2::text[]))))))
      ${conditions.map((condition) => " AND " + condition).join("")}
    ORDER BY w.created_at DESC,w.id DESC`,
    params,
  );
  return rows;
}

const attemptHistorySql = `SELECT l.id AS attempt_id,l.campaign_id::text AS campaign_id,c.name AS campaign,l.channel,
        COALESCE(l.to_address,l.metadata->>'to_number',l.metadata->>'toNumber',l.metadata->>'phone_number',l.metadata->>'dial_to') AS customer_address,
        COALESCE(l.sender_address,l.metadata->>'from_number',l.metadata->>'dial_from') AS cc_address,
        l.created_at,l.message_state,l.status,l.failure_reason,l.call_session_id AS session_id,
        l.call_control_id AS call_id,l.metadata#>>'{rendered,text}' AS rendered_text
      FROM outbound_attempt_ledger l JOIN outbound_campaigns c ON c.id=l.campaign_id
      WHERE (l.provider_message_id IS NOT NULL OR l.call_control_id IS NOT NULL OR l.call_session_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM acd_work_items w WHERE w.outbound_attempt_id=l.id::text
        OR (l.call_session_id IS NOT NULL AND w.provider_session_id=l.call_session_id))`;

// Broadcast messages and some outbound calls have a provider receipt but no ACD work item.
export async function readJourneyAttempts(db, { aliases }, scopes) {
  if (!aliases.length) return [];
  const params = [aliases.map(addressKey)];
  const conditions = businessScopeSql("outbound_attempts", { scopes }, params);
  const { rows } = await db.query(
    `WITH f AS (
${attemptHistorySql})
    SELECT f.* FROM f WHERE ${normalizedSql("f.customer_address")} = ANY($1::text[])
      AND ${conditions.join(" AND ")}`,
    params,
  );
  return rows.map((row) => ({
    ...row,
    key: "attempt-" + row.attempt_id,
    subject: row.campaign,
    direction: "outbound",
    state: row.message_state || row.status,
  }));
}

export async function readJourneyWidgets(db, { contact, aliases }, scopes) {
  const channels = ["chat", "voice"].filter((channel) => freeStanding(scopes, channel));
  if (!channels.length) return [];
  const { rows } = await db.query(
    `SELECT s.provider_conversation_id AS id,s.created_at,s.assistant_id,
      CASE s.runtime_kind WHEN 'ai_chat' THEN 'chat' ELSE 'voice' END AS channel
    FROM cc_widget_sessions s
    WHERE s.runtime_kind IN ('ai_chat','ai_voice') AND s.provider_conversation_id IS NOT NULL
      AND (CASE s.runtime_kind WHEN 'ai_chat' THEN 'chat' ELSE 'voice' END) = ANY($3::text[])
      AND (NULLIF(s.context->>'contact_id','')=$1 OR (NULLIF(s.context->>'contact_id','') IS NULL AND
        EXISTS (SELECT 1 FROM unnest(ARRAY[${contextAddresses("s.context")}]) a WHERE ${normalizedSql("a")} = ANY($2::text[]))))
      AND NOT EXISTS (SELECT 1 FROM acd_work_items w WHERE w.conversation_id=s.conversation_id)`,
    [contact.id, aliases.map(addressKey), channels],
  );
  return rows;
}

function aiChannel(value) {
  return (
    { phone_call: "voice", web_call: "voice", sms_chat: "sms", web_chat: "chat", whatsapp_chat: "whatsapp" }[
      value
    ] ||
    value ||
    "unknown"
  );
}

function freeStanding(scope, channel) {
  if (Array.isArray(scope)) return scope.every((part) => freeStanding(part, channel));
  if (!scope?.restricted) return true;
  if (scope.clauses) return scope.clauses.some((clause) => freeStanding(clause, channel));
  return (
    scope.queueIds == null &&
    scope.teamIds == null &&
    scope.campaignIds == null &&
    (scope.channels == null || scope.channels.includes(channel))
  );
}

async function conversationsFor(key, value, request, signal, assistantIds) {
  const found = [];
  for (let page = 1; ; page++) {
    const many = Array.isArray(value);
    const email = !many && key === "telnyx_end_user_target" && value.includes("@");
    const filter = many
      ? "in.(" + value.join(",") + ")"
      : email
        ? "ilike." + value.replace(/[%_*\\]/g, (char) => "\\" + char)
        : "eq." + value;
    const params = new URLSearchParams({
      ["metadata->" + key]: filter,
      "page[number]": String(page),
      "page[size]": "100",
      order: "created_at.desc",
    });
    if (assistantIds) params.set("metadata->assistant_id", "in.(" + assistantIds.join(",") + ")");
    const apiKey = assistantIds ? process.env.TELNYX_DEMO_PORTAL_API_KEY : process.env.TELNYX_API_KEY;
    const response = await request(buildTelnyxV2Url("/ai/conversations?" + params), {
      headers: { Authorization: "Bearer " + apiKey },
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    });
    if (!response.ok) throw fail(502, "AI conversation history unavailable");
    const body = await response.json();
    if (
      !Array.isArray(body.data) ||
      body.data.some(
        (row) =>
          (email
            ? addressKey(row.metadata?.[key]) !== addressKey(value)
            : many
              ? !value.includes(row.metadata?.[key])
              : String(row.metadata?.[key]) !== value) ||
          (assistantIds && !assistantIds.includes(row.metadata?.assistant_id)),
      )
    ) {
      throw fail(502, "AI conversation filter mismatch");
    }
    if (body.data.length && found.length && found.at(-1).id === body.data.at(-1).id)
      throw fail(502, "Repeated AI conversation page");
    found.push(...body.data);
    if (body.data.length < 100 || page >= Number(body.meta?.total_pages)) return found;
    if (body.meta?.page_number != null && Number(body.meta.page_number) !== page)
      throw fail(502, "Invalid AI conversation page");
  }
}

export async function readJourneyAi(
  identity,
  scope,
  { request = fetch, signal, linkedAssistants = [] } = {},
) {
  if (
    !["voice", "whatsapp", "email", "sms", "chat", "video", "unknown"].some((channel) =>
      freeStanding(scope, channel),
    )
  ) {
    return { conversations: [], partial: false };
  }
  const identities = Array.isArray(identity) ? identity : [identity];
  const contactIds = new Set(identities.map(({ contact }) => contact.id).filter(Boolean));
  const aliases = identities.flatMap((contact) => contact.aliases);
  const phones = new Set();
  const emails = new Set();
  for (const raw of aliases) {
    const key = addressKey(raw);
    if (key.includes("@")) emails.add(key);
    else for (const form of [raw.trim(), key, "+" + key, "00" + key]) phones.add(form);
  }
  const filters = [...emails].map((value) => ["telnyx_end_user_target", value]);
  for (const [key, values] of [
    ["contact_id", [...contactIds]],
    ["telnyx_end_user_target", [...phones]],
  ]) {
    // Batch only the directory query. Individual contact lookups retain exact provider filters.
    const batchable = values.filter((entry) => /^[A-Za-z0-9+_-]+$/.test(entry));
    for (const entry of values) {
      if (!/^[A-Za-z0-9+_-]+$/.test(entry)) filters.push([key, entry]);
    }
    const size = identities.length > 1 ? 24 : 1;
    for (let i = 0; i < batchable.length; i += size) {
      const group = batchable.slice(i, i + size);
      filters.push([key, group.length === 1 ? group[0] : group]);
    }
  }
  // The secondary portal account is shared. Every request there also names the locally linked assistants.
  const batches = [null];
  if (
    process.env.TELNYX_DEMO_PORTAL_API_KEY &&
    process.env.TELNYX_DEMO_PORTAL_API_KEY !== process.env.TELNYX_API_KEY
  ) {
    const ids = linkedAssistants.filter((id) => /^[a-zA-Z0-9_-]+$/.test(id));
    for (let i = 0; i < ids.length; i += 20) batches.push(ids.slice(i, i + 20));
  }
  const jobs = batches.flatMap((assistantIds) =>
    filters.map(([key, value]) => ({ assistantIds, key, value })),
  );
  const results = [];
  for (let i = 0; i < jobs.length; i += 4) {
    signal?.throwIfAborted();
    results.push(
      ...(await Promise.allSettled(
        jobs.slice(i, i + 4).map(async ({ assistantIds, key, value }) => ({
          demo: Boolean(assistantIds),
          rows: await conversationsFor(key, value, request, signal, assistantIds),
        })),
      )),
    );
  }
  const conversations = new Map();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const row of result.value.rows) {
      const m = row.metadata || {};
      if (m.contact_id && !contactIds.has(m.contact_id)) continue;
      const channel = aiChannel(m.telnyx_conversation_channel);
      if (!row.id || !freeStanding(scope, channel)) continue;
      conversations.set(row.id, {
        id: row.id,
        contactId: m.contact_id || null,
        demo: result.value.demo,
        name: row.name,
        channel,
        direction: m.telnyx_call_direction || m.direction || null,
        created_at: row.created_at,
        last_message_at: row.last_message_at,
        address: m.telnyx_end_user_target,
        assistant: m.assistant_name || m.telnyx_assistant_name || null,
        call: m.call_control_id,
        session: m.call_session_id || m.telnyx_call_session_id,
        error: Boolean(row.error),
      });
    }
  }
  return {
    conversations: [...conversations.values()],
    partial: results.some((result) => result.status === "rejected"),
  };
}

export function mergeJourney(work, conversations, attempts = []) {
  const byId = new Map(conversations.map((row) => [row.id, row]));
  const byCall = new Map(conversations.filter((row) => row.call).map((row) => [row.call, row]));
  // Multiple AI legs may share a voice session. Only an unambiguous fallback can identify a leg.
  const bySession = new Map();
  for (const row of conversations) {
    if (row.session) bySession.set(row.session, bySession.has(row.session) ? null : row);
  }
  const joined = new Set();
  const items = [...work, ...attempts].map((row) => {
    const ai = row.ai_id
      ? byId.get(row.ai_id)
      : byCall.get(row.ai_call || row.call_id) || bySession.get(row.session_id);
    if (ai) joined.add(ai.id);
    return {
      ...row,
      key: row.key || "work-" + row.id,
      ai_id: ai?.id || row.ai_id,
      demo: Boolean(ai?.demo),
      assistant: ai?.assistant || null,
    };
  });
  for (const ai of conversations) {
    if (joined.has(ai.id)) continue;
    items.push({
      key: "ai-" + ai.id,
      ai_id: ai.id,
      demo: Boolean(ai.demo),
      channel: ai.channel,
      direction: ai.direction,
      created_at: ai.created_at,
      customer_address: ai.address,
      assistant: ai.assistant,
      subject: ai.name,
      state: ai.error ? "failed" : null,
      last_message_at: ai.last_message_at,
    });
  }
  return items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || a.key.localeCompare(b.key));
}

export function journeyFilters(params) {
  const from = params.get("from");
  const to = params.get("to");
  if (Boolean(from) !== Boolean(to) || (from && !(Date.parse(from) < Date.parse(to)))) {
    throw fail(400, "Invalid reporting period");
  }
  return { from, to, queue: params.get("queue") || null };
}

export function journeyStats(items) {
  return {
    interactions: items.length,
    calls: items.filter((item) => item.channel === "voice").length,
    channels: [...new Set(items.map((item) => item.channel))],
  };
}

// Reapply current grants and identity ownership before reusing any provider metadata.
// Keep only complete, short-lived per-user snapshots. Local work and costs are always read afresh.
const recentAi = new Map();
async function aiByContact(identities, scopes, { aiAllowed, linkedAssistants, signal, actor, revision }) {
  const context =
    actor &&
    createHash("sha256")
      .update(
        JSON.stringify([
          actor,
          scopes,
          linkedAssistants,
          revision,
          process.env.TELNYX_API_KEY,
          process.env.TELNYX_DEMO_PORTAL_API_KEY,
        ]),
      )
      .digest("hex");
  const snapshots = new Map(),
    pending = [];
  for (const identity of identities) {
    const key = context && context + JSON.stringify([identity.contact.id, [...identity.aliases].sort()]);
    const cached = key && recentAi.get(key);
    if (!aiAllowed) snapshots.set(identity, { conversations: [], partial: false });
    else if (cached && cached.expires > Date.now()) snapshots.set(identity, cached.result);
    else pending.push({ identity, key });
  }
  if (!pending.length) return snapshots;
  const ai = await readJourneyAi(
    pending.map((entry) => entry.identity),
    scopes,
    { linkedAssistants, signal },
  );
  for (const { identity, key } of pending) {
    const aliases = new Set(identity.aliases.map(addressKey));
    const result = {
      conversations: ai.conversations.filter((row) =>
        row.contactId ? row.contactId === identity.contact.id : aliases.has(addressKey(row.address)),
      ),
      partial: ai.partial,
    };
    snapshots.set(identity, result);
    if (key && !result.partial && result.conversations.length <= 500) {
      if (recentAi.size >= 200) recentAi.delete(recentAi.keys().next().value);
      recentAi.set(key, { result, expires: Date.now() + 60000 });
    }
  }
  return snapshots;
}

export const permitsJourney = (can) =>
  can("screen:supervisor.analytics.customer-journey") && can("contacts:read") && can("reports:read");

// The directory, a single-contact timeline and the history Copilot use one visibility policy.
export async function supervisorJourneyOptions(db, authz, filters, signal, revision = "") {
  if (!permitsJourney(authz.can)) throw fail(403, "Forbidden");
  const scopes = [authz.scope, await resolveScope(db, authz.user, authz.access, "reports:read")];
  const aiAllowed = authz.can(["ai_insights:read", "agent:self"]);
  return {
    actor: authz.user?.id, revision, scopes, filters, aiAllowed, signal,
    linkedAssistants: await journeyLinkedAssistants(db, aiAllowed),
  };
}

export async function journeysForContacts(db, identities, scopes, options) {
  const { aiAllowed, filters } = options;
  const snapshots = await aiByContact(identities, scopes, options);
  const from = filters.from ? Date.parse(filters.from) : -Infinity;
  const to = filters.to ? Date.parse(filters.to) : Infinity;
  return Promise.all(
    identities.map(async (identity) => {
      const ai = snapshots.get(identity);
      const [attempts, widgets] = await Promise.all([
        filters.queue ? [] : readJourneyAttempts(db, identity, scopes),
        aiAllowed ? readJourneyWidgets(db, identity, scopes) : [],
      ]);
      const history = [...new Map([...widgets, ...ai.conversations].map((row) => [row.id, row])).values()];
      const work = await readJourneyWork(db, identity, scopes, history, filters);
      const items = mergeJourney(work, history, attempts).filter((item) => {
        const start = new Date(item.created_at).valueOf();
        return start >= from && start < to && (!filters.queue || item.id);
      });
      return { contact: identity.contact, shared: identity.shared, aiPartial: ai.partial, aiAllowed, items };
    }),
  );
}

// Discover provider-only visitors inside a bounded reporting period. Keep only addresses, and
// never enumerate the shared secondary account outside the explicitly linked assistants.
const addressSnapshots = new Map();
export async function discoverJourneyAddresses(
  scopes,
  { actor, revision, linkedAssistants, aiAllowed, filters, signal, request = fetch },
) {
  if (
    !aiAllowed ||
    filters.queue ||
    !filters.from ||
    !filters.to ||
    !["voice", "chat", "sms", "whatsapp", "email", "video", "unknown"].some((ch) => freeStanding(scopes, ch))
  )
    return { addresses: [], partial: false };
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        actor,
        revision,
        scopes,
        linkedAssistants,
        filters.from,
        filters.to,
        process.env.TELNYX_API_KEY,
        process.env.TELNYX_DEMO_PORTAL_API_KEY,
      ]),
    )
    .digest("hex");
  const cached = actor && addressSnapshots.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;
  const batches = [null];
  if (
    process.env.TELNYX_DEMO_PORTAL_API_KEY &&
    process.env.TELNYX_DEMO_PORTAL_API_KEY !== process.env.TELNYX_API_KEY
  ) {
    const ids = linkedAssistants.filter((id) => /^[A-Za-z0-9_-]+$/.test(id));
    for (let i = 0; i < ids.length; i += 20) batches.push(ids.slice(i, i + 20));
  }
  const addresses = new Set();
  let partial = false;
  for (const assistants of batches) {
    try {
      const apiKey = assistants ? process.env.TELNYX_DEMO_PORTAL_API_KEY : process.env.TELNYX_API_KEY;
      const from = Date.parse(filters.from),
        to = Date.parse(filters.to);
      let previous = null;
      for (let page = 1; ; page++) {
        const p = new URLSearchParams({
          created_at: "lt." + filters.to,
          order: "created_at.desc",
          "page[size]": "100",
          "page[number]": String(page),
        });
        if (assistants) p.set("metadata->assistant_id", "in.(" + assistants.join(",") + ")");
        const timeout = AbortSignal.timeout(15000);
        const res = await request(buildTelnyxV2Url("/ai/conversations?" + p), {
          headers: { Authorization: "Bearer " + apiKey },
          cache: "no-store",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!res.ok) throw Error("Unavailable");
        const body = await res.json();
        if (!Array.isArray(body.data) || (body.data.length && previous === body.data.at(-1).id))
          throw Error("Invalid page");
        for (const row of body.data) {
          const m = row.metadata || {},
            date = Date.parse(row.created_at);
          if (!Number.isFinite(date) || date >= to || (assistants && !assistants.includes(m.assistant_id)))
            throw Error("Unexpected provider result");
          if (
            date >= from &&
            !m.contact_id &&
            freeStanding(scopes, aiChannel(m.telnyx_conversation_channel)) &&
            addressKey(m.telnyx_end_user_target)
          )
            addresses.add(m.telnyx_end_user_target);
        }
        if (
          body.data.length < 100 ||
          Date.parse(body.data.at(-1).created_at) < from ||
          page >= Number(body.meta?.total_pages)
        )
          break;
        previous = body.data.at(-1).id;
      }
    } catch (error) {
      signal?.throwIfAborted();
      partial = true;
    }
  }
  const result = { addresses: [...addresses], partial };
  if (actor && !partial && addresses.size <= 20000) {
    if (addressSnapshots.size >= 48) addressSnapshots.delete(addressSnapshots.keys().next().value);
    addressSnapshots.set(key, { result, expires: Date.now() + 60000 });
  }
  return result;
}

export async function searchJourneyDirectory(
  db,
  query,
  { limit, offset, type, scopes, filters, aiAllowed, addresses },
) {
  if (query.length > 254) throw fail(400, "Invalid search");
  if (type === "saved") return searchJourneyContacts(db, query, { limit, offset });
  const params = [query, addressKey(query), limit, offset, addresses, filters.from, filters.to];
  const workWhere = scopes.flatMap((scope) =>
    interactionScopeSql(scope, { workItem: "w.id", queue: "w.queue_id", channel: "w.channel" }, params),
  );
  const queue = journeyQueueSql(filters.queue, scopes, params);
  if (queue) workWhere.push(queue);
  const sources = [
    `SELECT addr FROM acd_work_items w CROSS JOIN LATERAL unnest(
      ARRAY[w.customer_address] || CASE WHEN w.attributes ? 'widget_id' THEN ARRAY[${contextAddresses("(w.attributes->'context')")}] ELSE ARRAY[]::text[] END) addr
      WHERE ${workContactId} IS NULL AND ($6::timestamptz IS NULL OR w.created_at >= $6) AND ($7::timestamptz IS NULL OR w.created_at < $7)
      ${workWhere.map((c) => "AND " + c).join(" ")}`,
    "SELECT unnest($5::text[]) AS addr",
  ];
  if (!filters.queue) {
    const allowed = businessScopeSql("outbound_attempts", { scopes }, params);
    sources.push(
      `SELECT f.customer_address FROM (${attemptHistorySql}) f WHERE ($6::timestamptz IS NULL OR f.created_at >= $6) AND ($7::timestamptz IS NULL OR f.created_at < $7) AND ${allowed.join(" AND ")}`,
    );
    const widgetChannels = aiAllowed ? ["chat", "voice"].filter((ch) => freeStanding(scopes, ch)) : [];
    if (widgetChannels.length)
      sources.push(`SELECT addr FROM cc_widget_sessions s CROSS JOIN LATERAL unnest(ARRAY[${contextAddresses("s.context")}]) addr
      WHERE s.provider_conversation_id IS NOT NULL AND s.runtime_kind IN ('ai_chat','ai_voice')
      AND (CASE s.runtime_kind WHEN 'ai_chat' THEN 'chat' ELSE 'voice' END)=ANY($${params.push(widgetChannels)}::text[])
      AND NULLIF(s.context->>'contact_id','') IS NULL AND ($6::timestamptz IS NULL OR s.created_at >= $6) AND ($7::timestamptz IS NULL OR s.created_at < $7)
      AND NOT EXISTS (SELECT 1 FROM acd_work_items w WHERE w.conversation_id=s.conversation_id)`);
  }
  const { rows } = await db.query(
    `WITH observed(addr) AS (${sources.join(" UNION ALL ")}),
    owners AS (SELECT DISTINCT ${normalizedSql("a")} AS key FROM contacts c CROSS JOIN LATERAL unnest(${contactValues}) a WHERE c.deleted_at IS NULL AND a IS NOT NULL),
    candidates AS (SELECT btrim(addr) addr,${normalizedSql("addr")} AS key FROM observed WHERE addr IS NOT NULL),
    visitors AS (SELECT min(addr) AS address,key FROM candidates WHERE
      (key ~ '^[0-9]{5,15}$' OR key ~ '^[^[:space:]@:]+@[^[:space:]@:]+[.][^[:space:]@:]+$')
      AND (strpos(lower(addr),lower($1))>0 OR ($2<>'' AND strpos(key,$2)>0))
      AND NOT EXISTS (SELECT 1 FROM owners o WHERE o.key=candidates.key) GROUP BY key),
    directory AS (
      SELECT NULL::text id,address,lower(address) sort FROM visitors
      ${
        type === "unsaved"
          ? ""
          : `UNION ALL SELECT c.id,NULL,lower(COALESCE(c.display_name,c.last_name,c.first_name,c.id)) FROM contacts c WHERE c.deleted_at IS NULL
        AND (strpos(lower(concat_ws(' ',c.display_name,c.first_name,c.last_name)),lower($1))>0 OR EXISTS (
          SELECT 1 FROM unnest(${contactValues}) a WHERE strpos(lower(a),lower($1))>0 OR ($2<>'' AND strpos(${normalizedSql("a")},$2)>0)))`
      })
    SELECT ${projection
      .split(", ")
      .map((col) => "c." + col)
      .join(", ")},d.address FROM directory d LEFT JOIN contacts c ON c.id=d.id
    ORDER BY d.sort,d.id NULLS LAST,d.address LIMIT $3 OFFSET $4`,
    params,
  );
  return rows.map((row) => (row.id ? contactSummary(row) : unsavedContact(row.address)));
}
