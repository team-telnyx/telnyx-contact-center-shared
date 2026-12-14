import test from "node:test";
import assert from "node:assert/strict";
import { automaticLoginStation } from "../lib/telephony/login-station.mjs";

const web = { id: "personal", kind: "webrtc", enabled: true, shared: false };
const inventory = { canVoice: true, choice: null, stations: [web] };

test("a single available WebRTC station starts automatically", () => {
  assert.equal(automaticLoginStation(inventory), web);
});

test("automatic selection respects voice policy and existing login choices", () => {
  for (const data of [
    { canVoice: false },
    { stations: [] },
    { choice: { kind: "none" } },
    { choice: { kind: "webrtc", station_id: web.id } },
  ])
    assert.equal(automaticLoginStation({ ...inventory, ...data }), null);
});

test("physical and SIP phones keep the picker even if currently unavailable", () => {
  for (const kind of ["deskphone", "sip"]) {
    const phone = { id: "other", kind, enabled: true };
    for (const stations of [[phone], [web, phone], [web, { ...phone, busy: true }]]) {
      assert.equal(automaticLoginStation({ ...inventory, stations }), null);
    }
  }
});

test("a disabled, shared, occupied or takeover station always requires manual review", () => {
  for (const flags of [
    { enabled: false },
    { shared: true },
    { busy: true },
    { can_take_over: true },
    { lease_generation: "lease" },
    { work_state: "wrapup" },
    { work_state: "on_call" },
  ])
    assert.equal(automaticLoginStation({ ...inventory, stations: [{ ...web, ...flags }] }), null);
});
