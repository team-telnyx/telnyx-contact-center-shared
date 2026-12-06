import { test } from "node:test";
import assert from "node:assert/strict";
import { avatarClientFrame, createTelnyxAvatarRelay } from "../lib/ai/telnyx-avatar-relay.mjs";
import http from "node:http";
import { once, EventEmitter } from "node:events";
import { WebSocket } from "ws";
import { assertTelnyxAvatarAssistant, telnyxAvatarSettings } from "../lib/ai/telnyx-avatar.mjs";
import { assertAvatarSessionAllowed } from "../lib/ai/avatar-extensions.mjs";
import { normalizeAIMediaSettings, publicAIMediaSettings } from "../lib/ai/avatar-config.mjs";
import { createDefaultWidgetConfig, parseWidgetConfig } from "../lib/widgets/config.js";
import { telnyxAvatarSocketUrl } from "../lib/ai/telnyx-avatar-socket-url.mjs";
import { TelnyxAvatarClient } from "../lib/ai/telnyx-avatar-client.mjs";

const avatar = { enabled: true, provider: "telnyx", avatarId: "elena", backgroundId: "office", avatarModel: "foxtrot-1" };
const voice = { avatar, assistantVersionId: "main" };
const assistant = { voice_settings: { voice: "Telnyx.Ultra.test" }, avatar_settings: telnyxAvatarSettings(avatar) };

test("Telnyx is the new default; explicit HeyGen and Anam configurations survive", () => {
  assert.equal(createDefaultWidgetConfig().channels.voice.avatar.provider, "telnyx");
  for (const provider of ["heygen", "anam"]) {
    const config = createDefaultWidgetConfig(); config.channels.voice.avatar.provider = provider;
    config.channels.voice.avatar.avatarId = "513fd1b7-7ef9-466d-9af2-344e51eeb833";
    assert.equal(parseWidgetConfig(config).channels.voice.avatar.provider, provider);
    assert.equal(normalizeAIMediaSettings(config.channels.voice.avatar).avatarId, config.channels.voice.avatar.avatarId);
  }
  assert.equal(normalizeAIMediaSettings(avatar).avatarId, "elena");
  assert.equal(publicAIMediaSettings(avatar).avatarConfig.provider, "telnyx");
  assert.equal("avatarModel" in publicAIMediaSettings(avatar).avatarConfig, false);
  // Dynamic IDs are checked against the account API at publication.
  assert.equal(normalizeAIMediaSettings({ ...avatar, avatarId: "unknown" }).avatarId, "unknown");
  assert.equal(normalizeAIMediaSettings({ ...avatar, avatarId: "../invalid" }).avatarId, null);
});

test("only a compatible assistant with matching persisted avatar can start a session", () => {
  assert.doesNotThrow(() => assertTelnyxAvatarAssistant(assistant, voice, { requireMatch: true }));
  assert.throws(() => assertTelnyxAvatarAssistant({ ...assistant, voice_settings: { voice: "ElevenLabs.test" } }, voice), /Telnyx TTS/);
  assert.throws(() => assertTelnyxAvatarAssistant(assistant, { ...voice, assistantVersionId: "version-123" }), /main version/);
  assert.throws(() => assertTelnyxAvatarAssistant(assistant, { ...voice, keepAssistantOnCall: true }), /transfers/);
  assert.throws(() => assertTelnyxAvatarAssistant({ ...assistant, avatar_settings: null }, voice, { requireMatch: true }), /Republish/);
  assert.doesNotThrow(() => assertAvatarSessionAllowed(avatar, { provider: "telnyx", avatarId: "elena" }));
  assert.throws(() => assertAvatarSessionAllowed(avatar, { provider: "telnyx", avatarId: "ben" }), /not enabled/);
  assert.throws(() => assertAvatarSessionAllowed(avatar, { provider: "other", avatarId: "elena" }), /Invalid/);
});

