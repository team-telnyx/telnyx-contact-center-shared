import { createHash } from "node:crypto";
import { notificationAddress, notificationUsername } from "../email-config.mjs";
import { listEmailDomains, normalizeEmailDomain } from "./domains.mjs";
import { emailConfig, emailId, emailRequest } from "./provider.mjs";
import { address } from "./policy.mjs";

function unavailable(reason) {
  return Object.assign(new Error("Account notification email is unavailable."), { status: 503, reason });
}

async function findInbox(request, sender) {
  const query = new URLSearchParams({ page_size: "100" });
  const seen = new Set();
  for (let page = 0; page < 100; page++) {
    const { data, meta } = await request("/email_inboxes?" + query);
    if (!Array.isArray(data)) throw unavailable("invalid_inbox_inventory");
    const inbox = data.find(item => item.address?.toLowerCase() === sender);
    if (inbox) return inbox;
    const cursor = meta?.page_cursor || meta?.next_cursor;
    if (!cursor) return null;
    if (seen.has(cursor)) break;
    seen.add(cursor);
    query.set("page_cursor", cursor);
  }
  throw unavailable("incomplete_inbox_inventory");
}

export async function ensureNotificationInbox(db, request = emailRequest, domain = emailConfig().domain) {
  const { rows } = await db.query("SELECT address,domain_id FROM cc_email_mailboxes");
  const sender = notificationAddress(rows, domain && normalizeEmailDomain(domain));
  if (!sender) throw unavailable(rows.length ? "ambiguous_mail_domain" : "missing_mail_domain");
  if (rows.some(row => row.address.toLowerCase() === sender)) throw unavailable("sender_mapped_to_queue");
  const host = sender.split("@")[1];
  const registered = (await listEmailDomains(request)).find(item => (item.domain || item.name)?.toLowerCase() === host);
  if (!registered?.id || registered.status !== "verified" || registered.usable_for_sending !== true ||
      registered.usable_for_inbound !== true || registered.inbound?.enabled !== true) {
    throw unavailable("domain_not_ready");
  }
  if (rows.some(row => row.address.toLowerCase().endsWith("@" + host) && row.domain_id !== registered.id)) {
    throw unavailable("mail_domain_mismatch");
  }
  let inbox = await findInbox(request, sender);
  if (!inbox) {
    try {
      const result = await request("/email_inboxes", {
        method: "POST", body: { username: notificationUsername, domain_id: registered.id },
        idempotencyKey: createHash("sha256").update(registered.id + ":" + sender).digest("hex"),
      });
      if (!result.data?.id) throw unavailable("missing_inbox_id");
      inbox = (await request("/email_inboxes/" + emailId(result.data.id))).data;
    } catch (error) {
      // A concurrent first send or a lost create response may have created the same address.
      inbox = await findInbox(request, sender);
      if (!inbox) throw error;
    }
  }
  if (!inbox?.id || inbox.address?.toLowerCase() !== sender ||
      inbox.domain_id !== registered.id || inbox.status !== "active") throw unavailable("inbox_not_ready");
  return sender;
}

export async function resolveSender(db, config, request=emailRequest) {
  if(config?.mode==='disabled')throw unavailable('notifications_disabled');
  if(config?.mode!=='custom')return ensureNotificationInbox(db,request);
  const from=address(config.from);
  const host=from.split('@')[1];
  const registered=(await listEmailDomains(request)).find(d=>d.id===config.domainId && (d.domain||d.name)?.toLowerCase()===host);
  if(!registered||registered.type==='shared'||registered.status!=='verified'||!registered.usable_for_sending)throw unavailable('domain_not_ready');
  if((await db.query('SELECT 1 FROM cc_email_mailboxes WHERE lower(address)=$1',[from])).rowCount)throw unavailable('sender_mapped_to_queue');
  return from;
}

export async function submitNotification(db, { to, subject, html, text, fromName, attachments = [] }, request = emailRequest) {
  const recipient = address(to);
  if (!subject || /[\r\n]/.test(subject + fromName) || !html) throw unavailable("invalid_notification");
  const config=(await db.query("SELECT security->'sender' AS sender FROM cc_mfa_policy WHERE singleton")).rows[0]?.sender;
  const from = await resolveSender(db, config, request);
  if(config?.mode==='custom')fromName=config.name||fromName;
  const body = {
    from, ...(config?.replyTo?{reply_to:address(config.replyTo)}:{}), from_name: fromName, to: [recipient], subject, html_body: html, text_body: text,
    tracking_settings: { open_tracking: false, click_tracking: false },
    tags: ["cc-account-notification"],
    attachments: attachments.map(file => ({
      disposition: "inline", content_id: file.contentId, filename: file.filename,
      content_type: file.contentType, content: file.data.toString("base64"),
    })),
  };
  const idempotencyKey = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const result = await request("/email_messages", { method: "POST", body, idempotencyKey });
  if (!result?.data?.id || !["queued", "sending", "sent", "delivered"].includes(result.data.status)) {
    throw unavailable("message_not_accepted");
  }
  return { success: true, messageId: result.data.id };
}
