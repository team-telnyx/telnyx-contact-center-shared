import { latestEmail, inboxEvidencePage, inEmailWindow } from './latest-email.mjs';
import { z } from 'zod';
import { assistantRequester } from './configuration-reads.mjs';
import { accessible, visibleIds } from './tool-scope.mjs';
import { voiceRequest } from './voice-changes.mjs';
import { emailRequest } from '../email/provider.mjs';
import { smsConfig, smsRequest } from '../sms/provider.mjs';
import { resolveWhatsAppCredentials, whatsappRequest } from '../whatsapp/provider.mjs';

const channels = z.enum(['voice', 'email', 'sms', 'whatsapp']);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const page = z.number().int().min(1).max(10000).default(1);
const time = z.iso.datetime({ offset: true });
const address = z.string().trim().min(1).max(254);
const searchSchema = z
  .strictObject({
    channel: channels,
    from: time,
    to: time,
    source: address.optional(),
    destination: address.optional(),
    assistantId: id.optional(),
    page,
  })
  .refine(
    (a) =>
      Date.parse(a.to) > Date.parse(a.from) &&
      Date.parse(a.to) - Date.parse(a.from) <= 31 * 86400000 &&
      Boolean(a.source || a.destination || a.assistantId) &&
      (!a.assistantId || a.channel === 'voice'),
  );
const traceSchema = z
  .strictObject({
    workItemId: z.uuid().optional(),
    sessionId: z.uuid().optional(),
    callControlId: z
      .string()
      .regex(/^[A-Za-z0-9_:+-]{1,512}$/)
      .optional(),
    conversationId: id.optional(),
    assistantId: id.optional(),
    page,
    linkedWorkPage: page,
  })
  .refine(
    (a) =>
      [a.workItemId, a.sessionId, a.callControlId, a.conversationId].filter(Boolean).length === 1 &&
      Boolean(a.conversationId) === Boolean(a.assistantId),
  );
const history = 'interactions_history:read';
const denied = () => Object.assign(Error('Interaction diagnostics permission required'), { status: 403 });
const absent = () => Object.assign(Error('Interaction evidence unavailable'), { status: 404 });
const pick = (item, fields) =>
  Object.fromEntries(
    fields.filter((k) => ['string', 'number', 'boolean'].includes(typeof item?.[k])).map((k) => [k, item[k]]),
  );
const safeToken = (v) => (typeof v === 'string' && /^[a-zA-Z0-9_: .-]{1,120}$/.test(v) ? v : null);
const normalized = (v) =>
  String(v || '')
    .trim()
    .toLowerCase()
    .replace(/^\+(?=\d+$)/, '');
const asRows = (data) => {
  if (!Array.isArray(data)) throw Error('Invalid evidence collection');
  return data;
};
const next = (result, p, size) =>
  (result.meta?.total_pages != null ? p < Number(result.meta.total_pages) : result.data.length >= size)
    ? p + 1
    : null;
const localAi =
  "COALESCE(w.attributes->>'ai_conversation_id',w.attributes#>>'{handoff,provider_conversation_id}')";
const localCall = "COALESCE(w.attributes->>'ai_call_control_id',w.attributes->>'ai_call_id')";
const localFields = `w.id AS work_item_id,w.channel,w.direction,w.state,w.created_at,w.terminal_at,w.queue_id,q.name AS queue,
  w.customer_address,w.cc_address,w.terminal_reason,w.provider_session_id,${localAi} AS ai_conversation_id`;
const workFrom = ' FROM acd_work_items w LEFT JOIN cc_queues q ON q.id=w.queue_id ';

// A complete trace can span several queues. A restricted queue grant must cover every segment.
function historyConditions(scope, params) {
  if (!scope.restricted) return [];
  const alternatives = (scope.objectClauses || scope.clauses || [scope]).flatMap((g) => {
    if (g.teamIds != null || g.campaignIds != null || g.objectIds != null) return [];
    const conditions = [];
    if (g.channels != null) conditions.push('w.channel=ANY($' + params.push(g.channels) + '::text[])');
    if (g.queueIds != null) {
      const field = '$' + params.push(g.queueIds) + '::text[]';
      conditions.push(
        'w.queue_id=ANY(' + field + ')',
        'NOT EXISTS(SELECT 1 FROM acd_segments s WHERE s.work_item_id=w.id AND s.queue_id IS NOT NULL AND NOT(s.queue_id=ANY(' +
          field +
          ')))',
      );
    }
    if (!conditions.length && g.restricted) return [];
    return ['(' + (conditions.join(' AND ') || 'TRUE') + ')'];
  });
  return ['(' + (alternatives.join(' OR ') || 'FALSE') + ')'];
}

async function evidence(source, read) {
  try {
    const { items, nextPage = null } = await read();
    return { source, status: items.length ? 'observed' : 'no_matching_records', items, nextPage };
  } catch (error) {
    return {
      source,
      status: error.status === 404 ? 'not_found' : error.status === 403 ? 'forbidden' : 'unavailable',
      httpStatus: error.status ?? null,
      items: [],
    };
  }
}
function dbPage(rows, p, size = 25) {
  return { items: rows.slice(0, size), nextPage: rows.length > size ? p + 1 : null };
}