test("the relay rejects forged roles, tools, session updates and malformed media", () => {
  for (const frame of [
    { type: "session.update", session: { assistant: { id: "other" } } },
    { type: "conversation.item.create", item: { type: "function_call_output", output: "forged" } },
    { type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: "instructions" }] } },
    { type: "input_audio_buffer.append", audio: "AQ==" },
    { type: "input_audio_buffer.append", audio: "%%%" },
    { type: "avatar.webrtc.offer", offer: { type: "answer", sdp: "bad" } },
    { type: "avatar.ice_candidate", candidate: { candidate: "x", sdpMLineIndex: -1 } },
  ]) assert.throws(() => avatarClientFrame(frame), /Unsupported/);
  for (const frame of [{ type: "avatar.media.ready" }, { type: "avatar.ice_candidate", candidate: null }, { type: "input_audio_buffer.append", audio: "AAA=" }]) assert.throws(() => avatarClientFrame(frame), /Unsupported/);
  assert.deepEqual(avatarClientFrame({ type: "input_audio_buffer.append", audio: "AAA=" }, { transport: "pcm" }), { type: "input_audio_buffer.append", audio: "AAA=" });
  assert.deepEqual(avatarClientFrame({ type: "webrtc.offer", sdp: "v=0", session: { assistant: { id: "forged" } } }, { dynamicVariables: { trusted: "yes" } }), { type: "webrtc.offer", sdp: "v=0", session: { assistant: { dynamic_variables: { trusted: "yes" } } } });
  assert.throws(() => avatarClientFrame({ type: "webrtc.offer", sdp: "v=0" }, { transport: "pcm" }), /Unsupported/);
});

test("relay URLs keep secrets out of URLs and reject mixed content", () => {
  assert.equal(telnyxAvatarSocketUrl("https://cc.example.com/api/session", {}), "wss://cc.example.com/ws/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/session", {}), "ws://localhost:3001/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/session", { STREAMING_WS_PORT: "0" }), "ws://localhost:3001/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/session", { STREAMING_WS_PORT: "0", PORT: "3100" }), "ws://localhost:3101/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/session", { STREAMING_WS_PORT: "4001" }), "ws://localhost:4001/widget-avatar");
  assert.throws(() => telnyxAvatarSocketUrl("https://cc.example.com", { WS_BASE_URL: "ws://relay.example.com" }));
  assert.throws(() => telnyxAvatarSocketUrl("https://cc.example.com", { WS_BASE_URL: "wss://relay.example.com?secret=bad" }));
});

test("a page opened on localhost uses this machine's relay, not the WS_BASE_URL tunnel", () => {
  // With WS_BASE_URL pointing at a development tunnel, a Test AI Agent page on
  // localhost was sent to the tunnel. The tunnel was down or led to another
  // Contact Center instance, which could not verify the token: "Could not
  // authorize this call".
  const env = { WS_BASE_URL: "wss://tunnel-ws.example.com", STREAMING_WS_PORT: "3001" };
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/x", env, { pageOrigin: "http://localhost:3000" }), "ws://localhost:3001/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("http://0.0.0.0:3000/api/x", env, { pageOrigin: "http://127.0.0.1:3000" }), "ws://127.0.0.1:3001/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/x", { WS_BASE_URL: "wss://tunnel-ws.example.com" }, { pageOrigin: "http://[::1]:3100" }), "ws://[::1]:3101/widget-avatar");
  // A page on the public (tunnel) address and the public widget keep WS_BASE_URL.
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/x", env, { pageOrigin: "https://tunnel.example.com" }), "wss://tunnel-ws.example.com/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("http://localhost:3000/api/x", env), "wss://tunnel-ws.example.com/widget-avatar");
  assert.equal(telnyxAvatarSocketUrl("https://cc.example.com/api/x", env, { pageOrigin: "not a url" }), "wss://tunnel-ws.example.com/widget-avatar");
});

test("native avatar messages accept the widget's full 8000-character input", () => {
  const message = (length) => ({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: "a".repeat(length) }] } });
  for (const length of [4001, 8000]) assert.deepEqual(avatarClientFrame(message(length)), message(length));
  assert.throws(() => avatarClientFrame(message(8001)), /Unsupported/);
});

