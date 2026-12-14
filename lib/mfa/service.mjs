import {
  options,
  needsMfa,
  privileged,
  readyForMfa,
  validateSecurity,
  mailReady,
  emailCode,
  keyed,
  match,
  check,
  checkMobile,
} from "../accounts/policy.mjs";
import { notify } from "../email-notifications.js";
import { createHash, randomBytes } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import QRCode from "qrcode";
import { getPostgresPool } from "../postgres.mjs";
import { encryptSecret, decryptSecret } from "../secrets.js";
import { logAuthEvent } from "../auth-logging.mjs";
import { phoneChannels, enabledChannels, validCode } from "./channels.mjs";
import { checkCode, sendCode, MfaError, provisionProfile, destinations, allowedPhone } from "./verify.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");
const invalid = () => new MfaError("Verification expired. Start again.", 401);
const mobile = (value) => {
  const number = String(value || "").replace(/[\s()-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(number) ? number : null;
};
const phoneFor = (user, factors) => factors.phone || mobile(user.mobile);
const binding = (user, policy, factors) =>
  hash(
    JSON.stringify([
      user.id,
      user.username,
      user.hash,
      user.active,
      user.verified,
      user.mobile,
      user.email_verified_at,
      user.roles,
      user.account_stage,
      policy.revision,
      factors.revision || 0,
    ]),
  );

export async function transact(fn) {
  const tx = await getPostgresPool().connect();
  try {
    await tx.query("BEGIN");
    const result = await fn(tx);
    await tx.query("COMMIT");
    return result;
  } catch (error) {
    await tx.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    tx.release();
  }
}

export async function policyFor(db = getPostgresPool(), lock = "") {
  const policy = (await db.query("SELECT * FROM cc_mfa_policy WHERE singleton " + lock)).rows[0];
  if (!policy) throw new MfaError("Authentication settings unavailable.", 503);
  return policy;
}

async function factorsFor(db, actor, lock = "") {
  return (await db.query("SELECT * FROM cc_mfa_factors WHERE actor=$1 " + lock, [actor])).rows[0] || {};
}

export function methodsFor(policy, user, factors, add = null) {
  const enrolled = Boolean(factors.secret || factors.phone || factors.email);
  const methods = [];
  if (policy.totp && (add ? add === "totp" && !factors.secret : !enrolled || factors.secret))
    methods.push("totp");
  if (
    (add ? !factors.phone : !enrolled || factors.phone) &&
    allowedPhone(phoneFor(user, factors), policy.countries)
  ) {
    methods.push(...enabledChannels(policy).filter((channel) => !add || channel === add));
  }
  if (
    policy.email &&
    !privileged(user) &&
    user.email_verified_at &&
    user.username?.includes("@") &&
    (add ? add === "email" && !factors.email : !enrolled || factors.email === user.username)
  )
    methods.push("email");
  return methods;
}

export async function profileStatus(user) {
  const policy = await policyFor();
  const factors = await factorsFor(getPostgresPool(), user.id);
  const channels = enabledChannels(policy);
  return {
    enabled: needsMfa(policy, user),
    email: !!factors.email,
    recoveryCodes: options(policy).recoveryCodes,
    channels: factors.phone
      ? methodsFor(policy, user, factors).filter((method) => phoneChannels.includes(method))
      : [],
    phone: factors.phone?.slice(-3) || null,
    totp: policy.totp && Boolean(factors.secret),
    sms: policy.sms && factors.phone ? factors.phone.slice(-3) : null,
    available: ["totp", "email", ...channels].flatMap((method) => methodsFor(policy, user, factors, method)),
  };
}

// A challenge represents a completed primary check. Only a separate, rotated,
// short-lived proof can authorize its original operation.
async function eligible(db, policy, user, factors, add, purpose) {
  const methods = methodsFor(policy, user, factors, add).filter(
    (m) =>
      m !== "email" ||
      /^(web:credentials|api:password|action:password|password|authorize:totp|authorize:sms|authorize:whatsapp|authorize:call)$/.test(
        purpose,
      ) ||
      add === "email",
  );
  if (/^recover:(sms|call|whatsapp):/.test(purpose))
    for (const m of phoneChannels) {
      if (methods.includes(m)) methods.splice(methods.indexOf(m), 1);
    }
  if (
    !add &&
    !purpose.startsWith("recover:recovery:") &&
    options(policy).recoveryCodes &&
    !purpose.startsWith("policy:") &&
    (await db.query("SELECT 1 FROM cc_recovery_codes WHERE actor=$1 LIMIT 1", [user.id])).rowCount
  )
    methods.push("recovery");
  return methods;
}

async function start(user, purpose, policy, factors, add = null) {
  const db = getPostgresPool();
  const token = random();
  const methods = await eligible(db, policy, user, factors, add, purpose);
  if (!methods.length)
    throw new MfaError("No eligible verification method. Contact your administrator.", 403);
  await db.query("DELETE FROM cc_mfa_challenges WHERE expires <= now()");
  await db.query("DELETE FROM cc_mfa_limits WHERE expires <= now()");
  await db.query(`INSERT INTO cc_mfa_challenges(digest,actor,purpose,binding) VALUES($1,$2,$3,$4)`, [
    hash(token),
    user.id,
    purpose,
    binding(user, policy, factors),
  ]);
  return { mfaRequired: true, challenge: token, methods };
}

export async function requireMfa(user, purpose, proof) {
  const policy = await policyFor();
  if (!needsMfa(policy, user)) return null;
  const factors = await factorsFor(getPostgresPool(), user.id);
  // New invitations establish a password first. Enrollment happens at sign-in.
  if (!factors.phone && !factors.secret && !factors.email && purpose === "invite") return null;
  if (
    !factors.phone &&
    !factors.secret &&
    !factors.email &&
    (purpose.startsWith("policy:") || purpose === "password")
  ) {
    throw new MfaError("Sign in again to set up verification.", 403);
  }
  if (
    !factors.phone &&
    !factors.secret &&
    !factors.email &&
    (purpose.startsWith("recover:") || purpose === "reset")
  )
    throw new MfaError("Contact your administrator for account recovery.", 403);
  if (proof) {
    const consumed = await consumeProof(proof, purpose, user.id);
    if (!consumed) throw invalid();
    return null;
  }
  return start(user, purpose, policy, factors);
}

export async function beginAddition(user, method, proof) {
  if (!["totp", "email", ...phoneChannels].includes(method)) throw invalid();
  const factors = await factorsFor(getPostgresPool(), user.id);
  if (!factors.phone && !factors.secret && !factors.email)
    throw new MfaError("Sign in again to set up verification.", 403);
  const step = await requireMfa(user, "authorize:" + method, proof);
  if (step) return step;
  return start(user, "add:" + method, await policyFor(), factors, method);
}

async function context(tx, token, verified) {
  if (typeof token !== "string" || token.length !== 43) throw invalid();
  const policy = await policyFor(tx, "FOR SHARE");
  // Serialize challenges per account before locking an individual challenge.
  // A resend on any phone channel also invalidates older pending verifications on that account.
  const user = (
    await tx.query(
      `SELECT u.* FROM users u JOIN cc_mfa_challenges c ON c.actor=u.id
    WHERE c.digest=$1 AND c.verified=$2 AND c.expires>now() FOR UPDATE OF u`,
      [hash(token), verified],
    )
  ).rows[0];
  if (!user) throw invalid();
  const challenge = (
    await tx.query(
      `SELECT * FROM cc_mfa_challenges
    WHERE digest=$1 AND verified=$2 AND expires>clock_timestamp() FOR UPDATE`,
      [hash(token), verified],
    )
  ).rows[0];
  if (!challenge || (user.active === false && challenge.purpose !== "invite")) throw invalid();
  await tx.query("INSERT INTO cc_mfa_factors(actor) VALUES($1) ON CONFLICT DO NOTHING", [user.id]);
  const factors = await factorsFor(tx, user.id, "FOR UPDATE");
  if (binding(user, policy, factors) !== challenge.binding) throw invalid();
  const add = challenge.purpose.startsWith("add:") ? challenge.purpose.slice(4) : null;
  return {
    policy,
    challenge,
    user,
    factors,
    methods: await eligible(tx, policy, user, factors, add, challenge.purpose),
  };
}

export async function consumeProof(token, purpose, actor) {
  return transact(async (tx) => {
    const { user, challenge } = await context(tx, token, true);
    if (actor && actor !== user.id) throw invalid();
    if (purpose === "web" ? !challenge.purpose.startsWith("web:") : challenge.purpose !== purpose)
      throw invalid();
    await tx.query("DELETE FROM cc_mfa_challenges WHERE digest=$1", [challenge.digest]);
    return { user, provider: challenge.purpose.slice(4) };
  });
}

// Persist rate limits even on incorrect codes and provider failures.
export async function takeLimit(tx, key, max, seconds) {
  const result = await tx.query(
    `INSERT INTO cc_mfa_limits AS l(bucket,attempts,expires)
    VALUES($1,1,now()+$2*interval '1 second') ON CONFLICT(bucket) DO UPDATE SET
    attempts=CASE WHEN l.expires<=now() THEN 1 ELSE l.attempts+1 END,
    expires=CASE WHEN l.expires<=now() THEN excluded.expires ELSE l.expires END RETURNING attempts`,
    [hash(key), seconds],
  );
  return result.rows[0].attempts <= max;
}

function authenticator(user, key) {
  return new TOTP({
    issuer: "Telnyx Contact Center",
    label: user.username,
    digits: 6,
    period: 30,
    algorithm: "SHA1",
    secret: Secret.fromBase32(key),
  });
}

export async function respond(input, ip, provider = { sendCode, checkCode }) {
  const result = await transact(async (tx) => {
    const { policy, challenge, user, factors, methods } = await context(tx, input.challenge, false);
    const { action, method, code } = input;
    if (action === "resume") return { challenge: input.challenge, methods };
    if (!methods.includes(method)) throw invalid();
    const phone = phoneFor(user, factors);
    const limited = new MfaError("Too many attempts. Wait and try again.", 429);
    if (action === "select") {
      let secret = null,
        verification = null;
      const response = { method };
      if (method === "totp" && !factors.secret) {
        const key = new Secret({ size: 20 }).base32;
        secret = encryptSecret(key);
        response.setupKey = key;
        response.qr = await QRCode.toDataURL(authenticator(user, key).toString(), { width: 224, margin: 4 });
      }
      if (method === "email") {
        if (
          !(await takeLimit(tx, "delay:" + user.id, 1, 60)) ||
          !(await takeLimit(tx, "email:" + user.username, 5, 3600)) ||
          !(await takeLimit(tx, "ip:" + ip, 100, 3600))
        )
          return limited;
        try {
          verification = await emailCode(user.username, challenge.digest);
        } catch {
          return new MfaError("Email verification unavailable.", 503);
        }
        await tx.query("UPDATE cc_mfa_challenges SET verification=NULL WHERE actor=$1 AND NOT verified", [
          user.id,
        ]);
        await tx.query(
          "UPDATE cc_mfa_challenges SET expires=least(expires,now()+interval '5 minutes') WHERE digest=$1",
          [challenge.digest],
        );
      }
      if (phoneChannels.includes(method)) {
        if (!factors.phone) await checkMobile(tx, phone, user.id);
        if (
          !(await takeLimit(tx, "delay:" + user.id, 1, 60)) ||
          !(await takeLimit(tx, "phone:" + phone, 5, 3600)) ||
          !(await takeLimit(tx, "ip:" + ip, 100, 3600))
        )
          return limited;
        try {
          verification = await provider.sendCode(method, policy.profile_id, phone, policy.countries);
        } catch (error) {
          if (error instanceof MfaError) return error;
          throw error;
        }
        response.lastDigits = phone.slice(-3);
        await tx.query(
          "UPDATE cc_mfa_challenges SET verification=NULL WHERE actor=$1 AND verification IS NOT NULL AND digest<>$2",
          [user.id, challenge.digest],
        );
      }
      await tx.query(`UPDATE cc_mfa_challenges SET method=$2,secret=$3,verification=$4 WHERE digest=$1`, [
        challenge.digest,
        method,
        secret,
        verification,
      ]);
      return response;
    }
    if (action !== "verify" || method !== challenge.method || !validCode(method, code)) throw invalid();
    if (!(await takeLimit(tx, "check:" + user.id, 5, 300))) return limited;
    const priorRevision = factors.revision;
    let valid = false;
    if (method === "email") {
      valid = match(challenge.digest, code, challenge.verification);
      if (valid && !factors.email) {
        await tx.query("UPDATE cc_mfa_factors SET email=$2,revision=revision+1 WHERE actor=$1", [
          user.id,
          user.username,
        ]);
        factors.revision++;
      }
    } else if (method === "recovery") {
      valid = !!(
        await tx.query("DELETE FROM cc_recovery_codes WHERE actor=$1 AND digest=$2", [
          user.id,
          keyed(user.id, code.toLowerCase()),
        ])
      ).rowCount;
    } else if (phoneChannels.includes(method) && challenge.verification) {
      try {
        valid = await provider.checkCode(challenge.verification, code);
      } catch (error) {
        if (error instanceof MfaError) return error;
        throw error;
      }
      if (valid && !factors.phone) {
        await tx.query("UPDATE users SET mobile_verified_at=now() WHERE id=$1 AND mobile=$2", [
          user.id,
          phone,
        ]);
        factors.phone = phone;
        factors.revision++;
        await tx.query("UPDATE cc_mfa_factors SET phone=$2,revision=revision+1 WHERE actor=$1", [
          user.id,
          phone,
        ]);
      }
    } else if (method === "totp") {
      const secret = factors.secret || challenge.secret;
      if (!secret) throw invalid();
      const timestamp = Date.now();
      const delta = authenticator(user, decryptSecret(secret)).validate({
        token: code,
        timestamp,
        window: 1,
      });
      const counter = Math.floor(timestamp / 30000) + delta;
      valid = delta !== null && counter > Number(factors.last_counter);
      if (valid) {
        if (!factors.secret) factors.revision++;
        await tx.query("UPDATE cc_mfa_factors SET secret=$2,last_counter=$3,revision=$4 WHERE actor=$1", [
          user.id,
          secret,
          counter,
          factors.revision,
        ]);
      }
    }
    logAuthEvent(valid ? "info" : "warn", valid ? "mfa_verified" : "mfa_failed", { userId: user.id, method });
    if (!valid) return new MfaError("Invalid or expired code. Use a fresh code.", 400);
    await tx.query("DELETE FROM cc_mfa_limits WHERE bucket=$1", [hash("check:" + user.id)]);
    const proof = random();
    await tx.query(
      `UPDATE cc_mfa_challenges SET digest=$2, verified=true, secret=NULL, verification=NULL,
      binding=$3, expires=now()+interval '60 seconds' WHERE digest=$1`,
      [challenge.digest, hash(proof), binding(user, policy, factors)],
    );
    return { proof, notifyUser: priorRevision !== factors.revision && user.email_verified_at ? user : null };
  });
  if (result instanceof MfaError) throw result;
  if (result.notifyUser) await notify("factor", result.notifyUser.username, result.notifyUser.first_name, {});
  delete result.notifyUser;
  return result;
}

export function publicPolicy({
  security,
  totp,
  sms,
  whatsapp,
  call,
  email,
  profile_id,
  countries,
  revision,
}) {
  return {
    security: options({ security }),
    totp,
    sms,
    whatsapp,
    call,
    email,
    profileId: profile_id,
    countries,
    revision,
  };
}

export async function savePolicy(user, input) {
  const { totp, sms, whatsapp, call, email = false, revision, proof } = input;
  if (![totp, sms, whatsapp, call, email].every((value) => typeof value === "boolean")) {
    throw new MfaError("Invalid authentication settings.");
  }
  if (totp) {
    try {
      encryptSecret("configuration check");
    } catch {
      throw new MfaError("Configure SECRETS_ENCRYPTION_KEY before enabling authenticator apps.", 503);
    }
  }
  const db = getPostgresPool();
  if (input.security === undefined) input = { ...input, security: (await policyFor(db)).security };
  const security = options(input);
  const mail =
    security.sender.mode === "custom" || email || security.mode !== "admin"
      ? await mailReady(db, security)
      : false;
  if (security.sender.mode === "custom")
    check(
      mail &&
        (await (await import("../email/domains.mjs")).configuredEmailDomains(db)).includes(
          security.sender.from.split("@")[1],
        ),
      "Choose a verified domain from Email Channel.",
    );
  validateSecurity(input, mail);
  const channels = [
    ...new Set([
      ...enabledChannels(input),
      ...security.activation,
      ...security.recovery,
      ...security.registration,
    ]),
  ];

  const countries = channels.length ? destinations(input.countries) : [];
  const step = await requireMfa(
    user,
    "policy:" + hash(JSON.stringify([totp, email, enabledChannels(input), security, countries, revision])),
    proof,
  );
  if (step) return step;
  return transact(async (tx) => {
    const current = await policyFor(tx, "FOR UPDATE");
    if (revision !== current.revision) throw new MfaError("Settings changed. Reload this page.", 409);
    if (enabledChannels(input).length || totp || email) {
      // Check bound numbers as well as unregistered users before narrowing destinations.
      const users =
        await tx.query(`SELECT u.*, f.phone, f.email AS bound_email, f.secret IS NOT NULL AS enrolled
        FROM users u LEFT JOIN cc_mfa_factors f ON u.id=f.actor
        WHERE u.active IS NOT FALSE OR f.phone IS NOT NULL OR f.secret IS NOT NULL`);
      for (const row of users.rows) {
        if (!needsMfa(input, row)) continue;
        if (row.enrolled && totp) continue;
        if (
          row.bound_email &&
          email &&
          row.email_verified_at &&
          row.bound_email === row.username &&
          !privileged(row)
        )
          continue;
        if (!row.enrolled && !row.phone && !row.bound_email && readyForMfa({ ...input, countries }, row))
          continue;
        if (row.bound_email && !row.enrolled && !row.phone)
          throw new MfaError("Move users to another method before disabling email.");

        if (row.enrolled || row.phone) {
          if (!enabledChannels(input).length || !allowedPhone(row.phone, countries)) {
            throw new MfaError("Users still depend on this method. Have them add another method first.");
          }
        } else if (
          !totp &&
          (!enabledChannels(input).length || !allowedPhone(mobile(row.mobile), countries))
        ) {
          throw new MfaError(
            "Some active users have no mobile number in the allowed countries. Enable authenticator apps too.",
          );
        }
      }
    }
    let profile = current.profile_id;
    if (channels.length) {
      // Preserve the original SMS-only profile name on upgrade.
      const key = channels.join() === "sms" ? countries.join() : JSON.stringify([channels, countries]);
      const name = "CC MFA " + current.installation.slice(0, 12) + " " + hash(key).slice(0, 8);
      profile = await provisionProfile(name, countries, channels);
    }
    const updated = await tx.query(
      `UPDATE cc_mfa_policy SET totp=$1,sms=$2,profile_id=$3,countries=$4,
      whatsapp=$5,call=$6,email=$7,security=$8,revision=revision+1 WHERE singleton RETURNING *`,
      [totp, sms, profile, channels.length ? countries : current.countries, whatsapp, call, email, security],
    );
    logAuthEvent("info", "mfa_policy_updated", { userId: user.id, totp, sms, whatsapp, call, email });
    return publicPolicy(updated.rows[0]);
  });
}

export async function generateRecovery(user, proof) {
  const step = await requireMfa(user, "recovery-codes", proof);
  if (step) return step;
  const codes = await transact(async (db) => {
    const p = await policyFor(db, "FOR SHARE");
    check(needsMfa(p, user) && options(p).recoveryCodes && proof, "Verify your identity first.", 403);
    await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
    await db.query("DELETE FROM cc_recovery_codes WHERE actor=$1", [user.id]);
    const values = Array.from({ length: 10 }, () => randomBytes(12).toString("hex"));
    for (const value of values)
      await db.query("INSERT INTO cc_recovery_codes VALUES($1,$2)", [user.id, keyed(user.id, value)]);
    return values;
  });
  logAuthEvent("info", "recovery_codes_generated", { userId: user.id });
  if (user.email_verified_at) await notify("factor", user.username, user.first_name, {});
  return { codes };
}
