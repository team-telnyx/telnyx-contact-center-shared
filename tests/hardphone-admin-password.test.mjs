import assert from "node:assert/strict";
import { test } from "node:test";
import { withRuntimeAdminPassword, bridgeRegistryAdminPassword } from "../lib/hardphones/admin-password.mjs";
import { buildConfigForPhone } from "../lib/hardphones/config-generators.mjs";
import { executeCtiAction } from "../lib/hardphones/cti.mjs";
import { polycomDriver } from "../lib/hardphones/drivers/polycom.mjs";
import { yealinkDriver } from "../lib/hardphones/drivers/yealink.mjs";

function managedPassword(t, value) {
  const before = process.env.TELNYX_PHONE_ADMIN_PASSWORD;
  if (value === undefined) delete process.env.TELNYX_PHONE_ADMIN_PASSWORD;
  else process.env.TELNYX_PHONE_ADMIN_PASSWORD = value;
  t.after(() => {
    if (before === undefined) delete process.env.TELNYX_PHONE_ADMIN_PASSWORD;
    else process.env.TELNYX_PHONE_ADMIN_PASSWORD = before;
  });
}

test("rotated managed password is identical in provisioning and all direct CTI actions", async t => {
  managedPassword(t, "  rotated-test-password  ");
  for (const [vendor, driver] of [["polycom", polycomDriver], ["yealink", yealinkDriver]]) {
    const phone = { id: "fixture", vendor, mac: "000000000001", admin_password: "old-test-password" };
    const config = buildConfigForPhone(phone, vendor === "polycom" ? "registration" : "mac-config");
    assert.ok(config.body.includes("rotated-test-password"));
    assert.ok(!config.body.includes("old-test-password"));
    const received = [];
    for (const method of ["status", "dial", "answer", "hangup", "hold", "resume", "mute", "sendDtmf", "reprovision", "reboot"]) {
      t.mock.method(driver, method, async target => { received.push(target); return { ok: true }; });
    }
    for (const action of ["status", "dial", "answer", "hangup", "hold", "resume", "mute", "unmute", "send_dtmf", "reprovision", "reboot"]) {
      assert.equal((await executeCtiAction(phone, action, { number: "1001", digits: "1" })).ok, true);
    }
    assert.equal(received.length, 11);
    assert.ok(received.every(target => target.admin_password === "rotated-test-password"));
    assert.equal(phone.admin_password, "old-test-password", "Do not mutate cached inventory or onboarding credentials");
  }
  const audioCodes = buildConfigForPhone({ vendor: "audiocodes", admin_password: "old-test-password" }, "mac-config");
  assert.ok(audioCodes.body.includes("rotated-test-password"));
  assert.ok(!audioCodes.body.includes("old-test-password"));
});

test("without a managed password preserve per-phone credentials, including empty values", t => {
  managedPassword(t, undefined);
  for (const value of [undefined, "", "   "]) {
    if (value === undefined) delete process.env.TELNYX_PHONE_ADMIN_PASSWORD;
    else process.env.TELNYX_PHONE_ADMIN_PASSWORD = value;
    for (const admin_password of [undefined, "", "actual-phone-password"]) {
      const phone = { admin_password };
      assert.equal(withRuntimeAdminPassword(phone), phone);
      assert.equal(bridgeRegistryAdminPassword(phone), admin_password || undefined);
    }
  }
});

test("runtime rotations are read per action rather than cached", t => {
  managedPassword(t, "first-password");
  const phone = { admin_password: "old-password" };
  assert.equal(withRuntimeAdminPassword(phone).admin_password, "first-password");
  process.env.TELNYX_PHONE_ADMIN_PASSWORD = "second-password";
  assert.equal(withRuntimeAdminPassword(phone).admin_password, "second-password");
});

test("legacy bridge receives the managed password while desktop credentials stay local", async t => {
  managedPassword(t, "managed-password");
  const payloads = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    payloads.push(JSON.parse(options.body).payload);
    return Response.json({ result: { ok: true } });
  });
  for (const vendor of ["polycom", "yealink", "audiocodes"]) {
    const phone = { vendor, id: "fixture", local_bridge_id: "fixture-bridge", admin_password: "old-password" };
    assert.equal(bridgeRegistryAdminPassword({ ...phone, cti_mode: "local_bridge" }), "managed-password");
    assert.equal(bridgeRegistryAdminPassword({ ...phone, cti_mode: "desktop_bridge" }), undefined);
    await executeCtiAction({ ...phone, settings: { cti_mode: "desktop_bridge" } }, "status");
    assert.equal(Object.hasOwn(payloads.at(-1), "admin_password"), false);
    if (vendor !== "audiocodes") {
      await executeCtiAction({ ...phone, settings: { cti_mode: "local_bridge" } }, "status");
      assert.equal(payloads.at(-1).admin_password, "managed-password");
    }
  }
});
