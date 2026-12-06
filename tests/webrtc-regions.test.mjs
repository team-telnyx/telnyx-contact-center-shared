import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { WEBRTC_ACCEPTED_REGIONS, WEBRTC_REGION_VALUES, normalizeWebrtcRegion, webrtcRegionOptions } from "../lib/telephony/webrtc-regions.mjs";
import { DEFAULT_WIDGET_CONFIG, parseWidgetConfig, publicWidgetConfig } from "../lib/widgets/config.js";

const { Region, TelnyxRTC } = createRequire(import.meta.url)("@telnyx/webrtc");

test("shared region catalog covers every installed SDK region, including its deprecated alias", () => {
  assert.deepEqual([...WEBRTC_ACCEPTED_REGIONS].sort(), ["auto", ...Object.values(Region)].sort());
  assert.equal(normalizeWebrtcRegion(" SOUTH-ASIA "), "south-asia");
  assert.equal(normalizeWebrtcRegion(" IN "), "in");
  assert.deepEqual(webrtcRegionOptions("auto"), {});
  assert.deepEqual(webrtcRegionOptions("unknown"), {});
});

test("every region survives widget parsing and public projection, preserving the legacy hostname", () => {
  for (const region of WEBRTC_ACCEPTED_REGIONS) {
    const input = structuredClone(DEFAULT_WIDGET_CONFIG);
    input.channels.voice.region = region;
    const parsed = parseWidgetConfig(input);
    assert.equal(parsed.channels.voice.region, normalizeWebrtcRegion(region));
    assert.equal(publicWidgetConfig(parsed).channels.voice.region, normalizeWebrtcRegion(region));
  }
  const invalid = structuredClone(DEFAULT_WIDGET_CONFIG);
  invalid.channels.voice.region = "typo";
  assert.throws(() => parseWidgetConfig(invalid));
});

test("installed SDK warm-up uses the selected regional host without credentials and fails softly", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => { requests.push({ url, options }); return {}; });
  for (const region of WEBRTC_REGION_VALUES) {
    assert.equal(await TelnyxRTC.prepareConnection(webrtcRegionOptions(region)), true);
    const request = requests.at(-1);
    assert.equal(request.url, `https://${region === "auto" ? "" : `${region}.`}rtc.telnyx.com`);
    assert.deepEqual(request.options, { method: "HEAD", mode: "no-cors", cache: "no-store", credentials: "omit" });
  }
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("offline"); });
  assert.equal(await TelnyxRTC.prepareConnection({ region: "in" }), false);
});

test("installed SDK repeats warm-up at 50 seconds and its stop handle cancels future requests", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => { requests++; return {}; });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const stop = TelnyxRTC.keepConnectionWarm({ region: "au" });
  assert.equal(requests, 1);
  t.mock.timers.tick(49_999);
  assert.equal(requests, 1);
  t.mock.timers.tick(1);
  assert.equal(requests, 2);
  stop();
  t.mock.timers.tick(100_000);
  assert.equal(requests, 2);
});
