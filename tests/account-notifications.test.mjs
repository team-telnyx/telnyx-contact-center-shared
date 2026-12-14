import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderNotification } from "../lib/email/notification-templates.mjs";
import { ensureNotificationInbox, submitNotification } from "../lib/email/notification-sender.mjs";
import { notificationAddress, isNotificationInbox } from "../lib/email-config.mjs";
import { emailAdminAction } from "../lib/email/admin.mjs";
import { submitStoredInvitation } from "../lib/email-notifications.js";

const host = "mail.example.test";
const from = "cc-notifications@" + host;
const baseUrl = "https://portal.example.test";
const token = "private-token";
const url = baseUrl + "/set-password/" + token;
const domain = { id: "domain-id", domain: host, status: "verified", usable_for_sending: true,
  usable_for_inbound: true, inbound: { enabled: true } };
const inbox = { id: "inbox-id", address: from, domain_id: domain.id, status: "active" };
const mailboxes = [{ address: "agents@" + host, domain_id: domain.id }];
const db = { query: async () => ({ rows: mailboxes }) };
const message = { to: "agent@example.test", fromName: "Customer", subject: "Invitation", text: "Welcome", html: "<b>Welcome</b>" };

function fixture({ registered = domain, existing = inbox, response = { id: "message-id", status: "queued" } } = {}) {
  const sent = [];
  let active = existing;
  const request = async (path, options = {}) => {
    if (path.startsWith("/email_domains?")) return { data: [registered] };
    if (path.startsWith("/email_inboxes?")) {
      if (!path.includes("page_cursor")) return { data: [], meta: { page_cursor: "another" } };
      return { data: active ? [active] : [] };
    }
    if (path === "/email_inboxes/" + inbox.id) return { data: active };
    assert.equal(options.method, "POST");
    assert.match(options.idempotencyKey, /^[a-f0-9]{64}$/);
    sent.push({ path, ...options });
    if (path === "/email_inboxes") {
      active = inbox;
      return { data: { id: inbox.id } };
    }
    assert.equal(path, "/email_messages");
    return { data: response };
  };
  return { request, sent };
}

test("notification sender provisions once, reads back and finds an active inbox across pages", async () => {
  const { request, sent } = fixture({ existing: null });
  assert.equal(await ensureNotificationInbox(db, request, ""), from);
  assert.equal(await ensureNotificationInbox(db, request, ""), from);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { username: "cc-notifications", domain_id: domain.id });
  assert.ok(isNotificationInbox(inbox));
  assert.equal(notificationAddress([], host), from);
  const multiple = [...mailboxes, { address: "sales@other.test" }];
  assert.equal(notificationAddress(multiple, ""), null);
  assert.equal(notificationAddress(multiple, host), from);
  await assert.rejects(ensureNotificationInbox({ query: async () => ({ rows: multiple }) }, request, ""), { reason: "ambiguous_mail_domain" });
});

test("inbox creation reconciles a lost response and refuses queue collisions, paused inboxes and wrong domains", async () => {
  const { request } = fixture({ existing: null });
  assert.equal(await ensureNotificationInbox(db, async (path, options) => {
    const result = await request(path, options);
    if (path === "/email_inboxes") throw Error("timeout");
    return result;
  }, ""), from);
  for (const registered of [{ ...domain, status: "failed" }, { ...domain, usable_for_sending: false }, { ...domain, domain: "other.test" }]) {
    await assert.rejects(ensureNotificationInbox(db, fixture({ registered }).request, ""), { reason: "domain_not_ready" });
  }
  for (const existing of [{ ...inbox, status: "paused" }, { ...inbox, domain_id: "outside" }]) {
    await assert.rejects(ensureNotificationInbox(db, fixture({ existing }).request, ""), { reason: "inbox_not_ready" });
  }
  await assert.rejects(ensureNotificationInbox({ query: async () => ({ rows: [inbox] }) }, request, ""), { reason: "sender_mapped_to_queue" });
  await assert.rejects(emailAdminAction(db, { action: "save_mailbox", inboxId: inbox.id }, "admin", { request }), /reserved/);
});