test("nonfatal rendering failure preserves WebRTC audio and never enables PCM", async () => {
  const client = new TelnyxAvatarClient(); client.active = true; client.transport = "webrtc";
  const peer = client.pc = { sentinel: true }; client.microphone = { sentinel: true };
  let detached = 0, played = 0, fallback = 0;
  client.closeMedia = () => { detached++; }; client.playPcm = () => { played++; };
  client.on("avatar.unavailable", () => { fallback++; });
  await client.receive({ type: "avatar.error", error: { fatal: false } });
  await client.receive({ type: "response.output_audio.delta", delta: "must-not-play" });
  assert.equal(client.pc, peer); assert.equal(detached, 0); assert.equal(played, 0); assert.equal(fallback, 1);
  assert.equal(client.active, true); assert.equal(client.microphone.sentinel, true);
  await client.receive({ type: "avatar.updated", state: "active" }); assert.equal(client.fallback, false);
  await assert.rejects(client.receive({ type: "avatar.error", error: { fatal: true, message: "Unavailable" } }), /Unavailable/);
});

test("GPT Live text rejection updates capabilities without ending the conversation", async () => {
  const client = new TelnyxAvatarClient(); client.active = true;
  let warnings = 0; client.on("conversation.warning", () => warnings++);
  await client.receive({ type: "error", error: { code: "live_text_turn_unsupported" } });
  assert.equal(client.capabilities.textInput, false); assert.equal(client.active, true); assert.equal(warnings, 1);
  assert.throws(() => client.sendConversationMessage("hello"), /spoken/);
});

test("autoplay denial keeps the call alive and offers a resume action", async () => {
  const client = new TelnyxAvatarClient(); client.active = true; client.stream = { getVideoTracks: () => [{}] };
  const phases = []; client.on("avatar.playback", state => phases.push(state));
  const video = { play: async () => { throw new DOMException("gesture required", "NotAllowedError"); } };
  client.attachVideo(video); await new Promise(resolve => setImmediate(resolve));
  assert.equal(video.muted, true); assert.deepEqual(phases, ["blocked"]); assert.equal(client.active, true);
  let resumed = false; client.context = { resume: async () => { resumed = true; } }; video.play = async () => {};
  await client.resumePlayback(); assert.equal(resumed, true); assert.equal(phases.at(-1), "playing");
});

test("client reports abnormal socket closure and accepts an ordered session end", async (t) => {
  let socket, stopped = 0;
  const node = () => ({ connect() { return this; }, disconnect() {} });
  const globals = {
    AudioContext: class {
      sampleRate = 16000;
      audioWorklet = { addModule: async () => {} };
      async resume() {}
      async close() { this.state = "closed"; }
      createGain() { return { ...node(), gain: {} }; }
      createMediaStreamSource() { return node(); }
    },
    AudioWorkletNode: class { port = {}; connect() { return this; } disconnect() {} },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped++; } }] }) } },
    WebSocket: class {
      static OPEN = 1;
      readyState = 1;
      bufferedAmount = 0;
      constructor() { socket = this; setImmediate(() => this.onopen?.()); }
      send() { setImmediate(() => this.onmessage?.({ data: JSON.stringify({ type: "session.created", session: { audio: { output: { format: { rate: 16000 } } } } }) })); }
      close(code) { this.readyState = 3; this.closeCode = code; }
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; });
  }
  for (const normal of [false, true]) {
    const client = new TelnyxAvatarClient();
    const errors = [];
    client.on("agent.error", error => errors.push(error));
    await client.startConversation({ avatarSession: async () => ({ url: "ws://test", token: "test", publicId: "widget" }) });
    assert.equal(client.active, true);
    if (normal) socket.onmessage({ data: JSON.stringify({ type: "session.ended" }) });
    socket.onclose({ code: normal ? 1000 : 1011 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(errors.length, normal ? 0 : 1);
    assert.equal(client.active, false);
    assert.equal(client.socket, null);
    assert.equal(client.context, null);
    assert.equal(socket.closeCode, normal ? 1000 : 4000);
  }
  assert.equal(stopped, 2);
});

