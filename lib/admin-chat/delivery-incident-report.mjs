import { mapBatches, pages } from './incident-cohorts.mjs';
import { messagingDetailReader } from './interaction-evidence.mjs';
import { emailRequest } from '../email/provider.mjs';
import { smsRequest } from '../sms/provider.mjs';
import { whatsappRequest } from '../whatsapp/provider.mjs';

const delivered = (v) => ['delivered', 'read', 'opened', 'clicked'].includes(v);
const failed = (v) =>
  [
    'delivery_failed',
    'sending_failed',
    'failed',
    'bounced',
    'bounce',
    'suppressed',
    'rejected',
    'connection_timeout',
    'deferred_failed',
    'hard_bounce',
    'soft_bounce',
    'smtp_error',
    'dropped',
    'expired',
    'gw_reject',
    'injection_timeout',
  ].includes(v);
async function recipients(read, id, ctx) {
  const values = new Map(),
    seen = new Set();
  let cursor;
  do {
    ctx.signal?.throwIfAborted();
    const params = new URLSearchParams({ page_size: '100', ...(cursor ? { page_cursor: cursor } : {}) });
    const result = await read('/email_messages/' + encodeURIComponent(id) + '/recipients?' + params);
    if (!Array.isArray(result.data)) throw Error('Invalid email recipient list');
    for (const r of result.data) {
      const key = r.id || r.recipient_id;
      if (!key || !r.status) throw Error('Invalid email recipient');
      values.set(key, { id: key, status: r.status });
    }
    cursor = result.meta?.page_cursor || result.meta?.next_cursor;
    if (cursor && seen.has(cursor)) throw Error('Repeated email recipient cursor');
    seen.add(cursor);
  } while (cursor);
  return [...values.values()];
}
export async function deliveryIncidentReport(db, a, services = {}, ctx = {}) {
  const ch = a.channel,
    email = ch === 'email',
    params = [a.from, a.to];
  const local = (
    await db.query(
      `SELECT c.provider_message_id,c.message_id,c.status FROM cc_${ch}_messages c JOIN acd_messages m ON m.id=c.message_id
    WHERE m.created_at >= $1 AND m.created_at < $2 AND ${email ? "m.sender_role='agent'" : "c.direction='outbound'"} ORDER BY m.created_at,c.message_id`,
      params,
    )
  ).rows;
  const callback = (
    await db.query(
      `SELECT count(*)::int AS events,count(*) FILTER(WHERE status='dead')::int AS dead,
    count(*) FILTER(WHERE processed_at IS NULL AND status NOT IN ('dead','ignored'))::int AS outstanding,
    EXTRACT(EPOCH FROM (now()-min(received_at) FILTER(WHERE processed_at IS NULL AND status NOT IN ('dead','ignored'))))*1000 AS oldest_outstanding_ms,
    percentile_disc(.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (received_at-occurred_at))*1000) FILTER(WHERE received_at >= occurred_at) AS p50_ms,
    percentile_disc(.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (received_at-occurred_at))*1000) FILTER(WHERE received_at >= occurred_at) AS p95_ms,
    count(*) FILTER(WHERE received_at >= occurred_at)::int AS measured FROM acd_webhook_events
    WHERE provider=$3 AND received_at >= $1 AND received_at < $2`,
      [...params, 'telnyx-' + ch],
    )
  ).rows[0];
  const findings = [],
    archive = new Map(),
    known = new Set(local.map((r) => r.provider_message_id).filter(Boolean));
  const add = (kind, r, providerStatus, recipientId) =>
    findings.push({
      kind,
      messageId: r.message_id,
      providerId: r.provider_message_id,
      localStatus: r.status,
      providerStatus,
      recipientId,
    });
  let unmatchedOtherSenders = 0,
    providerReceipts = 0;
  if (!email) {
    const numbers = new Set(
      (await db.query('SELECT phone_number FROM cc_' + ch + '_numbers')).rows.map((n) =>
        n.phone_number.replace(/^\+/, ''),
      ),
    );
    const read = await (services.mdr || messagingDetailReader)(ch);
    const type = ch === 'sms' ? 'SMS' : 'WHATSAPP';
    for await (const batch of pages(
      read,
      '/detail_records',
      {
        'filter[record_type]': 'messaging',
        'filter[message_type]': type,
        'filter[created_at][gte]': a.from,
        'filter[created_at][lt]': a.to,
        sort: 'created_at',
      },
      ctx,
    )) {
      for (const row of batch) {
        const at = Date.parse(row.created_at),
          id = row.id || row.uuid;
        if (
          !id ||
          row.message_type !== type ||
          !(at >= Date.parse(a.from) && at < Date.parse(a.to)) ||
          !['outbound', 'outgoing'].includes(String(row.direction).toLowerCase())
        )
          continue;
        if (!archive.has(id))
          archive.set(id, {
            status: row.status || row.delivery_status,
            managed: numbers.has(String(row.cli).replace(/^\+/, '')),
          });
      }
    }
    for (const [id, p] of archive) {
      if (known.has(id) || !delivered(p.status)) continue;
      if (!p.managed) {
        unmatchedOtherSenders++;
        continue;
      }
      // A late MDR can belong to a work item outside this report's submission window.
      const linked = await db.query(
        'SELECT status,message_id,provider_message_id FROM cc_' +
          ch +
          '_messages WHERE provider_message_id=$1',
        [id],
      );
      if (!linked.rows.length)
        add('delivered_for_managed_sender_without_local_message', { provider_message_id: id }, p.status);
      else
        for (const r of linked.rows)
          if (!delivered(r.status)) add('provider_delivered_local_not_delivered', r, p.status);
    }
  }
  const read = services[ch] || (email ? emailRequest : ch === 'sms' ? smsRequest : whatsappRequest);
  const localRecipients = email
    ? (
        await db.query(
          `SELECT d.message_id,d.recipient_id,d.status FROM cc_email_deliveries d JOIN acd_messages m ON m.id=d.message_id WHERE m.created_at >= $1 AND m.created_at < $2 AND m.sender_role='agent'`,
          params,
        )
      ).rows
    : [];
  const rec = new Map(localRecipients.map((r) => [r.message_id + '/' + r.recipient_id, r.status]));
  await mapBatches(
    local,
    async (r) => {
      if (!r.provider_message_id) {
        add('local_send_without_provider_id', r);
        return;
      }
      let states;
      try {
        if (email) states = await recipients(read, r.provider_message_id, ctx);
        else if (archive.get(r.provider_message_id)?.status)
          states = [{ status: archive.get(r.provider_message_id).status }];
        else {
          const obj = (await read('/messages/' + encodeURIComponent(r.provider_message_id))).data;
          if (
            obj?.id !== r.provider_message_id ||
            String(obj.type).toUpperCase() !== (ch === 'sms' ? 'SMS' : 'WHATSAPP')
          )
            throw Error('Provider message identity mismatch');
          states = (Array.isArray(obj.to) ? obj.to : []).filter((v) => v.status);
        }
      } catch (error) {
        if (error.status !== 404) throw error;
        add('provider_record_not_found', r);
        return;
      }
      if (!states.length) {
        add('no_recipient_receipt', r);
        return;
      }
      for (const p of states) {
        providerReceipts++;
        const localStatus = email ? rec.get(r.message_id + '/' + p.id) : r.status;
        if (failed(p.status))
          add(
            email ? 'failed_email_recipient' : 'provider_delivery_failed',
            { ...r, status: localStatus },
            p.status,
            p.id,
          );
        if (delivered(p.status) && !delivered(localStatus))
          add('provider_delivered_local_not_delivered', { ...r, status: localStatus }, p.status, p.id);
        if (delivered(localStatus) && !delivered(p.status))
          add(
            'local_delivered_without_matching_provider_receipt',
            { ...r, status: localStatus },
            p.status,
            p.id,
          );
      }
    },
    ctx,
  );
  findings.sort(
    (x, y) =>
      String(x.messageId || x.providerId).localeCompare(String(y.messageId || y.providerId)) ||
      x.kind.localeCompare(y.kind) ||
      String(x.recipientId).localeCompare(String(y.recipientId)),
  );
  const offset = a.offset || 0;
  return {
    channel: ch,
    from: a.from,
    to: a.to,
    localOutboundMessages: local.length,
    providerReceiptsCompared: providerReceipts,
    providerOutboundMdrs: email ? null : archive.size,
    unattributedDeliveredMdrs: unmatchedOtherSenders,
    webhookIngress: {
      events: callback.events,
      dead: callback.dead,
      outstandingNow: callback.outstanding,
      oldestOutstandingMs:
        callback.oldest_outstanding_ms == null ? null : Number(callback.oldest_outstanding_ms),
      callbackLag: {
        samples: callback.measured,
        p50Ms: callback.p50_ms == null ? null : Number(callback.p50_ms),
        p95Ms: callback.p95_ms == null ? null : Number(callback.p95_ms),
      },
    },
    coverage: email
      ? 'Local outbound submissions and exact provider recipient records. Each recipient is compared independently.'
      : 'Local outbound submissions and Telnyx MDR. Unmatched provider deliveries are attributed only to numbers configured in Contact Center.',
    counts: Object.fromEntries([...Map.groupBy(findings, (r) => r.kind)].map(([k, rs]) => [k, rs.length])),
    findings: findings.slice(offset, offset + 25),
    nextOffset: offset + 25 < findings.length ? offset + 25 : null,
  };
}