test("Telnyx account mail is single-recipient, untracked and carries both body formats and inline images", async t => {
  const previous = process.env.CC_MAIL_DOMAIN;
  process.env.CC_MAIL_DOMAIN = host;
  t.after(() => { if (previous === undefined) delete process.env.CC_MAIL_DOMAIN; else process.env.CC_MAIL_DOMAIN = previous; });
  const { request, sent } = fixture();
  const rendered = await renderNotification({ kind: "invite", name: "Example", baseUrl, url });
  const result = await submitNotification(db, { ...rendered, to: message.to }, request);
  assert.deepEqual(result, { success: true, messageId: "message-id" });
  const [{ body }] = sent;
  assert.equal(body.from, from);
  assert.deepEqual(body.to, [message.to]);
  assert.deepEqual(body.tracking_settings, { open_tracking: false, click_tracking: false });
  assert.ok(body.html_body.includes(url) && body.text_body.includes(url));
  assert.equal(body.attachments.length, 2);
  for (const file of body.attachments) {
    assert.equal(file.disposition, "inline");
    assert.ok(body.html_body.includes("cid:" + file.content_id));
    assert.equal(Buffer.from(file.content, "base64").subarray(1, 4).toString(), "PNG");
  }
  await assert.rejects(submitNotification(db, { ...message, to: "a@example.test,b@example.test" }, request));
  for (const response of [{}, { id: "x", status: "rejected" }, { id: "x", status: "sandbox" }]) {
    await assert.rejects(submitNotification(db, message, fixture({ response }).request), { reason: "message_not_accepted" });
  }
});

test("all five responsive templates escape names, use customer branding and retain the correct expiration", async () => {
  const png = await readFile(new URL("../public/auth_brand_logo.png", import.meta.url));
  const uri = "data:image/png;base64," + png.toString("base64");
  const settings = { brand_name: "Test & Co", brand_logo_uri: uri, theme_colors_hex: { light: { "brand-primary": "#234567" } } };
  for (const [kind, expiry] of Object.entries({ invite: "7 days", activate: "24 hours", reset: "1 hour", visitorActivate: "24 hours", visitor: "2030" })) {
    const rendered = await renderNotification({ kind, settings, name: "A <b>B</b>", baseUrl, url,
      visitor: kind === "visitor" ? { expires_at: "2030-01-01", qr_code_data_url: uri } : null });
    assert.ok(rendered.subject.includes("Test & Co"));
    assert.match(rendered.html, /Test &amp; Co/);
    assert.ok(rendered.html.includes(expiry) && rendered.text.includes(expiry));
    assert.match(rendered.html, /#234567/);
    assert.match(rendered.html, /A &lt;b&gt;B/);
    assert.match(rendered.html, /cid:brand.png/);
    assert.doesNotMatch(rendered.html, /<img[^>]+src="https?:/);
    assert.equal(rendered.html.includes("cid:mobile-setup-qr.png"), ["invite", "activate"].includes(kind));
    assert.equal(rendered.html.includes("cid:demo-qr.png"), kind === "visitor");
  }
  const fallback = await renderNotification({ kind: "reset", url, settings: { brand_name: "Co", brand_logo_uri: "http://localhost",
    theme_colors_hex: { light: { "brand-primary": "red;display:none" } } } });
  assert.doesNotMatch(fallback.html, /http:\/\/localhost|red;display|cid:brand/);
  await assert.rejects(renderNotification({ kind: "reset", url: "javascript:alert(1)" }));
});

test("failed invitation restores only the matching token without changing a newer invitation", async t => {
  const original = process.env.APP_BASE_URL;
  process.env.APP_BASE_URL = "invalid";
  t.after(() => { if (original === undefined) delete process.env.APP_BASE_URL; else process.env.APP_BASE_URL = original; });
  const user = { id: "example", invite_token: "older", invite_status: "pending" };
  let update;
  assert.equal(await submitStoredInvitation({ query: async (...args) => { update = args; } }, user, token), false);
  assert.match(update[0], /WHERE id=\$1 AND invite_token=\$2/);
  assert.deepEqual(update[1], [user.id, token, "older", null, null, "pending"]);
});
