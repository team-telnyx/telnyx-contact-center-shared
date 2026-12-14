import { randomUUID, randomBytes } from "node:crypto";
import { getPostgresPool } from "../postgres.mjs";
import { ensureAgentState } from "../acd/agent-state.mjs";
import { transact, takeLimit, policyFor, requireMfa } from "../mfa/service.mjs";
import { sendCode, checkCode, allowedPhone } from "../mfa/verify.mjs";
import { phoneChannels } from "../mfa/channels.mjs";
import { notify } from "../email-notifications.js";
import { isRecaptchaConfigured, verifyRecaptcha } from "../recaptcha.js";
import {
  options,
  check,
  checkMobile,
  capabilities,
  mailReady,
  privileged,
  readyForMfa,
  token,
  digest,
  keyed,
  needsMfa,
  match,
  emailCode,
  activationVerifier,
  matchesActivation,
  passwordCredentials,
} from "./policy.mjs";
import { publishTask, audit, expireRegistrations, resolveTasks, userTask } from "./tasks.mjs";
export const emailLike = (v) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(v) && v.length <= 254;
export const usernameOK = (v) => emailLike(v) || /^[a-z0-9][a-z0-9._-]{2,63}$/i.test(v);
const login = (v) =>
  String(v || "")
    .toLowerCase()
    .trim();