async function localSearch(db, scope, a) {
  const params = [a.channel, a.from, a.to],
    conditions = [
      'w.channel=$1',
      'w.created_at >= $2',
      'w.created_at < $3',
      ...historyConditions(scope, params),
    ];
  for (const [key, inbound, outbound] of [
    ['source', 'customer_address', 'cc_address'],
    ['destination', 'cc_address', 'customer_address'],
  ]) {
    if (!a[key]) continue;
    const field = `lower(trim(CASE WHEN w.direction='outbound' THEN w.${outbound} ELSE w.${inbound} END))`;
    conditions.push(a.channel === 'voice'
      ? `ltrim(${field},'+')=$${params.push(normalized(a[key]))}`
      : `${field}=$${params.push(a[key].toLowerCase())}`);
  }
  const rows = (
    await db.query(
      'SELECT ' +
        localFields +
        workFrom +
        'WHERE ' +
        conditions.join(' AND ') +
        ' ORDER BY w.created_at DESC,w.id LIMIT 26 OFFSET $' +
        params.push((a.page - 1) * 25),
      params,
    )
  ).rows;
  return dbPage(rows, a.page);
}
async function localMessageSearch(db, scope, a) {
  const params = [a.channel, a.from, a.to];
  const email = a.channel === 'email';
  const at = email ? 'm.created_at' : 'COALESCE(c.occurred_at,m.created_at)';
  const where = ['w.channel=$1', at + ' >= $2', at + ' < $3', ...historyConditions(scope, params)];
  if (email) {
    if (a.source)
      where.push(
        "lower(COALESCE(c.envelope#>>'{from,email}',c.envelope->>'from'))=$" +
          params.push(a.source.toLowerCase()),
      );
    if (a.destination)
      where.push(
        "EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.envelope->'to')='array' THEN c.envelope->'to' ELSE jsonb_build_array(c.envelope->'to') END) addr WHERE lower(COALESCE(addr->>'email',addr->>'address',addr#>>'{}'))=$" +
          params.push(a.destination.toLowerCase()) +
          ')',
      );
  } else {
    for (const [key, incoming, outgoing] of [
      ['source', 'customer_address', 'cc_address'],
      ['destination', 'cc_address', 'customer_address'],
    ]) {
      if (a[key])
        where.push(
          `ltrim(lower(CASE WHEN c.direction='outbound' THEN w.${outgoing} ELSE w.${incoming} END),'+')=$${params.push(normalized(a[key]))}`,
        );
    }
  }
  const sql = `SELECT w.id AS work_item_id,w.queue_id,m.id AS message_id,c.provider_message_id,c.status,m.sender_role,${at} AS occurred_at
    FROM acd_work_items w JOIN acd_messages m ON m.work_item_id=w.id JOIN cc_${a.channel}_messages c ON c.message_id=m.id
    WHERE ${where.join(' AND ')} ORDER BY ${at} DESC,m.id LIMIT 26 OFFSET $${params.push((a.page - 1) * 25)}`;
  return dbPage((await db.query(sql, params)).rows, a.page);
}
async function localAttempts(db, a, webhooks = false) {
  const params = [a.from, a.to];
  const where = [webhooks ? "e.provider='telnyx'" : 'l.channel=$' + params.push(a.channel)];
  const at = webhooks ? 'e.received_at' : 'l.created_at';
  where.push(at + ' >= $1', at + ' < $2');
  const src = webhooks
    ? "e.payload->>'from'"
    : "COALESCE(l.sender_address,l.metadata->>'from_number',l.metadata->>'dial_from')";
  const dst = webhooks
    ? "e.payload->>'to'"
    : "COALESCE(l.to_address,l.metadata->>'to_number',l.metadata->>'toNumber',l.metadata->>'phone_number',l.metadata->>'dial_to')";
  for (const [value, column] of [
    [a.source, src],
    [a.destination, dst],
  ]) {
    if (value) where.push('ltrim(lower(' + column + "),'+')=$" + params.push(normalized(value)));
  }
  const fields = webhooks
    ? `e.event_id,e.event_type,e.received_at,e.occurred_at,e.status,e.attempt_count,e.source_flow_id,
     e.payload->>'call_control_id' AS call_control_id,e.payload->>'call_session_id' AS session_id FROM acd_webhook_events e`
    : `l.id AS attempt_id,l.campaign_id,l.status,l.created_at,l.handler_type,l.message_state,l.failure_reason,
     l.call_session_id AS session_id,l.call_control_id,l.provider_message_id FROM outbound_attempt_ledger l`;
  if (webhooks) where.push("e.event_type LIKE 'call.%'");
  const sql =
    'SELECT ' +
    fields +
    ' WHERE ' +
    where.join(' AND ') +
    ' ORDER BY ' +
    at +
    ' DESC,' +
    (webhooks ? 'e.event_id' : 'l.id') +
    ' LIMIT 26 OFFSET $' +
    params.push((a.page - 1) * 25);
  const rows = (await db.query(sql, params)).rows;
  return dbPage(
    rows.map((r) => ({ ...r, ...(r.failure_reason && { failure_reason: safeToken(r.failure_reason) }) })),
    a.page,
  );
}
const cdrView = (r) =>
  pick(r, [
    'id',
    'uuid',
    'record_type',
    'message_type',
    'started_at',
    'created_at',
    'finished_at',
    'ended_at',
    'completed_at',
    'answered_at',
    'direction',
    'connected',
    'completed',
    'attempted',
    'call_sec',
    'hangup_code',
    'hangup_cause',
    'sip_invite_failure_status',
    'telnyx_error_code',
    'telnyx_session_id',
    'telnyx_leg_id',
    'call_control_id',
    'cli',
    'cld',
    'status',
    'parts',
    'mos',
  ]);
