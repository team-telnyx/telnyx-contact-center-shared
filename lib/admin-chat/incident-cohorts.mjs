import { z } from 'zod';
import { digest } from '../ai-reporting/hash.mjs';

export const resourceId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
export const intervalFields = {
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
};
export function interval(args) {
  const ms = Date.parse(args.to) - Date.parse(args.from);
  return ms > 0 && ms <= 31 * 86400000;
}
export function milliseconds(start, end) {
  if (!start || !end) return null;
  const delta = new Date(end).getTime() - new Date(start).getTime();
  return Number.isFinite(delta) && delta >= 0 ? delta : null;
}
export function distribution(values) {
  const sorted = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  const rank = (q) => (sorted.length ? sorted[Math.ceil(sorted.length * q) - 1] : null);
  return { samples: sorted.length, p50Ms: rank(0.5), p95Ms: rank(0.95) };
}

// Stop on a repeated or misnumbered page instead of returning a partial period as a total.
export async function* pages(read, path, query, context = {}) {
  const seen = new Set();
  for (let page = 1; ; page++) {
    context.signal?.throwIfAborted();
    const params = new URLSearchParams({ ...query, 'page[size]': '100', 'page[number]': String(page) });
    const res = await read(path + '?' + params);
    if (!Array.isArray(res.data)) throw Error('Invalid provider page');
    const pageNumber = res.meta?.page_number;
    const total = res.meta?.total_pages == null ? null : Number(res.meta.total_pages);
    if (
      (pageNumber != null && Number(pageNumber) !== page) ||
      (total !== null && (!Number.isSafeInteger(total) || total < 0))
    )
      throw Error('Invalid provider pagination');
    const fingerprint = digest(res.data);
    if (seen.has(fingerprint)) throw Error('Repeated provider page');
    seen.add(fingerprint);
    await context.progress?.();
    yield res.data;
    if (total !== null ? page >= total : res.data.length < 100) return;
    if (!res.data.length) throw Error('Incomplete provider pagination');
  }
}
export async function mapBatches(items, fn, context = {}) {
  const results = [];
  for (let i = 0; i < items.length; i += 4) {
    context.signal?.throwIfAborted();
    results.push(...(await Promise.all(items.slice(i, i + 4).map(fn))));
  }
  return results;
}
export async function assistantCohort(read, a, context, includeTurns = true) {
  const cohort = new Map();
  const channel = a.channel || 'phone_call';
  const query = {
    'metadata->assistant_id': 'eq.' + a.assistantId,
    'metadata->telnyx_conversation_channel': 'eq.' + channel,
    created_at: 'gte.' + a.from,
    order: 'created_at.asc',
  };
  const lower = Date.parse(a.from),
    upper = Date.parse(a.to);
  let lastTime = -Infinity;
  for await (const rows of pages(read, '/ai/conversations', query, context)) {
    let end = false;
    for (const row of rows) {
      const t = Date.parse(row.created_at),
        m = row.metadata;
      if (
        !Number.isFinite(t) ||
        t < lower ||
        t < lastTime ||
        m?.assistant_id !== a.assistantId ||
        m.telnyx_conversation_channel !== channel
      )
        throw Error('Unexpected assistant cohort');
      lastTime = t;
      if (t >= upper) {
        end = true;
        continue;
      }
      if (!cohort.has(row.id))
        cohort.set(resourceId.parse(row.id), {
          id: row.id,
          created_at: row.created_at,
          call_id: m.call_control_id || null,
          session_id: m.call_session_id || m.telnyx_call_session_id || null,
          version: m.assistant_version_id || null,
          providerError: Boolean(row.error),
        });
    }
    if (end) break;
  }
  return mapBatches(
    [...cohort.values()],
    async (item) => {
      const latencies = [];
      let attemptedAt = null,
        transferToolObserved = false;
      if (includeTurns) {
        try {
          for await (const messages of pages(
            read,
            '/ai/conversations/' + item.id + '/messages',
            {},
            context,
          )) {
            for (const msg of messages) {
              if (msg.role !== 'assistant') continue;
              const latency = msg.metadata?.end_user_perceived_latency_ms;
              if (Number.isFinite(latency) && latency >= 0) latencies.push(latency);
              if (
                !msg.tool_calls?.some((t) =>
                  ['transfer', 'transfer_call', 'sip_refer'].includes(t.function?.name ?? t.name),
                )
              )
                continue;
              transferToolObserved = true;
              const t = msg.sent_at || msg.created_at;
              if (Number.isFinite(Date.parse(t)) && (!attemptedAt || Date.parse(t) < Date.parse(attemptedAt)))
                attemptedAt = t;
            }
          }
        } catch (error) {
          if (error.status !== 404) throw error;
          return {
            ...item,
            turnsAvailable: false,
            transferToolObserved: false,
            attemptedAt: null,
            latencies: [],
          };
        }
      }
      return { ...item, turnsAvailable: includeTurns, transferToolObserved, attemptedAt, latencies };
    },
    context,
  );
}