test("relay distinguishes upstream and client failures from a final session.ended frame", async (t) => {
  const config = { channels: { voice: { ...voice, enabled: true, assistantId: "trusted-assistant" } } };
  const row = { id: "session", public_id: "widget", assistant_id: "trusted-assistant", runtime_kind: "ai_voice", runtime_state: "starting", widget_enabled: true, config, current_config: config, context: {} };
  let upstream, terminalState, persisted, writeBarrier;
  const db = { query: async (sql, params) => {
    if (sql.startsWith("WITH ended AS")) { if (writeBarrier) await writeBarrier; terminalState = params[1]; persisted(); }
    return { rowCount: 1 };
  } };
  const relay = createTelnyxAvatarRelay({ pool: () => db, apiKey: () => "test-key", readSession: async () => row, request: async () => assistant,
    openUpstream: () => {
      upstream = new EventEmitter(); upstream.readyState = WebSocket.OPEN; upstream.bufferedAmount = 0;
      upstream.send = () => {}; upstream.close = () => {}; upstream.terminate = () => {};
      const socket = upstream;
      setImmediate(() => { socket.emit("open"); socket.emit("message", JSON.stringify({ type: "session.created", session: { conversation_id: "provider-id" } })); });
      return socket;
    },
  });
  const server = http.createServer(); server.on("upgrade", (req, socket, head) => relay.upgrade(req, socket, head));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { relay.close(); await new Promise(resolve => server.close(resolve)); });
  for (const mode of ["upstream_failure", "client_failure", "ended", "shutdown"]) {
    const normal = mode === "ended";
    const saved = new Promise(resolve => { persisted = resolve; });
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    t.after(() => client.terminate());
    await once(client, "open");
    client.send(JSON.stringify({ type: "widget.authenticate", publicId: "widget", token: "test-session" }));
    await once(client, "message");
    const closed = once(client, "close");
    const frames = []; client.on("message", raw => frames.push(JSON.parse(raw).type));
    if (normal) upstream.emit("message", JSON.stringify({ type: "session.ended" }));
    let shutdown, releaseWrite, drained = false;
    if (mode === "shutdown") {
      writeBarrier = new Promise(resolve => { releaseWrite = resolve; });
      shutdown = relay.close().then(() => { drained = true; });
    } else if (mode === "client_failure") client.close(4000, "Avatar client failed");
    else upstream.emit("close", 1000);
    assert.equal((await closed)[0], normal ? 1000 : mode === "client_failure" ? 4000 : mode === "shutdown" ? 1001 : 1011);
    if (shutdown) {
      assert.equal(drained, false, "socket closure must not bypass a pending terminal write");
      releaseWrite(); await shutdown;
    }
    await saved;
    assert.equal(terminalState, normal ? "completed" : "failed");
    assert.deepEqual(frames, normal ? ["session.ended"] : []);
  }
});

