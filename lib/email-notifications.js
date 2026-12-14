import { getPostgresPool } from "./postgres.mjs";
import { resolveMobileAppBaseUrl } from "./mobile-app-setup.mjs";
import { adminRuntimeLogger, runtimePayload } from "./runtime-logging.mjs";
import { renderNotification } from "./email/notification-templates.mjs";
import { submitNotification } from "./email/notification-sender.mjs";

export function getBaseUrl() {
  return resolveMobileAppBaseUrl(process.env);
}

export async function notify(kind, to, name, { path="/signin", code, inviteUrl, visitor, origin } = {}) {
  try {
    const baseUrl = origin ? resolveMobileAppBaseUrl({ APP_BASE_URL: origin }) : getBaseUrl();
    const url = inviteUrl || baseUrl + path;
    if (new URL(url).origin !== baseUrl) throw new Error("Invalid notification origin");
    const db = getPostgresPool();
    const settings = (await db.query(`SELECT brand_name, brand_logo_uri, sidebar_logo_uri, theme_colors_hex
      FROM app_settings WHERE id='default'`)).rows[0];
    const message = await renderNotification({
      kind, code, settings, name, url, baseUrl, visitor, installUrl: process.env.MOBILE_APP_INSTALL_URL,
    });
    return await submitNotification(db, { ...message, to });
  } catch (error) {
    // Provider errors can echo the request, including reset tokens and QR data.
    adminRuntimeLogger.error("email_delivery_failed", runtimePayload({
      operation: "telnyx_email_send", status: error.status, reason: error.reason || "notification_failed",
    }));
    return { success: false, error: "Could not send account email. Check the Telnyx Email configuration." };
  }
}

export function sendUserInviteEmail(user, inviteUrl) {
  return notify("invite", user.username || user.email, user.first_name, { inviteUrl });
}

export function sendPasswordResetEmail(email, userName, resetToken) {
  return notify("reset", email, userName, { path: "/reset-password/" + encodeURIComponent(resetToken) });
}

export function sendActivationEmail(email, userName, activationToken) {
  return notify("activate", email, userName, { path: "/activate/" + encodeURIComponent(activationToken) });
}

export function sendVisitorActivationEmail(email, visitorName, activationToken) {
  return notify("visitorActivate", email, visitorName, { path: "/demo/activate/" + encodeURIComponent(activationToken) });
}

export function sendVisitorRegistrationEmail(email, visitor, baseUrl) {
  return notify("visitor", email, [visitor.first_name, visitor.last_name].filter(Boolean).join(" "), {
    visitor, path: "/demo/" + encodeURIComponent(visitor.unique_id), origin: baseUrl,
  });
}

// A failed submission must not look like a sent invitation in the Users panel.
// Only undo our own token. A newer invitation or a completed setup wins the race.
export async function submitStoredInvitation(db, user, token) {
  let result;
  try {
    result = await sendUserInviteEmail(user, getBaseUrl() + "/set-password/" + token);
  } catch {
    result = { success: false };
  }
  if (!result.success) {
    await db.query(`UPDATE users SET invite_token=$3, invite_token_expires=$4, invite_sent_at=$5,
      invite_status=$6, updated_at=now() WHERE id=$1 AND invite_token=$2`,
      [user.id, token, user.invite_token || null, user.invite_token_expires || null,
        user.invite_sent_at || null, user.invite_status || "none"]);
  }
  return result.success;
}