// Join both the immutable AI origin and the exact admitted work item. A widget
// switches its current runtime to human when handing off. Message bodies are never read.
export async function widgetFunnel(db, cohort, assistantId) {
  const {rows:[result]} = await db.query(`WITH facts AS (
    SELECT s.provider_conversation_id AS provider_id,count(DISTINCT s.id) AS sessions,
      bool_or(h.session_id IS NOT NULL) AS requested,bool_or(w.id IS NOT NULL) AS admitted,
      bool_or(v.entered IS NOT NULL) AS queued,bool_or(m.replied IS NOT NULL) AS served,
      min(m.replied - v.entered) FILTER (WHERE m.replied >= v.entered) AS wait
    FROM cc_widget_sessions s JOIN acd_conversations c ON c.id=s.conversation_id AND c.channel='chat'
      AND c.attributes->>'runtime_kind'='ai_chat'
    LEFT JOIN cc_widget_handoffs h ON h.session_id=s.id
    LEFT JOIN acd_work_items w ON w.id=h.work_item_id AND w.channel='chat' AND w.conversation_id=c.id
    LEFT JOIN LATERAL (SELECT min(started_at) AS entered FROM acd_segments WHERE work_item_id=w.id AND kind='queue_wait') v ON true
    LEFT JOIN LATERAL (SELECT min(created_at) AS replied FROM acd_messages WHERE work_item_id=w.id
      AND conversation_id=c.id AND sender_role='agent' AND created_at>=h.created_at) m ON true
    WHERE s.assistant_id=$1 AND s.provider_conversation_id=ANY($2::text[]) GROUP BY s.provider_conversation_id)
    SELECT count(*) FILTER(WHERE sessions=1)::int AS "exactWidgetLinks",count(*) FILTER(WHERE sessions>1)::int AS ambiguous,
      count(*) FILTER(WHERE sessions=1 AND requested)::int AS requested,count(*) FILTER(WHERE sessions=1 AND admitted)::int AS admitted,
      count(*) FILTER(WHERE sessions=1 AND queued)::int AS queued,count(*) FILTER(WHERE sessions=1 AND served)::int AS "humanReplies",
      count(wait) FILTER(WHERE sessions=1)::int AS "waitSamples",
      round(avg(extract(epoch FROM wait)*1000) FILTER(WHERE sessions=1))::bigint::float8 AS "meanWaitToReplyMs" FROM facts`,
    [assistantId,cohort.map(c=>c.id)]);
  return {received:cohort.length,...result,unlinked:cohort.length-result.exactWidgetLinks-result.ambiguous};
}

// Link an inbound transfer to its origin, never to an assistant invited by an answering agent.
export async function routingForConversations(db, cohort) {
  if (!cohort.length) return [];
  const input = cohort.map(({ id, call_id, session_id, created_at, attemptedAt }) => ({
    id,
    call_id,
    session_id,
    created_at,
    attempted_at: attemptedAt,
  }));
  return (
    await db.query(
      `WITH c AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS a(id text,call_id text,session_id text,created_at timestamptz,attempted_at timestamptz)),
    links AS (
      SELECT DISTINCT c.id conversation_id,w.id work_item_id,w.state
      FROM c JOIN acd_work_items w ON w.channel='voice' AND w.direction='inbound' AND w.created_at>=c.created_at
       AND (w.attributes#>>'{handoff,provider_conversation_id}'=c.id
         OR w.attributes->>'ai_call_control_id'=c.call_id
         OR (c.attempted_at<=w.created_at AND EXISTS(SELECT 1 FROM acd_legs l WHERE l.work_item_id=w.id AND l.role='customer'
                 AND (l.provider_call_id=c.call_id OR l.provider_session_id=c.session_id))
            AND NOT EXISTS(SELECT 1 FROM c other WHERE other.id<>c.id AND other.session_id=c.session_id AND other.attempted_at<=w.created_at)
            AND NOT EXISTS(SELECT 1 FROM acd_assistant_invites i WHERE i.work_item_id=w.id AND (i.provider_call_id=c.call_id OR i.transcript_state->>'conversationId'=c.id)))
         OR EXISTS(SELECT 1 FROM aa_ai_handoff_events h WHERE h.work_item_id=w.id AND h.ai_call_control_id=c.call_id
            AND NOT EXISTS(SELECT 1 FROM acd_assistant_invites i WHERE i.work_item_id=w.id
             AND (i.provider_call_id=c.call_id OR i.transcript_state->>'conversationId'=c.id)))))
    SELECT l.*,s.seq,s.queue_id,q.name AS queue,s.started_at AS entered_at,s.ended_at AS left_at,s.outcome,
      n.agent_id,coalesce(nullif(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username) AS agent,
      n.answered_at,o.created_at AS offered_at
    FROM links l LEFT JOIN acd_segments s ON s.work_item_id=l.work_item_id AND s.kind='queue_wait'
    LEFT JOIN cc_queues q ON q.id=s.queue_id
    LEFT JOIN LATERAL (SELECT next.agent_id,next.answered_at,next.kind,next.queue_id FROM acd_segments next
       WHERE next.work_item_id=s.work_item_id AND next.seq>s.seq AND next.kind IN ('queue_wait','agent','park')
       ORDER BY next.seq LIMIT 1) n ON s.outcome='answered' AND n.kind='agent' AND n.queue_id IS NOT DISTINCT FROM s.queue_id AND n.answered_at>=s.started_at
    LEFT JOIN users u ON u.id=n.agent_id
    LEFT JOIN LATERAL (SELECT created_at FROM acd_offers WHERE work_item_id=l.work_item_id AND agent_id=n.agent_id AND state='accepted'
       AND created_at>=s.started_at AND created_at<=n.answered_at ORDER BY created_at DESC LIMIT 1) o ON true
    ORDER BY l.conversation_id,l.work_item_id,s.seq`,
      [JSON.stringify(input)],
    )
  ).rows;
}
export function observedHandoffRates(received, requested, admitted, served) {
  const percent = (count, denominator) =>
    denominator ? Math.round((count / denominator) * 10000) / 100 : null;
  return {
    requestedOfReceivedPct: percent(requested, received),
    admittedOfReceivedPct: percent(admitted, received),
    servedOfReceivedPct: percent(served, received),
    servedOfAdmittedPct: percent(served, admitted),
  };
}

