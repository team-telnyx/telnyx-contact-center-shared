import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual, pbkdf2 } from "node:crypto";
import { promisify } from "node:util";
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_MINIMUM } from "./password-limits.mjs";
import { z } from "zod";
import { phoneChannels, enabledChannels } from "../mfa/channels.mjs";
import { MfaError, allowedPhone } from "../mfa/verify.mjs";
import { emailConfig, emailRequest } from "../email/provider.mjs";
import { configuredEmailDomains, listEmailDomains } from "../email/domains.mjs";
import { resolveSender } from "../email/notification-sender.mjs";
import { notificationAddress } from "../email-config.mjs";
import { notify } from "../email-notifications.js";

export function check(value, message = "Invalid or expired request.", status = 400) {
  if (!value) throw new MfaError(message, status);
}
export async function checkMobile(db, phone, owner = null, reserve = false) {
  if (!phone) return;
  if (reserve)
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended(cc_mobile_key($1), 617))", [phone]);
  const { rows } = await db.query("SELECT cc_mobile_available(cc_mobile_key($1), $2) AS available", [
    phone,
    owner,
  ]);
  if (
    !rows[0].available ||
    (!owner &&
      (
        await db.query(
          `SELECT 1 FROM cc_registration_requests WHERE state='approval' AND expires>now()
       AND cc_mobile_key(mobile)=cc_mobile_key($1) LIMIT 1`,
          [phone],
        )
      ).rowCount)
  ) {
    throw new MfaError(
      "This mobile number cannot be used. Choose another number or contact your administrator.",
      409,
    );
  }
}
const channels = z.array(z.enum(phoneChannels)).max(3).default([]);
const minimumLength = z.number().int().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_MINIMUM).default(MIN_PASSWORD_LENGTH);
export const policySchema = z.object({
  mode: z.enum(["admin", "approval", "automatic"]).default("admin"),
  verifyEmail: z.enum(["otp", "link", "off"]).default("otp"),
  verifyMobile: z.boolean().default(false),
  registration: channels,
  activation: channels,
  recovery: channels,
  google: z.boolean().default(true),
  googleSignup: z.boolean().default(false),
  workspace: z.boolean().default(false),
  sender: z
    .object({
      mode: z.enum(["legacy", "custom", "disabled"]).default("legacy"),
      domainId: z.string().max(120).optional(),
      from: z.string().max(254).optional(),
      name: z
        .string()
        .regex(/^[^\r\n]{0,80}$/)
        .optional(),
      replyTo: z.union([z.literal(""), z.string().email()]).optional(),
    })
    .default({ mode: "legacy" }),
  exemptAgents: z.boolean().default(false),
  recoveryCodes: z.boolean().default(true),
  emailReset: z.boolean().default(true),
  minLength: minimumLength,
  mfaLength: minimumLength,
  complexity: z.boolean().default(false),
  history: z.number().int().min(0).max(5).default(3),
  grantHours: z.number().int().min(1).max(24).default(24),
});
export const options = (p) => policySchema.parse(p.security || {});
export const privileged = (u) => (u.roles || []).some((r) => r !== "agent");
export function needsMfa(p, u) {
  return !!(p.totp || p.email || enabledChannels(p).length) && (!p.security?.exemptAgents || privileged(u));
}
export function readyForMfa(p, u) {
  return (
    !needsMfa(p, u) ||
    p.totp ||
    !!(enabledChannels(p).length && allowedPhone(u.mobile, p.countries)) ||
    !!(p.email && !privileged(u) && u.email_verified_at)
  );
}
export async function sendingDomains(db) {
  if (!emailConfig().apiKey) return [];
  const names = await configuredEmailDomains(db);
  if (!names.length) return [];
  return (await listEmailDomains(emailRequest))
    .filter(
      (d) =>
        d.type !== "shared" &&
        names.includes(d.domain || d.name) &&
        d.status === "verified" &&
        d.usable_for_sending === true,
    )
    .map((d) => ({
      id: d.id,
      name: d.domain || d.name,
      inbound: !!d.inbound?.enabled && !!d.usable_for_inbound,
    }));
}
export async function mailReady(db, s) {
  if (s.sender.mode === "disabled" || !emailConfig().apiKey) return false;
  try {
    if (s.sender.mode === "custom") {
      await resolveSender(db, s.sender);
      return true;
    }
    const rows = (await db.query("SELECT address FROM cc_email_mailboxes")).rows;
    const addr = notificationAddress(rows, emailConfig().domain);
    return (
      !!addr &&
      !rows.some((r) => r.address.toLowerCase() === addr) &&
      (await sendingDomains(db)).some((d) => d.inbound && addr.endsWith("@" + d.name))
    );
  } catch {
    return false;
  }
}
export function capabilities(p, mail) {
  const s = options(p),
    phone = Boolean(process.env.TELNYX_API_KEY && p.profile_id);
  const google = !!(s.google && process.env.GOOGLE_ID && process.env.GOOGLE_SECRET);
  const signup =
    s.mode !== "admin" &&
    (s.verifyEmail === "off" ? s.mode === "approval" && s.verifyMobile : mail) &&
    (!s.verifyMobile || (phone && s.registration.length > 0));
  return {
    signup,
    google,
    googleSignup: google && s.googleSignup && s.mode !== "admin" && !s.verifyMobile,
    mail,
    emailReset: s.emailReset && mail,
    verifyEmail: s.verifyEmail,
    verifyMobile: s.verifyMobile,
    registration: phone ? s.registration : [],
    activation: phone ? s.activation : [],
    recovery: phone ? s.recovery : [],
    recoveryCodes: s.recoveryCodes && !!(p.totp || p.email || enabledChannels(p).length),
  };
}
export function validateSecurity(input, mail) {
  const s = options(input);
  if (s.mode !== "admin") {
    check(
      s.verifyEmail !== "off" || (s.verifyMobile && s.mode === "approval"),
      "Phone-only registration requires approval.",
    );
    check(!s.verifyMobile || s.registration.length, "Choose a registration channel.");
    check(s.verifyEmail === "off" || mail, "Configure a verified email sender first.");
  }
  check(!input.email || mail, "Email verification requires a working sender.");
  check(
    !s.googleSignup || (s.google && s.mode !== "admin" && !s.verifyMobile),
    "Google registration requires Google sign-in and a compatible registration policy.",
  );
  return s;
}
export const token = () => randomBytes(32).toString("base64url");
export const digest = (s) => createHash("sha256").update(String(s)).digest("hex");
export function keyed(id, value) {
  const key = process.env.CC_OTP_KEY || process.env.SECRETS_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET;
  check(key?.length >= 32, "Set a server verification secret before issuing codes.", 503);
  const sub = createHmac("sha256", key).update("cc-account-otp-v1").digest();
  return createHmac("sha256", sub)
    .update(id + "|" + value)
    .digest("hex");
}
export function match(id, value, stored) {
  return (
    !!stored && stored.length === 64 && timingSafeEqual(Buffer.from(keyed(id, value)), Buffer.from(stored))
  );
}
export async function emailCode(to, id) {
  const code = String(randomInt(100000, 1000000)),
    signature = keyed(id, code);
  check((await notify("otp", to, "", { code })).success, "Could not deliver a verification code.", 503);
  return signature;
}
const derive = promisify(pbkdf2);
const activationFormat = /^pbkdf2-sha256-v1:([a-f0-9]{64}):([a-f0-9]{64})$/;

