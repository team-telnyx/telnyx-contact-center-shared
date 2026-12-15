import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Pool } from "pg";
import { accountSchema } from "../lib/accounts/schema.mjs";
import { mfaSchema } from "../lib/mfa/schema.mjs";
import { capabilities, validateSecurity, passwordCredentials, policySchema } from "../lib/accounts/policy.mjs";
import { advance, begin, issueGrant, publicConfig, provisionAccount } from "../lib/accounts/onboarding.mjs";
import { methodsFor, requireMfa, respond, consumeProof } from "../lib/mfa/service.mjs";
import { feed } from "../lib/accounts/tasks.mjs";

test("Administration only, email verification, and approval-only phone registration are distinct", () => {
  assert.equal(capabilities({}, true).signup, false);
  assert.equal(capabilities({ security: { mode: "approval" } }, false).signup, false);
  assert.equal(capabilities({ security: { mode: "automatic" } }, true).signup, true);
  const phone = { mode: "automatic", verifyEmail: "off", verifyMobile: true, registration: ["whatsapp"] };
  assert.throws(() => validateSecurity({ security: phone }, false), /approval/);
  assert.throws(() => validateSecurity({ email: true }, false), /sender/);
  assert.throws(() => validateSecurity({ security: { googleSignup: true } }, true), /Google/);
  assert.throws(() => validateSecurity({ security: { activation: ["unknown"] } }, false));
  assert.equal(validateSecurity({ security: { ...phone, mode: "approval" } }, false).mode, "approval");
  const user = { username: "test@example.test", email_verified_at: new Date(), roles: ["agent"] };
  assert.deepEqual(methodsFor({ email: true }, user, {}), ["email"]);
  assert.deepEqual(methodsFor({ email: true }, { ...user, roles: ["admin"] }, {}), []);
  assert.deepEqual(methodsFor({ email: true }, { ...user, email_verified_at: null }, {}), []);
});
test("Password minimums default to eight and respect each configured MFA policy", async () => {
  const security = { minLength: 15, mfaLength: 12, exemptAgents: true };
  for (const key of ["minLength", "mfaLength"]) {
    assert.equal(policySchema.parse({})[key], 8);
    for (const length of [8, 64]) assert.equal(policySchema.parse({ [key]: length })[key], length);
    for (const length of [7, 8.5, 65]) assert.equal(policySchema.safeParse({ [key]: length }).success, false);
  }
  const password = "Z!" + randomBytes(3).toString("hex");
  for (const policy of [{}, { totp: true }]) {
    await assert.rejects(passwordCredentials(password.slice(1), policy), /at least 8/);
    await passwordCredentials(password, policy);
  }
  const policy = { totp: true, security };
  await assert.rejects(passwordCredentials(password, policy, { roles: ["agent"] }), /at least 15/);
  await assert.rejects(passwordCredentials(password, policy, { roles: ["admin"] }), /at least 12/);
  await assert.rejects(passwordCredentials(password, { security }), /at least 15/);
});

