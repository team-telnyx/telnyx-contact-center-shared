import { setTimeout as sleep } from 'node:timers/promises';
import { address } from '../email/policy.mjs';
import { emailId } from '../email/provider.mjs';

export async function inboxEvidencePage(read, inboxId, cursor, signal) {
  const params = new URLSearchParams({ 'page[size]': '50' });
  if (cursor) params.set('page[after]', cursor);
  const path = '/email_inboxes/' + emailId(inboxId) + '/messages?' + params;
  let result;
  for (let n = 0; ; n++) {
    signal?.throwIfAborted();
    try {
      result = await read(path);
      break;
    } catch (e) {
      if (n >= 2 || e.status !== 429) throw e;
      await sleep(500 * 2 ** n, undefined, { signal });
    }
  }
  if (!Array.isArray(result.data)) throw Error('Invalid email inbox page');
  return { messages: result.data, cursor: result.meta?.page_cursor || result.meta?.next_cursor || null };
}
const mailboxAddress = (v) =>
  String(v?.email || v?.address || (typeof v === 'string' ? v : ''))
    .trim()
    .toLowerCase();
export function inEmailWindow(message, a) {
  const at = message.received_at || message.created_at;
  const recipients = Array.isArray(message.to) ? message.to : [message.to];
  return (
    Number.isFinite(Date.parse(at)) &&
    (!a.from || Date.parse(at) >= Date.parse(a.from)) &&
    (!a.to || Date.parse(at) < Date.parse(a.to)) &&
    (!a.source || mailboxAddress(message.from) === mailboxAddress(a.source)) &&
    (!a.destination || recipients.some((v) => mailboxAddress(v) === mailboxAddress(a.destination)))
  );
}
export async function latestEmail(db, read, args, context = {}) {
  const { signal, onProgress } = context;
  let progress = 0;
  const source = address(args.source);
  const boxes = (await db.query('SELECT id,provider_inbox_id,address FROM cc_email_mailboxes ORDER BY id'))
    .rows;
  const values = [source, args.from || null, args.to || null];
  const local = (
    await db.query(
      `SELECT c.provider_message_id,m.work_item_id,c.message_id,b.provider_inbox_id,b.address,c.status,
      r.processed_at AS admitted_at,
      COALESCE(r.received_at,m.created_at) AS at
    FROM cc_email_messages c JOIN acd_messages m ON m.id=c.message_id JOIN cc_email_mailboxes b ON b.id=c.mailbox_id
    LEFT JOIN cc_email_received r ON r.mailbox_id=c.mailbox_id AND r.provider_message_id=c.provider_message_id
    WHERE m.sender_role='customer' AND lower(COALESCE(c.envelope#>>'{from,email}',c.envelope->>'from'))=$1
    AND ($2::timestamptz IS NULL OR COALESCE(r.received_at,m.created_at)>=$2)
    AND ($3::timestamptz IS NULL OR COALESCE(r.received_at,m.created_at)<$3)
    ORDER BY at DESC,c.message_id LIMIT 1`,
      values,
    )
  ).rows[0];
  let latest = local
    ? {
        providerId: local.provider_message_id,
        at: new Date(local.at).toISOString(),
        inboxId: local.provider_inbox_id,
        mailbox: local.address,
      }
    : null;
  const sources = [];
  for (const b of boxes) {
    const seen = new Set();
    let cursor = null,
      pagesRead = 0;
    try {
      do {
        const page = await inboxEvidencePage(read, b.provider_inbox_id, cursor, signal);
        pagesRead++;
        await onProgress?.(++progress);
        for (const m of page.messages) {
          if (!m.id || m.direction === 'outbound' || m.labels?.includes('deleted') || !inEmailWindow(m, args))
            continue;
          const at = m.received_at || m.created_at;
          if (!latest || Date.parse(at) > Date.parse(latest.at))
            latest = { providerId: m.id, at, inboxId: b.provider_inbox_id, mailbox: b.address };
        }
        cursor = page.cursor;
        if (cursor && seen.has(cursor)) throw Error('Repeated inbox cursor');
        seen.add(cursor);
      } while (cursor);
      sources.push({ mailbox: b.address, status: 'searched', pagesRead });
    } catch (e) {
      signal?.throwIfAborted();
      sources.push({
        mailbox: b.address,
        status: e.status === 404 ? 'not_found' : e.status === 429 ? 'rate_limited' : 'unavailable',
        httpStatus: e.status || null,
        pagesRead,
      });
    }
  }
  const complete = sources.every((s) => s.status === 'searched');
  if (!latest) return { source, from: args.from, to: args.to, complete, sources, latest: null };
  const match =
    local && local.provider_message_id === latest.providerId && local.provider_inbox_id === latest.inboxId
      ? local
      : (
          await db.query(
            `SELECT c.message_id,m.work_item_id,c.status,r.processed_at AS admitted_at FROM cc_email_messages c JOIN acd_messages m ON m.id=c.message_id JOIN cc_email_mailboxes b ON b.id=c.mailbox_id LEFT JOIN cc_email_received r ON r.mailbox_id=b.id AND r.provider_message_id=c.provider_message_id WHERE b.provider_inbox_id=$1 AND c.provider_message_id=$2`,
            [latest.inboxId, latest.providerId],
          )
        ).rows[0];
  const queuePath = match
    ? (
        await db.query(
          `SELECT s.seq,q.name AS queue,s.kind,s.started_at,s.answered_at,s.outcome,coalesce(nullif(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username) AS agent FROM acd_segments s LEFT JOIN cc_queues q ON q.id=s.queue_id LEFT JOIN users u ON u.id=s.agent_id WHERE s.work_item_id=$1 ORDER BY s.seq`,
          [match.work_item_id],
        )
      ).rows
    : [];
  const receipts = match
    ? (
        await db.query(
          'SELECT kind,status,occurred_at FROM cc_email_deliveries WHERE message_id=$1 ORDER BY occurred_at,recipient_id',
          [match.message_id],
        )
      ).rows
    : [];
  return {
    source,
    from: args.from,
    to: args.to,
    complete,
    sources,
    latest: {
      ...latest,
      workItemId: match?.work_item_id || null,
      localStatus: match?.status || null,
      admittedAt: match?.admitted_at || null,
      queuePath,
      receipts,
    },
  };
}
