import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { Secret, TOTP } from "otpauth";
import { provisionProfile, destinations, sendCode, checkCode } from "../lib/mfa/verify.mjs";
import { mfaSchema } from "../lib/mfa/schema.mjs";

process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString("hex");
const { methodsFor, requireMfa, consumeProof, respond, beginAddition, savePolicy } = await import("../lib/mfa/service.mjs");
const policy = { totp: true, sms: true, countries: ["PL"] };
const user = { id: "agent", mobile: "+48500000000", username: "agent@example.test", active: true, verified: true, hash: "initial" };

test("Only a previously registered method may authorize an additional factor", () => {
  assert.deepEqual(methodsFor(policy, user, {}), ["totp", "sms"]);
  assert.deepEqual(methodsFor(policy, { mobile: "123" }, {}), ["totp"]);
  assert.deepEqual(methodsFor(policy, user, { secret: {} }), ["totp"]);
  assert.deepEqual(methodsFor(policy, user, { phone: user.mobile }), ["sms"]);
  assert.deepEqual(methodsFor(policy, user, { secret: {} }, "sms"), ["sms"]);
  assert.deepEqual(methodsFor({ totp: true }, user, { phone: user.mobile }), []);
});

test("Verify provisioning reuses a saved profile and rejects configuration drift", async () => {
  let profile, count = 0;
  const api = async (path, body) => {
    if (path.includes("?")) return { data: profile ? [profile] : [] };
    if (body) { count++; profile = { id: randomUUID(), ...body }; }
    return { data: profile };
  };
  assert.throws(() => destinations("*"));
  const countries = destinations("pl, DE, PL");
  assert.deepEqual(countries, ["DE", "PL"]);
  const id = await provisionProfile("QA", countries, ["sms"], api);
  assert.equal(await provisionProfile("QA", countries, ["sms"], api), id);
  assert.equal(count, 1);
  assert.equal(profile.sms.alpha_sender, "Telnyx");
  assert.equal(profile.sms.default_verification_timeout_secs, 300);
  profile.sms.alpha_sender = "Other";
  await assert.rejects(provisionProfile("QA", countries, ["sms"], api), /confirmed/);
  await assert.rejects(sendCode("sms", id, user.mobile, countries, api), /profile/);
});

test("Phone channels share an enrolled number and enforce the country list before dispatch", async () => {
  const all = { ...policy, whatsapp: true, call: true };
  const expected = ["whatsapp", "sms", "call"];
  assert.deepEqual(methodsFor(all, user, {}), ["totp", ...expected]);
  assert.deepEqual(methodsFor(all, user, { secret: {} }), ["totp"]);
  assert.deepEqual(methodsFor(all, { ...user, mobile: null }, { phone: user.mobile }), expected);
  assert.deepEqual(methodsFor(all, user, { secret: {} }, "call"), ["call"]);
  assert.deepEqual(methodsFor({ ...all, countries: ["AE"] }, user, {}), ["totp"]);
  assert.throws(() => destinations("XX"));
  for (const method of [...expected, "../sms"]) {
    await assert.rejects(sendCode(method, randomUUID(), user.mobile, ["AE"], () => assert.fail()), { status: 403 });
  }
});

test("Verify provisions and checks all channels, including managed WhatsApp", async () => {
  const channels = ["whatsapp", "sms", "call"];
  let profile;
  const api = async (path, body) => {
    if (path.includes("?")) return { data: [] };
    if (body) {
      profile = { ...body, id: randomUUID() };
      assert.equal(profile.call.code_length, 6);
      assert.equal(profile.whatsapp.waba_id, undefined);
    }
    return { data: profile };
  };
  const id = await provisionProfile("QA", ["PL"], channels, api);
  for (const method of channels) {
    const verification = randomUUID();
    let returnedType = method;
    const provider = async (path, body) => {
      if (path === "/verify_profiles/" + id) return { data: profile };
      if (path === "/verifications/" + method) {
        const { custom_code, ...request } = body;
        assert.deepEqual(request, { phone_number: user.mobile, verify_profile_id: id, timeout_secs: 300 });
        if (method === "whatsapp") assert.match(custom_code, /^\d{6}$/);
        else assert.equal(custom_code, undefined);
        return { data: { ...body, type: returnedType, status: "pending", id: verification } };
      }
      assert.equal(path, "/verifications/" + verification + "/actions/verify");
      return { data: { response_code: body.code === "123456" ? "accepted" : "rejected" } };
    };
    assert.equal(await sendCode(method, id, user.mobile, ["PL"], provider), verification);
    assert.equal(await checkCode(verification, "000000", provider), false);
    assert.equal(await checkCode(verification, "123456", provider), true);
    assert.equal(await checkCode(verification, "123456", async () => ({})), false);
    returnedType = "other";
    await assert.rejects(sendCode(method, id, user.mobile, ["PL"], provider), /confirm/);
    await assert.rejects(sendCode(method, id, user.mobile, ["DE", "PL"], async () => ({
      data: { ...profile, [method]: { ...profile[method], whitelisted_destinations: ["*"] } },
    })), /profile/);
  }
});

test("Provider throttling is preserved and provider error bodies stay private", async t => {
  const original = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test";
  t.after(() => {
    if (original === undefined) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = original;
  });
  let status = 429;
  t.mock.method(globalThis, "fetch", async () => Response.json({ errors: [{ detail: "private" }] }, { status }));
  await assert.rejects(checkCode(randomUUID(), "123456"), { status: 429, message: "Too many attempts. Wait and try again." });
  status = 500;
  await assert.rejects(checkCode(randomUUID(), "123456"), { status: 502, message: "Verification unavailable. Try again later." });
  status = 422;
  assert.equal(await checkCode(randomUUID(), "123456"), false);
});