export async function activationVerifier(value) {
  const salt = randomBytes(32).toString("hex");
  const key = await derive(value, salt, 600000, 32, "sha256");
  return `pbkdf2-sha256-v1:${salt}:${key.toString("hex")}`;
}

export async function matchesActivation(value, verifier) {
  const parts = activationFormat.exec(verifier);
  check(parts, "Verification expired. Start again.");
  const key = await derive(value, parts[1], 600000, 32, "sha256");
  return timingSafeEqual(key, Buffer.from(parts[2], "hex"));
}

export function passwordMinimum(p, user, security = options(p)) {
  return needsMfa(p, user) ? security.mfaLength : security.minLength;
}

export async function passwordCredentials(password, p, user = {}) {
  const s = options(p),
    minimum = passwordMinimum(p, user, s);
  check(
    typeof password === "string" && Array.from(password).length >= minimum && password.length <= 256,
    "Use at least " + minimum + " characters and at most 256.",
  );
  if (s.complexity)
    check(
      /[A-Z]/.test(password) && /[a-z]/.test(password) && /\d/.test(password) && /[^\w]/.test(password),
      "Include upper and lower case, a number and a symbol.",
    );
  const normalized = password.toLowerCase().replace(/[^a-z0-9]/g, "");
  check(
    !/^(password|p[a4]ssw[o0]rd|qwerty|welcome|admin|letmein|123456|iloveyou|changeme|telnyx|contactcenter|abc123)\d*$/.test(
      normalized,
    ) &&
      !/^(.{1,6})\1+$/i.test(password) &&
      normalized !== user.username?.split("@")[0].toLowerCase(),
    "Choose a less predictable password.",
  );
  const previous = [user, ...(user.password_history || [])]
    .filter((x) => x.hash && x.salt)
    .slice(0, s.history)
    .map(({ hash, salt, iterations }) => ({ hash, salt, iterations }));
  for (const old of previous)
    check(
      (await derive(password, old.salt, old.iterations || 25000, 64, "sha256")).toString("hex") !== old.hash,
      "Choose a password you have not used recently.",
    );
  const salt = randomBytes(32).toString("hex"),
    iterations = 600000;
  return {
    salt,
    iterations,
    hash: (await derive(password, salt, iterations, 64, "sha256")).toString("hex"),
    previous,
  };
}