test("relay admission rejects invalid scope and replay before opening Telnyx", async (t) => {
  const config = { channels: { voice: { ...voice, enabled: true, assistantId: "trusted-assistant" } } };
  const row = { id: "session", public_id: "widget", assistant_id: "trusted-assistant", runtime_kind: "ai_voice", runtime_state: "starting", widget_enabled: true, config, current_config: config, context: {} };
  let claimed = false, opens = 0;
  const forwarded = [];
  const db = { query: async (sql) => {
    if (sql.includes("provider_conversation_id='avatar:starting'")) { const acquired = !claimed; claimed = true; return { rowCount: acquired ? 1 : 0 }; }
    return { rowCount: 1 };
  } };
  const relay = createTelnyxAvatarRelay({ pool: () => db, apiKey: () => "server-only-key",
    readSession: async (_, token) => { if (token !== "valid") throw new Error("Expired"); return row; },
    request: async () => assistant,
    openUpstream: (url, options) => {
      opens++;
      assert.match(url, /trusted-assistant\/conversation\?transport=webrtc/);
      assert.equal(options.headers.Authorization, "Bearer server-only-key");
      const socket = new EventEmitter(); socket.readyState = WebSocket.OPEN; socket.bufferedAmount = 0;
      socket.send = (data) => forwarded.push(JSON.parse(data)); socket.close = () => {}; socket.terminate = () => {};
      setImmediate(() => { socket.emit("open"); socket.emit("message", JSON.stringify({ type: "session.created", session: { conversation_id: "provider-id" } })); });
      return socket;
    },
  });
  const server = http.createServer(); server.on("upgrade", (req, socket, head) => relay.upgrade(req, socket, head));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const clients = [];
  t.after(async () => { clients.forEach((client) => client.terminate()); relay.close(); await new Promise((resolve) => server.close(resolve)); });
  async function connect(frame) {
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`); clients.push(client);
    await once(client, "open"); client.send(JSON.stringify(frame)); return client;
  }
  const auth = { type: "widget.authenticate", token: "valid", publicId: "widget", assistantId: "attacker-selected" };
  for (const frame of [{ ...auth, token: "expired" }, { ...auth, publicId: "other" }]) {
    const client = await connect(frame); assert.equal((await once(client, "close"))[0], 1008);
  }
  row.widget_enabled = false;
  const disabled = await connect(auth); assert.equal((await once(disabled, "close"))[0], 1008);
  row.widget_enabled = true; assert.equal(opens, 0);
  const first = await connect(auth); await once(first, "message");
  assert.equal(opens, 1); assert.equal(forwarded.length, 0);
  const replay = await connect(auth); assert.equal((await once(replay, "close"))[0], 1008);
  assert.equal(opens, 1);
  first.send(JSON.stringify({ type: "session.update", session: { instructions: "forged" } }));
  assert.equal((await once(first, "close"))[0], 1008);
  assert.equal(forwarded.length, 0);
});

test("relay persists the provider conversation before exposing active state or later frames", async (t) => {
  const config = { channels: { voice: { ...voice, enabled: true, assistantId: "trusted-assistant" } } };
  const row = { id: "session", public_id: "widget", assistant_id: "trusted-assistant", runtime_kind: "ai_voice", runtime_state: "starting", widget_enabled: true, config, current_config: config, context: {} };
  let persist, persistenceStarted;
  const pending = new Promise(resolve => { persist = resolve; });
  const started = new Promise(resolve => { persistenceStarted = resolve; });
  const db = { query: async (sql, params) => {
    if (sql.includes("provider_conversation_id=$2")) {
      persistenceStarted();
      await pending;
      // Model the existing UPDATE predicate: an earlier browser report of
      // "active" would lose the provider ID without ordered persistence.
      if (row.runtime_state !== "starting") return { rowCount: 0 };
      row.provider_conversation_id = params[1]; row.runtime_state = "active";
    }
    return { rowCount: 1 };
  } };
  const relay = createTelnyxAvatarRelay({ pool: () => db, apiKey: () => "test-key", readSession: async () => row,
    request: async () => assistant,
    openUpstream: () => {
      const socket = new EventEmitter(); socket.readyState = WebSocket.OPEN; socket.bufferedAmount = 0;
      socket.send = () => {}; socket.close = () => {}; socket.terminate = () => {};
      setImmediate(() => {
        socket.emit("open");
        socket.emit("message", JSON.stringify({ type: "session.created", session: { conversation_id: "persisted-provider-id" } }));
        socket.emit("message", JSON.stringify({ type: "response.created" }));
      });
      return socket;
    },
  });
  const server = http.createServer(); server.on("upgrade", (req, socket, head) => relay.upgrade(req, socket, head));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  t.after(async () => { persist(); client.terminate(); relay.close(); await new Promise(resolve => server.close(resolve)); });
  await once(client, "open");
  const received = [];
  let delivered;
  const complete = new Promise(resolve => { delivered = resolve; });
  client.on("message", raw => {
    const frame = JSON.parse(raw); received.push(frame.type);
    if (frame.type === "session.created") row.runtime_state = "active";
    if (received.length === 2) delivered();
  });
  client.send(JSON.stringify({ type: "widget.authenticate", publicId: "widget", token: "test-session" }));
  await started;
  // A WebSocket round trip proves delivery was held, without a timing sleep.
  client.ping(); await once(client, "pong");
  assert.deepEqual(received, []);
  persist(); await complete;
  assert.equal(row.provider_conversation_id, "persisted-provider-id");
  assert.deepEqual(received, ["session.created", "response.created"]);
});