test("PostgreSQL MFA enrollment, replay, step-up, SMS limits and account binding", { skip: !process.env.CC_MFA_TEST_DATABASE }, async t => {
  const database = process.env.CC_MFA_TEST_DATABASE;
  assert.match(database, /^cc_mfa_qa_[a-z0-9_]+$/);
  const schema = "test_" + randomBytes(12).toString("hex");
  const pool = new Pool({ host: "127.0.0.1", database, options: "-c search_path=" + schema });
  await pool.query("CREATE SCHEMA " + schema);
  const original = global.__pg_pool.pool;
  global.__pg_pool.pool = pool;
  t.after(async () => {
    global.__pg_pool.pool = original;
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  });
  await pool.query("CREATE TABLE users(id text PRIMARY KEY, username text, mobile text, active boolean, verified boolean, hash text)");
  await pool.query("INSERT INTO users VALUES($1,$2,$3,true,true,$4)", [user.id, user.username, user.mobile, user.hash]);
  // Upgrades preserve existing duplicates, but neither user may newly enroll the shared number.
  await pool.query("INSERT INTO users VALUES('legacy','legacy',$1,true,true,'legacy')", [user.mobile]);
  await pool.query(mfaSchema);
  await pool.query(mfaSchema);
  await pool.query("ALTER TABLE users ADD COLUMN mobile_verified_at timestamptz");
  assert.equal(await requireMfa(user, "web:credentials"), null);
  await savePolicy(user, { totp: true, sms: false, whatsapp: false, call: false, revision: 0 });
  await pool.query("UPDATE cc_mfa_policy SET sms=true,profile_id='test',countries='{PL}'");
  // The purpose labels the protected operation. Only the server challenge goes back to respond.
  const select = (step, method = "totp", provider) => respond({ challenge: step.challenge, method, action: "select" }, "test", provider);
  const verify = (step, code, method = "totp", provider) => respond({ challenge: step.challenge, code, method, action: "verify" }, "test", provider);
  const login = await requireMfa(user, "web:credentials");
  const other = await requireMfa(user, "web:google");
  const enrollment = await select(login);
  assert.match(enrollment.qr, /^data:image\/png;base64,/);
  const token = new TOTP({ secret: Secret.fromBase32(enrollment.setupKey) });
  const code = token.generate();
  const { proof } = await verify(login, code);
  await assert.rejects(select(other, "sms"), /expired/);
  await assert.rejects(consumeProof(proof, "password", user.id), /expired/);
  const outcomes = await Promise.allSettled([consumeProof(proof, "web"), consumeProof(proof, "web")]);
  assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
  const reset = await requireMfa(user, "reset");
  assert.deepEqual(reset.methods, ["totp"]);
  assert.equal((await select(reset)).setupKey, undefined);
  await assert.rejects(verify(reset, code), /Invalid/);
  const add = await beginAddition(user, "sms");
  assert.deepEqual(add.methods, ["totp"]);
  await select(add);
  const permit = await verify(add, token.generate({ timestamp: Date.now() + 30000 }));
  const sms = await beginAddition(user, "sms", permit.proof);
  assert.deepEqual(sms.methods, ["sms"]);
  const provider = {
    sendCode: async (method, id, number) => { assert.equal(number, user.mobile); return method + "-id"; },
    checkCode: async (id, code) => code === ({ "sms-id": "123456", "call-id": "654321" })[id],
  };
  await pool.query("UPDATE users SET mobile=mobile WHERE id='legacy'");
  await assert.rejects(select(sms, "sms", provider), { status: 409 });
  await pool.query("UPDATE users SET mobile=NULL WHERE id='legacy'");
  assert.equal((await select(sms, "sms", provider)).lastDigits, "000");
  await assert.rejects(select(sms, "sms", provider), { status: 429 });
  await verify(sms, "123456", "sms", provider);
  await pool.query("UPDATE cc_mfa_policy SET call=true,whatsapp=true,revision=revision+1");
  const wait = () => pool.query("UPDATE cc_mfa_limits SET expires=now()");
  // Phone delivery is independent of the operation. A verified proof is not.
  for (const [purpose, wrongPurpose] of [["password", "reset"], ["reset", "password"]]) {
    await t.test(`voice proof is scoped to ${purpose}`, async () => {
      const phone = await requireMfa(user, purpose);
      assert.match(phone.challenge, /^[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(phone.methods, ["totp", "whatsapp", "sms", "call"]);
      await assert.rejects(select(phone, "call", provider), { status: 429 });
      await wait();
      await select(phone, "whatsapp", provider);
      await assert.rejects(select(phone, "call", provider), { status: 429 });
      await wait();
      await select(phone, "call", provider);
      await assert.rejects(verify(phone, "123456", "whatsapp", provider), /expired/);
      await assert.rejects(verify(phone, "123456", "call", provider), /Invalid/);
      const { proof } = await verify(phone, "654321", "call", provider);
      await assert.rejects(consumeProof(proof, wrongPurpose, user.id), /expired/);
      await consumeProof(proof, purpose, user.id);
      await assert.rejects(consumeProof(proof, purpose, user.id), /expired/);
    });
  }
  const change = await requireMfa(user, "web:credentials");
  await select(change);
  for (let n = 0; n < 5; n++) await assert.rejects(verify(change, code), { status: 400 });
  await assert.rejects(verify(change, code), { status: 429 });
  await pool.query("UPDATE users SET hash='changed'");
  await assert.rejects(select(change), /expired/);
});