export async function messagingDetailReader(channel) {
  const { apiKey } = channel === 'whatsapp' ? await resolveWhatsAppCredentials() : smsConfig();
  if (!apiKey) throw absent();
  return (path) => voiceRequest(path, { apiKey });
}
async function detailRecords(request, type, a) {
  const messaging = type === 'messaging',
    field = messaging ? 'created_at' : 'started_at';
  const params = new URLSearchParams({
    'filter[record_type]': type,
    'page[size]': '25',
    'page[number]': String(a.page),
    sort: '-' + field,
  });
  if (a.from) {
    params.set('filter[' + field + '][gte]', a.from);
    params.set('filter[' + field + '][lt]', a.to);
  }
  const providerAddress = (v) => (/^\+?[1-9]\d{6,14}$/.test(v) ? '+' + normalized(v) : v);
  if (a.source) params.set('filter[cli]', providerAddress(a.source));
  if (a.destination) params.set('filter[cld]', providerAddress(a.destination));
  if (a.sessionId) params.set('filter[telnyx_session_id]', a.sessionId);
  if (messaging) params.set('filter[message_type]', a.channel === 'whatsapp' ? 'WHATSAPP' : 'SMS');
  const result = await request('/detail_records?' + params);
  const items = asRows(result.data)
    .filter((r) => {
      const t = Date.parse(r[field]);
      return (
        (!a.sessionId || r.telnyx_session_id === a.sessionId) &&
        (!a.from || (t >= Date.parse(a.from) && t < Date.parse(a.to))) &&
        (!a.source || normalized(r.cli) === normalized(a.source)) &&
        (!a.destination || normalized(r.cld) === normalized(a.destination)) &&
        (!messaging || r.message_type === (a.channel === 'whatsapp' ? 'WHATSAPP' : 'SMS'))
      );
    })
    .map(cdrView);
  return { items, nextPage: next(result, a.page, 25) };
}
async function linkedWork(db, scope, { conversationId, callId, sessionId }, p = 1) {
  const params = [conversationId ?? null, callId ?? null, sessionId ?? null];
  const conditions = historyConditions(scope, params);
  conditions.push(`(${localAi}=$1 OR ${localCall}=$2 OR w.provider_session_id=$3 OR EXISTS (
    SELECT 1 FROM acd_legs l WHERE l.work_item_id=w.id AND (l.provider_session_id=$3 OR l.provider_call_id=$2))
    OR EXISTS (SELECT 1 FROM aa_ai_handoff_events h WHERE h.work_item_id=w.id AND h.ai_call_control_id=$2)
    OR EXISTS (SELECT 1 FROM acd_assistant_invites i WHERE i.work_item_id=w.id AND
      (i.transcript_state->>'conversationId'=$1 OR i.provider_call_id=$2)))`);
  const rows = (
    await db.query(
      'SELECT w.id AS work_item_id,w.queue_id,w.state' +
        workFrom +
        'WHERE ' +
        conditions.join(' AND ') +
        ' ORDER BY w.created_at,w.id LIMIT 26 OFFSET $' +
        params.push((p - 1) * 25),
      params,
    )
  ).rows;
  return { ...dbPage(rows, p), truncated: rows.length > 25 };
}
function aiView(r) {
  const m = r.metadata || {};
  return {
    conversationId: r.id,
    assistantId: m.assistant_id,
    version: m.assistant_version_id ?? null,
    created_at: r.created_at,
    last_message_at: r.last_message_at,
    callId: m.call_control_id ?? null,
    sessionId: m.call_session_id ?? m.telnyx_call_session_id ?? null,
    channel: m.telnyx_conversation_channel,
    providerReportedError: Boolean(r.error),
  };
}
async function aiSearch(read, db, scope, a) {
  const params = new URLSearchParams({
    'metadata->assistant_id': 'eq.' + a.assistantId,
    'metadata->telnyx_conversation_channel': 'eq.phone_call',
    created_at: 'gte.' + a.from,
    order: 'created_at.asc',
    'page[size]': '25',
    'page[number]': String(a.page),
  });
  const result = await read('/ai/conversations?' + params);
  const items = [];
  for (const row of asRows(result.data)) {
    const v = aiView(row),
      m = row.metadata,
      t = Date.parse(v.created_at);
    if (
      v.assistantId !== a.assistantId ||
      v.channel !== 'phone_call' ||
      !(t >= Date.parse(a.from) && t < Date.parse(a.to))
    )
      continue;
    const direction = m.telnyx_call_direction || m.direction;
    const inbound = ['inbound', 'incoming'].includes(direction),
      outbound = ['outbound', 'outgoing'].includes(direction);
    const sender = m.from || (inbound ? m.telnyx_end_user_target : outbound ? m.telnyx_agent_target : null);
    const recipient = m.to || (inbound ? m.telnyx_agent_target : outbound ? m.telnyx_end_user_target : null);
    if (a.source && normalized(sender) !== normalized(a.source)) continue;
    if (a.destination && normalized(recipient) !== normalized(a.destination)) continue;
    items.push({ ...v, linkedWork: await linkedWork(db, scope, v) });
  }
  return {
    items,
    nextPage: result.data.some((r) => Date.parse(r.created_at) >= Date.parse(a.to))
      ? null
      : next(result, a.page, 25),
  };
}
async function localTrace(db, scope, workId, p) {
  const params = [workId],
    conditions = ['w.id=$1', ...historyConditions(scope, params)];
  const work = (
    await db.query('SELECT ' + localFields + workFrom + 'WHERE ' + conditions.join(' AND '), params)
  ).rows[0];
  if (!work) throw absent();
  const sources = [
    [
      'Routing segments',
      `SELECT s.seq,s.kind,s.queue_id,q.name AS queue,s.agent_id,concat_ws(' ',u.first_name,u.last_name) AS agent,
      s.started_at,s.answered_at,s.ended_at,s.outcome FROM acd_segments s LEFT JOIN cc_queues q ON q.id=s.queue_id LEFT JOIN users u ON u.id=s.agent_id WHERE s.work_item_id=$1 ORDER BY s.seq`,
    ],
    [
      'Agent offers',
      'SELECT agent_id,generation,state,outcome_reason,created_at,terminal_at FROM acd_offers WHERE work_item_id=$1 ORDER BY generation',
    ],
    [
      'ACD events',
      'SELECT id,type,agent_id,occurred_at FROM acd_events WHERE work_item_id=$1 ORDER BY occurred_at,id',
    ],
  ];
  if (work.channel === 'voice')
    sources.push(
      [
        'AI handoff processing',
        'SELECT id,workflow_session_id,status,created_at,processed_at FROM aa_ai_handoff_events WHERE work_item_id=$1 ORDER BY created_at,id',
      ],
      [
        'Agent invitations to an AI assistant',
        'SELECT id,agent_id,state,created_at,ended_at FROM acd_assistant_invites WHERE work_item_id=$1 ORDER BY created_at,id',
      ],
      [
        'Voice legs',
        'SELECT role,agent_id,provider_call_id,provider_session_id,state,created_at,answered_at,bridged_at,ended_at,ended_reason FROM acd_legs WHERE work_item_id=$1 ORDER BY created_at,id',
      ],
      [
        'Webhook processing',
        `SELECT event_id,event_type,status,attempt_count,occurred_at,received_at,processed_at,source_flow_id FROM acd_webhook_events e
      WHERE EXISTS(SELECT 1 FROM acd_legs l WHERE l.work_item_id=$1 AND (e.payload->>'call_control_id'=l.provider_call_id OR e.payload->>'call_session_id'=l.provider_session_id))
      ORDER BY received_at,event_id`,
      ],
    );
  const parts = await Promise.all(
    sources.map(([source, sql]) =>
      evidence(source, async () =>
        dbPage((await db.query(sql + ' LIMIT 26 OFFSET $2', [workId, (p - 1) * 25])).rows, p),
      ),
    ),
  );
  return { work, parts };
}
async function sessionEvents(request, sessionId, p, callControlId) {
  const params = new URLSearchParams({
    ...(callControlId
      ? { 'filter[call_control_id]': callControlId }
      : { 'filter[application_session_id]': sessionId }),
    'page[number]': String(p),
    'page[size]': '25',
  });
  const result = await request('/application_events?' + params);
  const items = asRows(result.data)
    .filter((e) =>
      callControlId
        ? [e.call_control_id, e.payload?.call_control_id, e.payload?.payload?.call_control_id].includes(
            callControlId,
          )
        : e.application_session_id === sessionId || e.payload?.payload?.call_session_id === sessionId,
    )
    .map((e) => {
      const payload = e.payload?.payload ?? {};
      return {
        ...pick(e, ['id', 'leg_id', 'application_session_id', 'name', 'type', 'failed', 'occurred_at']),
        ...pick(payload, [
          'call_control_id',
          'call_leg_id',
          'hangup_cause',
          'sip_hangup_cause',
          'hangup_source',
        ]),
      };
    });
  return { items, nextPage: next(result, p, 25) };
}
async function sessionAnalysis(request, sessionId, p) {
  const reply = await request(
    '/session_analysis/call-session/' + sessionId + '?include_children=true&max_depth=5&expand=record',
  );
  const analysis = reply.data ?? reply,
    root = analysis.root;
  if (
    !root ||
    ![analysis.session_id, root.id, root.record?.id, root.record?.session_id, root.record?.uuid].includes(
      sessionId,
    )
  )
    throw absent();
  const items = [];
  function event(node, parentId) {
    items.push({
      id: node.id,
      parentId,
      product: node.event_name || node.product,
      ...pick(node.record, [
        'started_at',
        'answered_at',
        'finished_at',
        'created_at',
        'occurred_at',
        'record_type',
        'call_sec',
        'hangup_cause',
        'model',
        'duration_ms',
      ]),
    });
    for (const child of node.children || []) event(child, node.id);
  }
  event(root, null);
  return { items: items.slice((p - 1) * 25, p * 25), nextPage: p * 25 < items.length ? p + 1 : null };
}
async function sessionSources(request, sessionId, p, includeAnalysis) {
  return Promise.all([
    evidence('Telnyx call events', () => sessionEvents(request, sessionId, p)),
    ...(includeAnalysis
      ? [evidence('Telnyx session analysis', () => sessionAnalysis(request, sessionId, p))]
      : []),
    ...['call-control', 'sip-trunking'].map((type) =>
      evidence('Telnyx ' + type + ' CDR', () => detailRecords(request, type, { sessionId, page: p })),
    ),
  ]);
}
async function exactMdr(channel, messageId, openReader = messagingDetailReader) {
  const request = await openReader(channel);
  const type = channel === 'whatsapp' ? 'WHATSAPP' : 'SMS';
  const query = new URLSearchParams({
    'filter[record_type]': 'messaging',
    'filter[message_type]': type,
    'filter[id]': messageId,
    'page[size]': '25',
  });
  const result = await request('/detail_records?' + query);
  return {
    items: asRows(result.data)
      .filter((r) => (r.id === messageId || r.uuid === messageId) && r.message_type === type)
      .map(cdrView),
  };
}
function messageMatches(r, channel, id) {
  return (
    r?.id === id &&
    (channel === 'email' ||
      String(r.type || r.message_type || '').toUpperCase() === (channel === 'whatsapp' ? 'WHATSAPP' : 'SMS'))
  );
}
async function messageEvidence(db, work, request, p, mdrReader) {
  const ch = work.channel;
  const rows = (
    await db.query(
      'SELECT m.id,m.created_at,m.sender_role,c.provider_message_id,c.status' +
        (ch === 'email' ? '' : ',c.error_code') +
        ' FROM acd_messages m JOIN cc_' +
        ch +
        '_messages c ON c.message_id=m.id WHERE m.work_item_id=$1 ORDER BY m.seq LIMIT 11 OFFSET $2',
      [work.work_item_id, (p - 1) * 10],
    )
  ).rows;
  const local = dbPage(rows, p, 10);
  const remote = local.items.filter((r) => id.safeParse(r.provider_message_id).success);
  const batches = await Promise.all(
    remote.map(async (r) => ({
      messageId: r.provider_message_id,
      ...(await evidence('Telnyx ' + ch + ' message', async () => {
        const result = await request(
          (ch === 'email' ? '/email_messages/' : '/messages/') + r.provider_message_id,
        );
        const msg = result?.data;
        if (!messageMatches(msg, ch, r.provider_message_id)) throw absent();
        return {
          items: [
            {
              ...pick(msg, [
                'id',
                'status',
                'direction',
                'created_at',
                'sent_at',
                'completed_at',
                'delivery_status',
              ]),
              recipients: (Array.isArray(msg.to) ? msg.to : []).map((recipient) =>
                pick(recipient, ['status']),
              ),
              errors: (msg.errors || []).map((e) => safeToken(e.code)).filter(Boolean),
            },
          ],
        };
      })),
    })),
  );
  if (ch !== 'email') {
    const missing = batches.filter((b) => b.status === 'not_found');
    for (const entry of missing) {
      const key = entry.messageId;
      batches.push({
        messageId: key,
        ...(await evidence('Telnyx archived MDR', () => exactMdr(ch, key, mdrReader))),
      });
    }
  }
  if (ch === 'email')
    batches.push(
      await evidence('Email delivery receipts', async () =>
        dbPage(
          (
            await db.query(
              `SELECT d.message_id,d.kind,d.status,d.occurred_at
    FROM cc_email_deliveries d JOIN acd_messages m ON m.id=d.message_id WHERE m.work_item_id=$1 ORDER BY d.occurred_at,d.message_id,d.recipient_id LIMIT 26 OFFSET $2`,
              [work.work_item_id, (p - 1) * 25],
            )
          ).rows,
          p,
        ),
      ),
    );
  return [
    {
      source: 'Contact Center messages',
      status: local.items.length ? 'observed' : 'no_matching_records',
      ...local,
    },
    ...batches,
  ];
}