export function summarizeHandoffs(cohort, routes, offset = 0) {
  const byConversation = Map.groupBy(routes, (r) => r.conversation_id);
  const counts = {
    eligible: cohort.length,
    transferAttempted: 0,
    linkedToContactCenter: 0,
    enteredQueue: 0,
    answered: 0,
    abandonedInQueue: 0,
    turnsUnavailable: 0,
  };
  const examples = [],
    delays = { assistantResponse: [], transferToFirstQueue: [], queueWait: [], winningOfferToAnswer: [] };
  let assistantTurns = 0,
    queueVisits = 0,
    confirmedAnswers = 0;
  for (const c of cohort) {
    const links = byConversation.get(c.id) || [];
    const visits = links
      .filter((r) => r.entered_at)
      .sort((a, b) => new Date(a.entered_at) - new Date(b.entered_at));
    const attempted = c.transferToolObserved || links.length > 0;
    if (!c.turnsAvailable) counts.turnsUnavailable++;
    if (attempted) counts.transferAttempted++;
    if (links.length) counts.linkedToContactCenter++;
    if (visits.length) counts.enteredQueue++;
    if (visits.some((v) => v.answered_at && v.agent_id)) counts.answered++;
    if (visits.some((v) => v.outcome === 'abandoned')) counts.abandonedInQueue++;
    for (const latency of c.latencies) delays.assistantResponse.push(latency);
    assistantTurns += c.latencies.length;
    if (visits.length) delays.transferToFirstQueue.push(milliseconds(c.attemptedAt, visits[0].entered_at));
    for (const v of visits) {
      const waitMs = milliseconds(v.entered_at, v.left_at);
      delays.queueWait.push(waitMs);
      queueVisits++;
      if (v.answered_at && v.agent_id) {
        confirmedAnswers++;
        delays.winningOfferToAnswer.push(milliseconds(v.offered_at, v.answered_at));
      }
    }
    if (attempted)
      examples.push({
        conversationId: c.id,
        version: c.version,
        transferToolAt: c.attemptedAt,
        workItemIds: [...new Set(links.map((l) => l.work_item_id))],
        visits: visits.map((v) => ({
          workItemId: v.work_item_id,
          queueId: v.queue_id,
          queue: v.queue,
          enteredAt: v.entered_at,
          waitMs: milliseconds(v.entered_at, v.left_at),
          outcome: v.outcome,
          answeredAt: v.answered_at,
          agentId: v.agent_id,
          agent: v.agent,
        })),
      });
  }
  const stages = Object.fromEntries(Object.entries(delays).map(([k, values]) => [k, distribution(values)]));
  return {
    counts,
    exactLinkCoverage: {
      linked: counts.linkedToContactCenter,
      denominatorObservedTransferAttempts: counts.transferAttempted,
    },
    stages,
    coverage: {
      conversations: cohort.length,
      conversationsWithMeasuredTurns: cohort.filter((c) => c.latencies.length).length,
      measuredAssistantTurns: assistantTurns,
      firstQueueEntries: counts.enteredQueue,
      queueVisits,
      confirmedAnswers,
    },
    handoffs: examples.slice(offset, offset + 25),
    nextOffset: offset + 25 < examples.length ? offset + 25 : null,
  };
}