test("A temporary credential cannot weaken the password policy or password history", async () => {
  await assert.rejects(passwordCredentials("password1234567890", {}), /predictable/);
  const pw = randomBytes(16).toString("base64url");
  const credentials = await passwordCredentials(pw, {});
  assert.equal(credentials.iterations, 600000);
  await assert.rejects(passwordCredentials(pw, {}, credentials), /recently/);
});
test(
  "Registration, independent notification reads, shared approval, email MFA and proof invalidation",
  { skip: !process.env.CC_MFA_TEST_DATABASE },
  async (t) => {
    const database = process.env.CC_MFA_TEST_DATABASE;
    assert.match(database, /^cc_mfa_qa_[a-z0-9_]+$/);
    const schema = "accounts_" + randomBytes(8).toString("hex");
    const pool = new Pool({ host: "127.0.0.1", database, options: "-c search_path=" + schema });
    await pool.query("CREATE SCHEMA " + schema);
    const original = global.__pg_pool.pool;
    global.__pg_pool.pool = pool;
    t.after(async () => {
      global.__pg_pool.pool = original;
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    });
    await pool.query(`CREATE TABLE users(id text PRIMARY KEY, username text, mobile text, roles text[],active boolean,verified boolean,hash text,salt text,iterations int,auth_strategy text,invite_token text, invite_status text,invite_token_expires timestamptz,activation_token text,reset_password_token text,reset_password_token_expires timestamptz,refresh_tokens jsonb);
 CREATE TABLE cc_user_sessions(user_id text, logout_at timestamptz);
 CREATE TABLE domains(domain text,active boolean);
 INSERT INTO domains VALUES('example.test',true);
 CREATE TABLE app_settings(id text,brand_name text,brand_logo_uri text,sidebar_logo_uri text,theme_colors_hex jsonb,cc_settings jsonb);
 CREATE TABLE cc_email_mailboxes(address text);
 INSERT INTO users(id,username,roles) VALUES ('a','a','{admin}'),('b','b','{admin}');`);
    await pool.query(mfaSchema);
    await pool.query(accountSchema);
    await pool.query(accountSchema);
    const username = "new@example.test";
    const input = { kind: "signup", username, firstName: "QA", lastName: "Test" };
    Object.assign(process.env, {
      APP_BASE_URL: "https://cc.example.test",
      CC_MAIL_DOMAIN: "mail.example.test",
      TELNYX_API_KEY: "fake",
      CC_OTP_KEY: randomBytes(32).toString("hex"),
      RECAPTCHA_SECRET_KEY: "",
    });
    let otp;
    t.mock.method(globalThis, "fetch", async (url, params) => {
      if (String(url).includes("/email_domains?"))
        return Response.json({
          data: [
            {
              id: "d",
              domain: "mail.example.test",
              status: "verified",
              usable_for_sending: true,
              inbound: { enabled: false },
            },
          ],
        });
      assert.match(String(url), /\/email_messages$/);
      const body = JSON.parse(params.body);
      assert.deepEqual(body.to, [username]);
      assert.equal(body.tracking_settings.click_tracking, false);
      const match = body.text_body.match(/\b\d{6}\b/);
      if (match) otp = match[0];
      return Response.json({ data: { id: "msg", status: "queued" } });
    });
    await assert.rejects(begin(input, "test"), /not available/);
    const security = {
      mode: "approval",
      sender: { mode: "custom", from: "no-reply@mail.example.test", domainId: "d" },
    };
    await pool.query("UPDATE cc_mfa_policy SET security=$1", [security]);
    const config = await publicConfig();
    assert.equal(config.signup, true);
    assert.equal(config.minimum, 8);
    await assert.rejects(begin({ ...input, username: "new@other.test" }, "test"), /not available/);
    const start = await begin(input, "test");
    assert.match(otp, /^\d{6}$/);
    const verify = (code) => advance({ action: "verify", ticket: start.ticket, code }, "test");
    await assert.rejects(verify("000000"), /Invalid/);
    const next = await verify(otp);
    await assert.rejects(verify(otp));
    const finish = () =>
      advance({ action: "finish", ticket: next.ticket, password: randomBytes(18).toString("hex") }, "test");
    assert.equal((await finish()).state, "approval");
    await assert.rejects(finish());
    assert.equal((await pool.query("SELECT * FROM users WHERE username=$1", [username])).rowCount, 0);
    // Re-registration must work even when no administrator has opened the inbox since expiry.
    await pool.query("UPDATE cc_registration_requests SET expires=now()-interval '1 minute'");
    await pool.query("DELETE FROM cc_mfa_limits");
    const retry = await begin(input, "test");
    const verified = await advance({ action: "verify", ticket: retry.ticket, code: otp }, "test");
    const renewed = await advance(
      { action: "finish", ticket: verified.ticket, password: randomBytes(18).toString("hex") },
      "test",
    );
    assert.equal(renewed.state, "approval");
    assert.equal((await pool.query("SELECT 1 FROM cc_notifications WHERE status='expired'")).rowCount, 1);
    const admin = (id) => ({ user: { id, roles: ["admin"] }, access: { wildcard: true }, can: () => true });
    const a = admin("a"),
      b = admin("b");
    const item = (await feed(pool, a)).items.find((task) => task.status === "pending");
    assert.match(item.href, /request=/);
    await feed(pool, a, item.id);
    assert.equal((await feed(pool, a)).count, 1);
    assert.equal((await feed(pool, b)).items[0].read_at, null);
    assert.equal((await feed(pool, { ...b, can: () => false })).items.length, 0);
    const user = { id: "new", username, roles: ["agent"], mobile: null };
    await pool.query("INSERT INTO users(id,username,roles) VALUES ('new',$1,'{agent}')", [username]);
    const approve = () => provisionAccount(pool, { requestId: item.entity_id }, user, "approve", "b");
    await approve();
    await assert.rejects(approve(), /already/);
    assert.equal((await feed(pool, a)).count, 0);
    assert.match((await feed(pool, b)).items[0].href, /account=new/);
    await pool.query("UPDATE cc_mfa_policy SET email=true;DELETE FROM cc_mfa_limits");
    const read = async () => (await pool.query("SELECT * FROM users WHERE id='new'")).rows[0];
    const u = await read();
    assert(u.email_verified_at && u.verified && u.active);
    await assert.rejects(requireMfa(u, "recover:email:abc"), /administrator/);
    const challenge = await requireMfa(u, "web:credentials");
    otp = null;
    await respond({ ...challenge, action: "select", method: "email" }, "test");
    assert.match(otp, /^\d{6}$/);
    const { proof } = await respond({ ...challenge, method: "email", action: "verify", code: otp }, "test");
    await consumeProof(proof, "web");
    await assert.rejects(consumeProof(proof, "web"));
    await assert.rejects(requireMfa(u, "recover:email:abc"), /eligible/);
    await pool.query("UPDATE users SET username='changed@example.test' WHERE id='new'");
    assert.equal((await read()).email_verified_at, null);

    await t.test(
      "Mobile claims cover profiles, bound factors and pending approvals before dispatch",
      async () => {
        const mobile = "+48500100200";
        await pool.query("UPDATE cc_mfa_policy SET security=$1, countries='{PL}', profile_id='qa'", [
          { mode: "approval", verifyEmail: "off", verifyMobile: true, registration: ["sms"] },
        ]);
        const signup = () => begin({ ...input, mobile, method: "sms" }, "test");
        await pool.query("UPDATE users SET mobile='00 48 (500) 100-200' WHERE id='a'");
        await assert.rejects(signup(), { status: 409 });
        await assert.rejects(pool.query("UPDATE users SET mobile=$1 WHERE id='b'", [mobile]), {
          constraint: "cc_mobile_owner",
        });
        await pool.query("INSERT INTO cc_mfa_factors(actor, phone) VALUES ('a',$1)", [mobile]);
        await pool.query("UPDATE users SET mobile=NULL WHERE id='a'");
        await assert.rejects(signup(), { status: 409 });
        await assert.rejects(
          pool.query("INSERT INTO cc_mfa_factors(actor,phone) VALUES ('b',$1)", [mobile]),
          {
            constraint: "cc_mobile_owner",
          },
        );
        await pool.query("DELETE FROM cc_mfa_factors WHERE actor='a'");
        await pool.query(
          `INSERT INTO cc_registration_requests(ticket,kind,username,mobile,revision,state,expires)
         VALUES('other','signup','other@example.test',$1,0,'approval',now()+interval '1 day')`,
          [mobile],
        );
        await assert.rejects(signup(), { status: 409 });
      },
    );

    await t.test("manual activation upgrades existing grants and rejects secret reuse", async () => {
      await pool.query("UPDATE cc_mfa_policy SET email=false,sms=false,whatsapp=false,call=false,totp=false; DELETE FROM cc_mfa_limits");
      const actor = await read();
      const p = (await pool.query("SELECT * FROM cc_mfa_policy")).rows[0];
      const stored = async () => (await pool.query("SELECT digest FROM cc_activation_grants WHERE actor='new'")).rows[0].digest;
      for (const method of ["code", "temporary"]) {
        const grant = await issueGrant(pool, p, actor, method, "a");
        assert.match(await stored(), /^pbkdf2-sha256-v1:/);
        if (method === "temporary") {
          const legacy = createHash("sha256").update(grant.value).digest("hex");
          await pool.query("UPDATE cc_activation_grants SET digest=$1 WHERE actor='new'", [legacy]);
        }
        const activate = (code) => begin({ kind: "activate", method, username: actor.username, code }, "test");
        await assert.rejects(activate("invalid"));
        const { ticket } = await activate(grant.value);
        assert.match(await stored(), /^pbkdf2-sha256-v1:/);
        const finish = (password) => advance({ action: "finish", ticket, password }, "test");
        await assert.rejects(finish(grant.value), /Use a new password/);
        assert.equal((await finish(randomBytes(18).toString("hex"))).state, "ready");
        await assert.rejects(activate(grant.value));
      }
    });

    await t.test("Concurrent claims on the same number have exactly one winner", async () => {
      const claims = await Promise.allSettled([
        pool.query("UPDATE users SET mobile='+48 500 100 201' WHERE id='a'"),
        pool.query("UPDATE users SET mobile='+48500100201' WHERE id='b'"),
      ]);
      assert.equal(claims.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(
        claims.find((result) => result.status === "rejected").reason.constraint,
        "cc_mobile_owner",
      );
    });
  },
);