// Keep independent observations separate even when two providers report the same timestamp.
function timeline(sources, linked) {
  const events = [];
  const phases = [
    'started_at',
    'created_at',
    'occurred_at',
    'received_at',
    'answered_at',
    'bridged_at',
    'terminal_at',
    'processed_at',
    'sent_at',
    'completed_at',
    'finished_at',
    'ended_at',
  ];
  const groups = [
    ...sources,
    ...(linked?.details || []).flatMap((d) => d.sources.map((s) => ({ ...s, workItemId: d.workItemId }))),
  ];
  for (const source of groups)
    for (const item of source.items || []) {
      for (const phase of phases) {
        const t = item[phase];
        if (!t || !Number.isFinite(new Date(t).getTime())) continue;
        events.push({
          at: new Date(t).toISOString(),
          source: source.source,
          phase,
          workItemId: source.workItemId,
          ...pick(item, [
            'id',
            'event_id',
            'kind',
            'name',
            'type',
            'role',
            'seq',
            'agent_id',
            'agent',
            'queue_id',
            'queue',
            'state',
            'status',
            'outcome',
            'hangup_cause',
            'sip_invite_failure_status',
            'outcome_reason',
          ]),
        });
      }
    }
  events.sort((a, b) => a.at.localeCompare(b.at));
  return { events: events.slice(0, 160), omittedOnThisPage: Math.max(0, events.length - 160) };
}