const first = async (db, sql, ...params) => (await db.query(sql, params)).rows[0];
export async function allowedDomain(db, email) {
  return (
    emailLike(email) &&
    !!(await first(db, "SELECT 1 FROM domains WHERE lower(domain)=$1 AND active", email.split("@")[1]))
  );
}
export async function publicConfig(db = getPostgresPool()) {
  const p = await policyFor(db),
    s = options(p);
  const caps = capabilities(p, await mailReady(db, s));
  if (!(await first(db, "SELECT 1 FROM domains WHERE active LIMIT 1")))
    caps.signup = caps.googleSignup = false;
  return {
    ...caps,
    minimum: s.exemptAgents
      ? s.minLength
      : p.totp || p.sms || p.call || p.whatsapp || p.email
        ? s.mfaLength
        : s.minLength,
    complexity: s.complexity,
  };
}
async function limit(db, key, n = 5, seconds = 300) {
  check(await takeLimit(db, key, n, seconds), "Too many attempts. Try again later.", 429);
}
async function complete(db, p, row, c) {
  const s = options(p);
  check(await allowedDomain(db, row.username), "Registration is unavailable.", 403);
  await checkMobile(db, row.mobile, null, true);
  check(
    readyForMfa(p, {
      username: row.username,
      mobile: row.mobile,
      email_verified_at: row.email_checked,
      roles: ["agent"],
    }),
    "No supported sign-in method. Contact your administrator.",
  );
  if (s.mode === "approval") {
    // Release the unique approval slot and close its task in this same transaction.
    await expireRegistrations(db, row.username);
    await db.query(
      "UPDATE cc_registration_requests SET credentials=$2,state='approval',ticket=$3,verification=NULL,expires=now()+interval '7 days' WHERE id=$1",
      [row.id, c, digest(token())],
    );
    await publishTask(db, {
      kind: "approval",
      entity: "registration",
      id: row.id,
      title: "New user registration",
      detail: row.username,
      permission: "users:registration.review",
      due: new Date(Date.now() + 604800000),
    });
    await audit(db, null, row.id, "approval_requested");
    return { state: "approval" };
  }
  check(s.mode === "automatic" && row.email_checked);
  const id = randomUUID();
  await db.query(
    `INSERT INTO users(id,username,first_name,last_name,nick,mobile,roles,active,verified,auth_strategy,hash,salt,iterations,email_verified_at,mobile_verified_at,account_stage)
 VALUES($1,$2,$3,$4,$3,$5,'{agent}',true,true,$6,$7,$8,$9,now(),CASE WHEN $10 THEN now() END,'ready')`,
    [
      id,
      row.username,
      row.first_name,
      row.last_name,
      row.mobile,
      row.kind === "google" ? "google" : "local",
      c?.hash,
      c?.salt,
      c?.iterations || 600000,
      row.mobile_checked,
    ],
  );
  await ensureAgentState(db, id);
  await db.query("DELETE FROM cc_registration_requests WHERE id=$1", [row.id]);
  await audit(db, id, id, "account_created");
  return { state: "ready" };
}
export async function googleAccess(email, profile) {
  const s = options(await policyFor());
  check(
    s.google &&
      profile?.email_verified === true &&
      login(profile.email) === email &&
      emailLike(email) &&
      (!s.workspace || login(profile.hd) === email.split("@")[1]),
    "Google sign-in is unavailable.",
    403,
  );
}
export async function googleRegistration(email, profile) {
  return transact(async (db) => {
    const p = await policyFor(db, "FOR SHARE");
    check(
      capabilities(p, false).googleSignup &&
        profile.email_verified === true &&
        (await allowedDomain(db, email)),
      "Registration unavailable.",
      403,
    );
    if (
      await first(
        db,
        "SELECT 1 FROM cc_registration_requests WHERE username=$1 AND state='approval' AND expires>now()",
        email,
      )
    )
      return { state: "approval" };
    const row = await first(
      db,
      `INSERT INTO cc_registration_requests(ticket,kind,username,first_name,last_name,revision,expires,email_checked)
 VALUES($1,'google',$2,$3,$4,$5,now()+interval '1 day',true) RETURNING *`,
      digest(token()),
      email,
      profile.given_name || "",
      profile.family_name || "",
      p.revision,
    );
    return complete(db, p, row, null);
  });
}
export async function revoke(db, id) {
  await db.query(
    "UPDATE users SET refresh_tokens='[]',credentials_changed_at=now(),reset_password_token=NULL,reset_password_token_expires=NULL WHERE id=$1",
    [id],
  );
  await db.query("UPDATE cc_user_sessions SET logout_at=now() WHERE user_id=$1 AND logout_at IS NULL", [id]);
  await db.query("DELETE FROM cc_mfa_challenges WHERE actor=$1", [id]);
  await db.query("DELETE FROM cc_registration_requests WHERE actor=$1", [id]);
}
export async function issueGrant(db, p, u, method, by) {
  const s = options(p),
    phone = phoneChannels.includes(method);
  check(["temporary", "code", ...s.activation].includes(method), "Choose an activation method.");
  if (phone)
    check(
      allowedPhone(u.mobile, p.countries) && p.profile_id,
      "Enter an allowed mobile number in international format.",
    );
  if (phone) await checkMobile(db, u.mobile, u.id);
  check(readyForMfa(p, u), "This user cannot enroll in an allowed verification method.");
  const value = phone
    ? null
    : method === "code"
      ? randomBytes(12).toString("hex").toUpperCase().match(/.{4}/g).join("-")
      : randomBytes(16).toString("base64url") + "!2Az";
  await revoke(db, u.id);
  await db.query(
    `INSERT INTO cc_activation_grants(actor,method,digest,destination,expires,issued_by) VALUES($1,$2,$3,$4,now()+$5*interval '1 hour',$6)
 ON CONFLICT(actor) DO UPDATE SET method=$2,digest=$3,destination=$4,expires=excluded.expires,issued_by=$6`,
    [u.id, method, value ? await activationVerifier(value) : null, phone ? u.mobile : null, s.grantHours, by],
  );
  await db.query(
    "UPDATE users SET active=false,verified=false,account_stage=$2,invite_token=NULL,activation_token=NULL,invite_status='none' WHERE id=$1",
    [u.id, method === "temporary" ? "password" : "activation"],
  );
  await resolveTasks(db, "user", u.id, by, "Activation issued", [
    "activation",
    "expired",
    "delivery",
    "recovery",
  ]);
  await audit(db, by, u.id, "issue_" + method);
  return { value, method, hours: s.grantHours };
}
export async function begin(input, ip) {
  const db = getPostgresPool(),
    p = await policyFor(db),
    s = options(p),
    kind = input.kind,
    username = login(input.username);
  check(
    ["signup", "activate", "recover", "assistance"].includes(kind) && usernameOK(username),
    "Enter a valid username.",
  );
  await limit(db, "start-ip:" + ip, 40, 3600);
  await limit(db, "start:" + username, 10, 3600);
  const ticket = token(),
    method = String(input.method || "");
  const hidden = {
    ticket,
    step: kind === "signup" && s.verifyEmail === "link" ? "link" : "code",
    method: kind === "signup" && s.verifyEmail !== "off" ? s.verifyEmail : method,
  };
  let grantVerifier = null,
    actor = null,
    mobile = null,
    firstName = null,
    lastName = null;
  if (kind === "signup") {
    check(
      (await publicConfig()).signup && (await allowedDomain(db, username)),
      "Registration is not available for this address.",
      403,
    );
    if (isRecaptchaConfigured())
      check(
        input.recaptchaToken && (await verifyRecaptcha(input.recaptchaToken, "signup", 0.5)).success,
        "Security verification required.",
        403,
      );
    firstName = String(input.firstName || "").trim();
    lastName = String(input.lastName || "").trim();
    check(
      firstName && lastName && firstName.length <= 100 && lastName.length <= 100,
      "Enter first and last name.",
    );
    if (s.verifyMobile) {
      mobile = String(input.mobile || "").replace(/[ ()-]/g, "");
      check(allowedPhone(mobile, p.countries), "Enter an allowed international phone number.");
      await checkMobile(db, mobile);
    }
    if (await first(db, "SELECT 1 FROM users WHERE lower(username)=$1", username)) return hidden;
  } else {
    const u = await first(db, "SELECT * FROM users WHERE lower(username)=$1", username);
    if (kind === "assistance") {
      if (u?.active)
        await userTask(
          db,
          u,
          input.mfa ? "mfa" : "recovery",
          input.mfa ? "MFA reset requested" : "Account recovery requested",
          true,
        );
      return { state: "assistance" };
    }
    const manual = kind === "activate" && ["temporary", "code"].includes(method);
    if (!u) {
      check(!manual);
      return hidden;
    }
    actor = u.id;
    if (kind === "activate") {
      const g = await first(db, "SELECT * FROM cc_activation_grants WHERE actor=$1 AND expires>now()", actor);
      if (!g || g.method !== method || !["password", "activation"].includes(u.account_stage)) {
        check(!manual);
        return hidden;
      }
      if (g.digest) {
        await limit(db, "grant:" + username);
        check(manual && typeof input.code === "string" && input.code.length <= 256);
        // Upgrade outstanding pre-2.0.1 grants only after the issued secret is proven.
        // A concurrent replacement must never be overwritten by this request.
        if (/^[a-f0-9]{64}$/.test(g.digest)) {
          check(digest(input.code) === g.digest);
          grantVerifier = await activationVerifier(input.code);
          const upgraded = await db.query(
            "UPDATE cc_activation_grants SET digest=$1 WHERE actor=$2 AND method=$3 AND digest=$4 AND expires>now()",
            [grantVerifier, actor, method, g.digest],
          );
          check(upgraded.rowCount === 1);
        } else {
          check(await matchesActivation(input.code, g.digest));
          grantVerifier = g.digest;
        }
      } else {
        check(s.activation.includes(method) && g.destination === u.mobile);
        mobile = g.destination;
      }
    } else {
      if (!u.active || !u.verified || privileged(u)) return hidden;
      if (method === "email") {
        if (!s.emailReset || !u.email_verified_at || !emailLike(username)) return hidden;
      } else if (method === "recovery") {
        if (!s.recoveryCodes || !needsMfa(p, u)) return hidden;
      } else {
        if (!s.recovery.includes(method)) return hidden;
        mobile =
          (await first(db, "SELECT phone FROM cc_mfa_factors WHERE actor=$1", actor))?.phone ||
          (u.mobile_verified_at ? u.mobile : null);
        if (!allowedPhone(mobile, p.countries)) return hidden;
      }
    }
  }
  const row = await first(
    db,
    `INSERT INTO cc_registration_requests(ticket,kind,username,mobile,first_name,last_name,actor,revision,expires)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '24 hours') RETURNING *`,
    digest(ticket),
    kind,
    username,
    mobile,
    firstName,
    lastName,
    actor,
    p.revision,
  );
  if (kind === "activate" && !mobile) {
    await db.query(
      "UPDATE cc_registration_requests SET state='password',method=$2,verification=$3,expires=now()+interval '10 minutes' WHERE id=$1",
      [row.id, method, grantVerifier],
    );
    return { ticket, step: "password" };
  }
  return dispatch(row, ticket, kind === "signup" && s.verifyEmail !== "off" ? s.verifyEmail : method, p, ip);
}
async function dispatch(row, ticket, method, p, ip) {
  const db = getPostgresPool(),
    s = options(p);
  const email = ["email", "otp", "link"].includes(method),
    backup = method === "recovery";
  if (row.kind === "signup")
    check(
      s.verifyEmail !== "off" && !row.email_checked
        ? method === s.verifyEmail
        : s.verifyMobile && s.registration.includes(method),
    );
  else if (row.kind === "activate") check(s.activation.includes(method));
  else check(backup || method === "email" || s.recovery.includes(method));
  const dest = backup ? "backup:" + row.actor : email ? row.username : row.mobile;
  if (!email && !backup && row.kind !== "recover") await checkMobile(db, row.mobile, row.actor);
  await limit(db, "delivery:" + dest, 1, 60);
  await limit(db, (email ? "email:" : "phone:") + dest, 5, 3600);
  await limit(db, "ip:" + ip, 100, 3600);
  let verification;
  if (method === "link") {
    const link = token();
    verification = digest(link);
    check(
      (await notify("activate", row.username, row.first_name, { path: "/signup#confirm=" + link })).success,
      "Could not submit the email.",
      503,
    );
  } else
    verification = backup
      ? null
      : email
        ? await emailCode(row.username, row.id)
        : await sendCode(method, p.profile_id, dest, p.countries);
  await transact(async (tx) => {
    await tx.query(
      "UPDATE cc_registration_requests SET verification=NULL WHERE username=$1 AND state='verify'",
      [row.username],
    );
    check(
      (
        await tx.query(
          "UPDATE cc_registration_requests SET verification=$2,method=$3,deadline=CASE WHEN $3='link' THEN expires ELSE now()+interval '5 minutes' END WHERE id=$1 AND state='verify' AND ticket=$4",
          [row.id, verification, method, digest(ticket)],
        )
      ).rowCount,
    );
  });
  return { ticket, step: method === "link" ? "link" : "code", method };
}
export async function advance(body, ip) {
  const db = getPostgresPool(),
    ticket = digest(body.ticket),
    link = body.action === "link";
  check(typeof body.ticket === "string" && body.ticket.length === 43);
  const row = await first(
    db,
    link
      ? "SELECT * FROM cc_registration_requests WHERE method='link' AND verification=$1"
      : "SELECT * FROM cc_registration_requests WHERE ticket=$1",
    ticket,
  );
  const p = await policyFor(db),
    s = options(p);
  check(
    row && row.revision === p.revision && Date.parse(row.expires) > Date.now() && row.state !== "approval",
  );
  if (body.action === "finish") return finish(row, body, p);
  check(row.state === "verify");
  if (body.action === "resend") {
    const method =
      row.kind === "signup" && (row.email_checked || s.verifyEmail === "off") ? body.method : row.method;
    check(method);
    return dispatch(row, body.ticket, method, p, ip);
  }
  check(
    row.method && Date.parse(row.deadline) > Date.now() && (row.verification || row.method === "recovery"),
  );
  await limit(db, "check:" + (row.actor || row.username));
  const code = String(body.code || "");
  const email = ["otp", "email", "link"].includes(row.method);
  if (row.method === "link") check(link && row.verification === ticket);
  else if (row.method === "recovery") check(/^[a-f0-9]{24}$/i.test(code));
  else
    check(
      /^\d{6}$/.test(code) &&
        (email ? match(row.id, code, row.verification) : await checkCode(row.verification, code)),
      "Invalid or expired code.",
    );
  const next = token(),
    more = row.kind === "signup" && email && s.verifyMobile;
  return transact(async (tx) => {
    if (row.method === "recovery")
      check(
        (
          await tx.query("DELETE FROM cc_recovery_codes WHERE actor=$1 AND digest=$2", [
            row.actor,
            keyed(row.actor, code.toLowerCase()),
          ])
        ).rowCount,
      );
    check(
      (
        await tx.query(
          `UPDATE cc_registration_requests SET state=$3,ticket=$2,verification=NULL,deadline=NULL,method=CASE WHEN $3='verify' THEN NULL ELSE method END,
 email_checked=email_checked OR $4,mobile_checked=mobile_checked OR $5,expires=now()+interval '10 minutes'
 WHERE id=$1 AND state='verify' AND ticket=$6 AND deadline>now() AND verification IS NOT DISTINCT FROM $7`,
          [
            row.id,
            digest(next),
            more ? "verify" : "password",
            email,
            phoneChannels.includes(row.method),
            row.ticket,
            row.verification,
          ],
        )
      ).rowCount,
    );
    await audit(tx, row.actor, row.id, "verified_" + row.method);
    return { ticket: next, step: more ? "mobile" : "password" };
  });
}
async function finish(row, body, p) {
  const db = getPostgresPool();
  check(row.state === "password");
  const user = row.actor
    ? await first(db, "SELECT * FROM users WHERE id=$1", row.actor)
    : { username: row.username, roles: ["agent"] };
  check(user);
  await limit(db, "finish:" + row.username, 12);
  const c = await passwordCredentials(body.password, p, user);
  check(
    !["code", "temporary"].includes(row.method) || !(await matchesActivation(body.password, row.verification)),
    "Use a new password.",
  );
  if (row.actor) {
    const step = await requireMfa(
      user,
      row.kind === "recover" ? "recover:" + row.method + ":" + row.id : "invite",
      body.proof,
    );
    if (step) return step;
  }
  const done = await transact(async (tx) => {
    check((await policyFor(tx, "FOR SHARE")).revision === row.revision);
    check(
      (
        await tx.query(
          "UPDATE cc_registration_requests SET state='done' WHERE id=$1 AND state='password' AND ticket=$2 AND expires>now()",
          [row.id, row.ticket],
        )
      ).rowCount,
    );
    if (row.kind === "signup") return complete(tx, p, row, c);
    if (row.kind === "recover") {
      const current = await first(tx, "SELECT * FROM users WHERE id=$1 FOR UPDATE", row.actor);
      check(current?.active && current.verified && !privileged(current) && current.hash === user.hash);
    }
    if (row.kind === "activate")
      check(
        (
          await tx.query(
            "DELETE FROM cc_activation_grants WHERE actor=$1 AND method=$2 AND digest IS NOT DISTINCT FROM $3 AND expires>now()",
            [row.actor, row.method, row.verification],
          )
        ).rowCount,
      );
    check(
      (
        await tx.query(
          `UPDATE users SET hash=$1,salt=$2,iterations=$3,password_history=$4,verified=true,active=true,account_stage='ready',locked_until=NULL,
   mobile_verified_at=CASE WHEN $7 THEN now() ELSE mobile_verified_at END WHERE id=$5 AND lower(username)=$6 AND
   (($8='recover' AND active) OR ($8='activate' AND account_stage IN ('activation','password') AND ($7=false OR mobile=$9)))`,
          [
            c.hash,
            c.salt,
            c.iterations,
            JSON.stringify(c.previous),
            row.actor,
            row.username,
            row.mobile_checked,
            row.kind,
            row.mobile,
          ],
        )
      ).rowCount,
    );
    await revoke(tx, row.actor);
    await resolveTasks(tx, "user", row.actor, row.actor, "Completed", [
      "activation",
      "expired",
      "recovery",
      "delivery",
    ]);
    await audit(tx, row.actor, row.actor, row.kind);
    await publishTask(tx, {
      kind: "activated",
      id: row.actor,
      title: row.kind === "activate" ? "Account activation completed" : "Account recovered",
      detail: row.username,
      priority: "info",
      action: false,
      permission: "users:activation.manage",
    });
    return { state: "ready" };
  });
  if (user.email_verified_at) await notify("password", user.username, user.first_name, {});
  return done;
}
export async function provisionAccount(db, body, target, method, by) {
  const { id, username, mobile } = target,
    p = await policyFor(db, "FOR SHARE"),
    s = options(p);
  await audit(db, by, id, method);
  if (body.requestId) {
    const r = await first(
      db,
      "UPDATE cc_registration_requests SET state='approved',decided_by=$2,decided_at=now() WHERE id=$1 AND state='approval' AND expires>now() RETURNING *",
      body.requestId,
      by,
    );
    check(
      r && r.username === username && (r.mobile || null) === mobile && (await allowedDomain(db, username)),
      "Registration expired, changed or already handled.",
      409,
    );
    check(readyForMfa(p, { ...target, email_verified_at: r.email_checked }), "No supported sign-in method.");
    check(!s.verifyMobile || r.mobile_checked, "A verified phone is required.");
    check(s.verifyEmail === "off" || r.email_checked, "A verified email is required.");
    check(
      s.mode === "approval" && (r.kind !== "google" || (s.googleSignup && s.google)),
      "Registration is disabled.",
    );
    const c = r.credentials || {};
    await db.query(
      `UPDATE users SET account_stage='ready',active=true,verified=true,auth_strategy=$2,hash=$3,salt=$4,iterations=$5,email_verified_at=CASE WHEN $6 THEN now() END,mobile_verified_at=CASE WHEN $7 THEN now() END WHERE id=$1`,
      [
        id,
        r.kind === "google" ? "google" : "local",
        c.hash,
        c.salt,
        c.iterations || 600000,
        r.email_checked,
        r.mobile_checked,
      ],
    );
    await db.query("UPDATE cc_registration_requests SET credentials=NULL WHERE id=$1", [r.id]);
    await resolveTasks(db, "registration", r.id, by, "Approved");
    await db.query(
      "UPDATE cc_notifications SET entity_type='user',entity_id=$2 WHERE entity_type='registration' AND entity_id=$1",
      [r.id, id],
    );

    return { approved: r.email_checked };
  }
  if (method === "invite") await db.query("UPDATE users SET account_stage='invited' WHERE id=$1", [id]);
  if (method === "inactive") {
    await db.query("UPDATE users SET account_stage='inactive' WHERE id=$1", [id]);
    await userTask(db, target, "activation", "Account activation required");
  } else if (method !== "invite") return { grant: await issueGrant(db, p, target, method, by) };
  else check(readyForMfa(p, { ...target, email_verified_at: true }), "No supported sign-in method.");
  return {};
}
