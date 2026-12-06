import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  agentAssistSttConfigFromClientState,
  prewarmAgentAssistTransport,
} from "../lib/acd/agent-assist-prewarm.mjs";

function encoded(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64");
}

test("Core prewarm reads Agent Assist STT config from transferred client state", () => {
  const config = { enabled: true, transcription_tracks: "both", language: "en-US" };
  assert.deepEqual(
    agentAssistSttConfigFromClientState(encoded({ telnyx_stt_config: config })),
    config,
  );
  assert.equal(agentAssistSttConfigFromClientState("not-base64-json"), null);
});

test("Core prewarms the exact agent transport leg", async () => {
  const calls = [];
  const started = await prewarmAgentAssistTransport({
    callControlId: "transport-leg",
    clientState: encoded({ telnyx_stt_config: { enabled: true } }),
    interactionId: "work-item",
    agentUsername: "agent@example.com",
    prewarm: async (...args) => calls.push(args),
  });

  assert.equal(started, true);
  assert.deepEqual(calls, [[
    "transport-leg",
    { enabled: true },
    "work-item",
    "agent@example.com",
  ]]);
});

test("Core skips prewarm when Agent Assist is disabled", async () => {
  let called = false;
  const started = await prewarmAgentAssistTransport({
    callControlId: "transport-leg",
    clientState: encoded({ telnyx_stt_config: { enabled: false } }),
    interactionId: "work-item",
    agentUsername: "agent@example.com",
    prewarm: async () => { called = true; },
  });
  assert.equal(started, false);
  assert.equal(called, false);
});

test("standalone Node prewarm reads the agent profile and sends a Polish-capable model", async () => {
  const { PgDb } = await import("../lib/pgdb.js");
  const { prewarmTelnyxSttAgentLeg, stopTelnyxSttTranscription } = await import("../lib/telnyx-stt-handler.mjs");
  const previousLookup = PgDb.findUserByUsername;
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.TELNYX_API_KEY;
  const requests = [];
  let lookedUp = null;
  PgDb.findUserByUsername = async (username) => { lookedUp = username; return { language: "pl-PL" }; };
  globalThis.fetch = async (_url, options) => { requests.push(JSON.parse(options.body)); return { ok: true, status: 200 }; };
  process.env.TELNYX_API_KEY = "controlled-test-key";
  try {
    await prewarmTelnyxSttAgentLeg("controlled-profile-prewarm", {
      enabled: true, model: "deepgram/flux", transcription_engine: "Deepgram", language: "en", transcription_tracks: "both",
    }, "controlled-work", "profile-agent");
    assert.equal(lookedUp, "profile-agent");
    assert.equal(requests.length, 1);
    const state = JSON.parse(Buffer.from(requests[0].client_state, "base64").toString());
    assert.equal(state.telnyx_stt_config.language, "pl");
    assert.equal(state.telnyx_stt_config.model, "deepgram/nova-3");
  } finally {
    PgDb.findUserByUsername = previousLookup;
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = previousKey;
    await stopTelnyxSttTranscription("controlled-profile-prewarm");
  }
});

test("connect saga prewarms only when the provider response includes a transport leg id", async () => {
  const source = await readFile(
    new URL("../lib/acd/sagas/connect.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /onAccepted:[\s\S]*agentLegProviderId[\s\S]*prewarmAgentAssistTransport\(\{/);
  assert.match(source, /response\?\.data\?\.call_control_id \|\| null/);
  assert.match(source, /clientState: data\.clientState/);
  assert.match(source, /agentUsername: data\.agentUsername/);
  assert.doesNotMatch(source, /transfer response carries the new agent leg/);
});