export function investigationCommands(authz, scopeFor, db, services = {}) {
  if (!authz.can(history)) return {};
  const provider = services.voice || voiceRequest;
  const requests = {
    email: services.email || emailRequest,
    sms: services.sms || smsRequest,
    whatsapp: services.whatsapp || whatsappRequest,
  };
  async function canReadSessionAnalysis() {
    return authz.can('ai_insights:read') && visibleIds(await scopeFor('ai_insights:read')) === null;
  }
  async function channelEvidence(channel) {
    if (channel === 'voice') return true;
    const key = channel + '_admin:delivery.read';
    return authz.can(key) && visibleIds(await scopeFor(key)) === null;
  }
  async function aiReader(assistantId) {
    if (!authz.can('ai_assistants:read') || !authz.can('ai_insights:read')) throw denied();
    accessible(await scopeFor('ai_assistants:read'), assistantId);
    if (visibleIds(await scopeFor('ai_insights:read')) !== null) throw denied();
    return services.voice || assistantRequester(db, assistantId);
  }
  async function sessionAssistants(sessionId, p) {
    if (!authz.can('ai_assistants:read') || !authz.can('ai_insights:read')) return [];
    const assistants = await scopeFor('ai_assistants:read');
    if (visibleIds(await scopeFor('ai_insights:read')) !== null) return [];
    const allowed = visibleIds(assistants);
    if (allowed?.length === 0) return [];
    return Promise.all(
      ['call_session_id', 'telnyx_call_session_id'].map((field) =>
        evidence('AI conversations by ' + field, async () => {
          const query = new URLSearchParams({
            ['metadata->' + field]: 'eq.' + sessionId,
            'page[number]': String(p),
            'page[size]': '25',
          });
          const res = await provider('/ai/conversations?' + query);
          const items = asRows(res.data)
            .filter(
              (r) =>
                r.metadata?.[field] === sessionId &&
                r.metadata?.assistant_id &&
                (!allowed || allowed.includes(r.metadata.assistant_id)),
            )
            .map(aiView);
          return { items, nextPage: next(res, p, 25) };
        }),
      ),
    );
  }
  async function linkedRouting(scope, v, p, linkedWorkPage) {
    const linked = await linkedWork(db, scope, v, linkedWorkPage);
    // Include queue and answer evidence in the same response for ordinary handoffs.
    const details = await Promise.all(
      linked.items.slice(0, 3).map(async (w) => {
        const { parts } = await localTrace(db, scope, w.work_item_id, p);
        return {
          workItemId: w.work_item_id,
          sources: parts.filter((s) =>
            ['Routing segments', 'Agent offers', 'ACD events', 'AI handoff processing', 'Agent invitations to an AI assistant'].includes(s.source),
          ),
        };
      }),
    );
    return { ...linked, details, remainingWorkItemIds: linked.items.slice(3).map((w) => w.work_item_id) };
  }
  async function providerMessage(channel, messageId) {
    if (!(await channelEvidence(channel))) throw denied();
    const read = requests[channel],
      url = (channel === 'email' ? '/email_messages/' : '/messages/') + messageId;
    let r;
    try {
      r = (await read(url)).data;
    } catch (error) {
      if (error.status !== 404 || channel === 'email') throw error;
      const archive = await exactMdr(channel, messageId, services.messagingDetailReader);
      if (!archive.items.length) throw absent();
      const linked = await db.query(
        'SELECT DISTINCT m.work_item_id FROM cc_' +
          channel +
          '_messages c JOIN acd_messages m ON m.id=c.message_id WHERE c.provider_message_id=$1',
        [messageId],
      );
      return { source: 'Telnyx archived MDR', message: archive.items[0], linkedWork: linked.rows };
    }
    if (!messageMatches(r, channel, messageId)) throw absent();
    const work = (
      await db.query(
        'SELECT DISTINCT m.work_item_id FROM cc_' +
          channel +
          '_messages c JOIN acd_messages m ON m.id=c.message_id WHERE c.provider_message_id=$1',
        [messageId],
      )
    ).rows;
    return {
      message: pick(r, [
        'id',
        'status',
        'type',
        'direction',
        'created_at',
        'sent_at',
        'completed_at',
        'delivery_status',
      ]),
      delivery: (Array.isArray(r.to) ? r.to : []).map((t) => pick(t, ['status'])),
      errors: (r.errors || []).map((e) => safeToken(e.code)).filter(Boolean),
      linkedWork: work,
    };
  }
  async function requireInboxAccess() {
    if ((await scopeFor(history)).restricted || !(await channelEvidence('email')) ||
        visibleIds(await scopeFor('email_admin:read')) !== null) throw denied();
  }
  const tools = {
    search_interaction_evidence: {
      family: 'diagnostics',
      description:
        'Find voice, SMS, WhatsApp or email candidates by actual sender, recipient and half-open UTC interval (up to 31 days). For calls to an AI assistant use assistantId. Sources paginate independently. Open each relevant exact work item, conversation or session with trace_interaction.',
      schema: searchSchema,
      async run(a) {
        const scope = await scopeFor(history);
        if (a.assistantId) {
          if (scope.restricted) throw denied();
          const read = await aiReader(a.assistantId);
          return { sources: [await evidence('Telnyx AI conversations', () => aiSearch(read, db, scope, a))] };
        }
        const sources = [evidence('Contact Center interactions', () => localSearch(db, scope, a))];
        if (a.channel !== 'voice')
          sources.push(evidence('Contact Center message history', () => localMessageSearch(db, scope, a)));
        if (!scope.restricted && a.channel !== 'email' && (await channelEvidence(a.channel))) {
          for (const type of a.channel === 'voice' ? ['call-control', 'sip-trunking'] : ['messaging'])
            sources.push(
              evidence('Telnyx ' + type, async () =>
                detailRecords(
                  type === 'messaging'
                    ? services.detailRecords || (await messagingDetailReader(a.channel))
                    : provider,
                  type,
                  a,
                ),
              ),
            );
        }
        if (!scope.restricted) {
          if (a.channel === 'voice')
            sources.push(evidence('Contact Center voice webhook ingress', () => localAttempts(db, a, true)));
          if (authz.can('campaigns:read') && visibleIds(await scopeFor('campaigns:read')) === null)
            sources.push(evidence('Contact Center outbound attempts', () => localAttempts(db, a)));
        }
        return {
          sources: await Promise.all(sources),
          providerSearch: scope.restricted
            ? 'scope_limited'
            : a.channel === 'email'
              ? 'use_local_message_id'
              : 'see_sources',
        };
      },
    },
    ...(authz.can('email_admin:delivery.read') && authz.can('email_admin:read')
      ? {
          trace_latest_email: {
            family: 'diagnostics',
            description: 'Find the most recent inbound email from an exact sender across configured inboxes and Contact Center history. Omit dates to search all retained records. Returns admission, actual queues and receipts for that message, with coverage per inbox.',
            schema: z.strictObject({source:z.email(),from:time.optional(),to:time.optional()}).refine(a=>!a.from || !a.to || Date.parse(a.from)<Date.parse(a.to)),
            async run(args, context = {}) {
              await requireInboxAccess();
              const report = await latestEmail(db, requests.email, args, context);
              await requireInboxAccess();
              return report;
            },
          },
          search_email_inbox_evidence: {
            family: 'diagnostics',
            description:
              'Search Telnyx inbox history even if Contact Center never admitted the message. Use the configured Contact Center mailbox ID or provider inbox ID, exact sender or recipient, half-open time window and nextCursor.',
            schema: z
              .strictObject({
                inboxId: id,
                from: time,
                to: time,
                source: address.optional(),
                destination: address.optional(),
                cursor: z.string().min(1).max(2048).optional(),
              })
              .refine(
                (a) =>
                  Boolean(a.source || a.destination) &&
                  Date.parse(a.to) > Date.parse(a.from) &&
                  Date.parse(a.to) - Date.parse(a.from) <= 31 * 86400000,
              ),
            async run(a) {
              await requireInboxAccess();
              const {rows:[box]} = await db.query(
                'SELECT provider_inbox_id FROM cc_email_mailboxes WHERE id::text=$1 OR provider_inbox_id=$1', [a.inboxId]);
              if (!box?.provider_inbox_id) throw absent();
              const {messages, cursor:nextCursor} = await inboxEvidencePage(requests.email, box.provider_inbox_id, a.cursor);
              const items = messages.filter(m=>inEmailWindow(m,a)).map(m=>pick(m,['id','direction','received_at','created_at','status','thread_id']));
              if (nextCursor && nextCursor === a.cursor) throw Error('Repeated Telnyx cursor');
              return { source: 'Telnyx email inbox', items, nextCursor };
            },
          },
        }
      : {}),
    ...(['sms', 'whatsapp', 'email'].some((ch) => authz.can(ch + '_admin:delivery.read'))
      ? {
          trace_provider_message: {
            family: 'diagnostics',
            description:
              'Read the Telnyx SMS, WhatsApp or email message by exact provider message ID. Return its delivery state, error codes and linked Contact Center work IDs.',
            schema: z.strictObject({ channel: z.enum(['sms', 'whatsapp', 'email']), messageId: id }),
            async run(a) {
              if ((await scopeFor(history)).restricted) throw denied();
              return providerMessage(a.channel, a.messageId);
            },
          },
        }
      : {}),
    trace_interaction: {
      family: 'diagnostics',
      description:
        'Reconstruct one exact work item, Telnyx call session, or assistantId and conversationId. Distinguish an AI-to-agent handoff from an agent inviting AI into an ongoing call. Inspect queues, offers, answers, SIP failures, webhooks and delivery. Use page for evidence and linkedWorkPage for linked work. Report gaps explicitly.',
      schema: traceSchema,
      async run(a) {
        const scope = await scopeFor(history);
        if (a.workItemId) {
          const { work, parts } = await localTrace(db, scope, a.workItemId, a.page);
          if (!scope.restricted && work.channel === 'voice') {
            const legs = parts.find((s) => s.source === 'Voice legs')?.items || [];
            const sessions = [
              ...new Set(
                [work.provider_session_id, ...legs.map((l) => l.provider_session_id)].filter(
                  (s) => z.uuid().safeParse(s).success,
                ),
              ),
            ];
            for (const sessionId of sessions.slice(0, 4)) {
              const [carrier, assistants] = await Promise.all([
                sessionSources(provider, sessionId, a.page, await canReadSessionAnalysis()),
                sessionAssistants(sessionId, a.page),
              ]);
              parts.push(...[...carrier, ...assistants].map((s) => ({ ...s, sessionId })));
            }
            if (sessions.length > 4)
              parts.push({
                source: 'Additional sessions',
                status: 'follow_up',
                items: sessions.slice(4).map((sessionId) => ({ sessionId })),
              });
          }
          if (!scope.restricted && requests[work.channel] && (await channelEvidence(work.channel)))
            parts.push(
              ...(await messageEvidence(
                db,
                work,
                requests[work.channel],
                a.page,
                services.messagingDetailReader,
              )),
            );
          return {
            work,
            timeline: timeline(parts),
            sources: parts,
            providerScope: scope.restricted ? 'local_only' : 'account',
          };
        }
        if (scope.restricted) throw denied();
        if (a.callControlId) {
          const linked = await linkedRouting(scope, { callId: a.callControlId }, a.page, a.linkedWorkPage);
          const sources = [
            await evidence('Telnyx call control events', () =>
              sessionEvents(provider, null, a.page, a.callControlId),
            ),
          ];
          return {
            callControlId: a.callControlId,
            linkedWork: linked,
            sources,
            timeline: timeline(sources, linked),
          };
        }
        if (a.sessionId) {
          const [linked, carrier, assistants] = await Promise.all([
            linkedRouting(scope, a, a.page, a.linkedWorkPage),
            sessionSources(provider, a.sessionId, a.page, await canReadSessionAnalysis()),
            sessionAssistants(a.sessionId, a.page),
          ]);
          const sources = [...carrier, ...assistants];
          return { sessionId: a.sessionId, linkedWork: linked, sources, timeline: timeline(sources, linked) };
        }
        const read = await aiReader(a.assistantId),
          url = '/ai/conversations/' + a.conversationId;
        const result = await read(url),
          v = aiView(result.data ?? result);
        if (v.conversationId !== a.conversationId || v.assistantId !== a.assistantId) throw absent();
        const sources = await Promise.all([
          evidence('AI conversation webhooks', async () => {
            const logs = await read(url + '/webhook-logs?page[size]=25&page[number]=' + a.page);
            return {
              items: asRows(logs.data).map((l) =>
                pick(l, [
                  'id',
                  'event_type',
                  'created_at',
                  'duration_ms',
                  'status',
                  'status_code',
                  'response_status_code',
                ]),
              ),
              nextPage: next(logs, a.page, 25),
            };
          }),
          evidence('AI conversation turns', async () => {
            const msgs = await read(url + '/messages?page[size]=25&page[number]=' + a.page);
            return {
              items: asRows(msgs.data).map((m) => ({
                ...pick(m, ['id', 'role', 'created_at', 'sent_at']),
                ...pick(m.metadata, [
                  'end_user_perceived_latency_ms',
                  'llm_ttfb_ms',
                  'tts_ttfb_ms',
                  'stt_latency_ms',
                ]),
              })),
              nextPage: next(msgs, a.page, 25),
            };
          }),
        ]);
        if (z.uuid().safeParse(v.sessionId).success)
          sources.push(...(await sessionSources(read, v.sessionId, a.page, true)));
        else if (v.callId)
          sources.push(
            await evidence('Telnyx call control events', () => sessionEvents(read, null, a.page, v.callId)),
          );
        const linked = await linkedRouting(scope, v, a.page, a.linkedWorkPage);
        return { conversation: v, linkedWork: linked, sources, timeline: timeline(sources, linked) };
      },
    },
  };
  tools.trace_latest_voice_call = {
    family: 'diagnostics',
    description: 'Find the most recent voice call by its start in a half-open date interval for an exact phone number, then trace that specific work item or carrier session. Reports scope and missing sources.',
    schema: z.strictObject({source:address.optional(),destination:address.optional(),from:time,to:time})
      .refine(a=>searchSchema.safeParse({...a,channel:'voice'}).success),
    async run(args, context={}) {
      const scope=await scopeFor(history), candidates=new Map();
      const search={...args,channel:'voice'};
      const readers=[['Contact Center interactions',p=>localSearch(db,scope,{...search,page:p})]];
      if(!scope.restricted) for(const type of ['call-control','sip-trunking']){
        readers.push(['Telnyx '+type,p=>detailRecords(provider,type,{...search,page:p})]);
      }
      let progress=0;
      const sources=await Promise.all(readers.map(async ([source,read])=>{
        let pageNumber=1, matchedRecords=0;
        const seen=new Set();
        do {
          context.signal?.throwIfAborted();
          const page=await evidence(source,()=>read(pageNumber));
          if(!['observed','no_matching_records'].includes(page.status))return {source,status:page.status,httpStatus:page.httpStatus,matchedRecords};
          for(const row of page.items) {
            const session=row.provider_session_id || row.telnyx_session_id,work=row.work_item_id;
            const key=session || work;
            const at=row.started_at || row.created_at;
            if(!key || !Number.isFinite(Date.parse(at)) || !traceSchema.safeParse(work?{workItemId:work}:{sessionId:session}).success)continue;
            matchedRecords++;
            const prior=candidates.get(key);
            // Compare the first observed start of each call. A late child leg must not win over a newer call.
            candidates.set(key,{at:prior && Date.parse(prior.at)<=Date.parse(at)?prior.at:at,work:work || prior?.work,session});
          }
          if(page.nextPage && page.items.length){
            const key=page.items.map(r=>r.id || r.uuid || r.work_item_id).join('|');
            if(seen.has(key))return {source,status:'pagination_incomplete',matchedRecords};
            seen.add(key);
          }
          await context.onProgress?.(++progress);
          pageNumber=page.nextPage;
        }while(pageNumber && pageNumber<=10000);
        return {source,status:pageNumber?'pagination_incomplete':matchedRecords?'observed':'no_matching_records',matchedRecords};
      }));
      const latest=[...candidates.values()].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at) || String(a.session || a.work).localeCompare(String(b.session || b.work)))[0];
      const input=latest?.work?{workItemId:latest.work}:{sessionId:latest?.session};
      return {from:args.from,to:args.to,source:args.source,destination:args.destination,
        complete:sources.every(s=>['observed','no_matching_records'].includes(s.status)),sources,
        selectedAt:latest?.at || null,trace:latest?await tools.trace_interaction.run(traceSchema.parse(input)):null};
    }
  };
  return tools;
}
