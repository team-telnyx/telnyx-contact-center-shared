import { StreamingPcm16MonoResampler } from "./avatar-audio-pipeline.mjs";

function pcm16Base64(pcm) {
  let binary = "";
  for (let offset = 0; offset < pcm.length; offset += 8192) binary += String.fromCharCode.apply(null, pcm.subarray(offset, offset + 8192));
  return btoa(binary);
}

// The same small event surface as TelnyxAIAgent lets the existing widget keep
// its transcript, call controls, session reporting, and expanded avatar layout.
export class TelnyxAvatarClient {
  constructor() {
    this.listeners = new Map(); this.generation = 0; this.isAuthenticated = false;
    this.held = false; this.sources = new Set(); this.nextAudioTime = 0;
    this.capabilities = { textInput: true };
  }
  on(name, fn) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name).add(fn); }
  off(name, fn) { this.listeners.get(name)?.delete(fn); }
  emit(name, value) { for (const fn of this.listeners.get(name) || []) fn(value); }
  async connect() { this.isAuthenticated = true; this.sessionId = "widget-avatar"; this.emit("agent.connected"); }
  async disconnect() { await this.endConversation(); this.isAuthenticated = false; }
  attachVideo(element) {
    if (this.video && this.video !== element) this.video.onplaying = null;
    this.video = element;
    if (element) {
      // Audio has one independent Web Audio playback path, including fallback.
      element.muted = true;
      // Reassigning even the same stream aborts a pending play() with AbortError.
      // Audio and video arrive separately; wait for video before starting it.
      if (element.srcObject !== (this.stream || null)) element.srcObject = this.stream || null;
      element.onplaying = () => {
        if (this.video !== element) return;
        this.videoPlaybackBlocked = false; this.reportPlayback();
      };
      if (this.stream?.getVideoTracks().length) void this.playVideo();
    }
  }
  reportPlayback() {
    this.emit("avatar.playback", this.videoPlaybackBlocked || ["suspended", "interrupted"].includes(this.context?.state) ? "blocked" : "playing");
  }
  async playVideo() {
    const element = this.video, stream = this.stream, generation = this.generation;
    if (!element || !stream || !stream.getVideoTracks().length) return;
    if (this.videoPlay?.element === element && this.videoPlay.stream === stream) return this.videoPlay.promise;
    const attempt = { element, stream };
    this.videoPlay = attempt;
    const current = () => generation === this.generation && element === this.video && stream === this.stream;
    attempt.promise = Promise.resolve().then(() => element.play()).then(() => {
      if (current()) { this.videoPlaybackBlocked = false; this.reportPlayback(); }
    }).catch(error => {
      // A new load, re-render or hangup may cancel play(). Only an actual
      // autoplay denial needs a user gesture; AbortError is not that denial.
      if (current() && error.name === "NotAllowedError") { this.videoPlaybackBlocked = true; this.reportPlayback(); }
    }).finally(() => { if (this.videoPlay === attempt) this.videoPlay = null; });
    return attempt.promise;
  }
  setPlaybackHeld(held) {
    this.held = Boolean(held);
    if (this.gain) this.gain.gain.value = this.held ? 0 : 1;
  }
  async resumePlayback() {
    try {
      await this.context?.resume();
      await this.playVideo();
      this.reportPlayback();
    } catch (error) { this.reportPlayback(); throw error; }
  }
  send(frame) {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error("Avatar connection is not ready");
    if (this.socket.bufferedAmount > 128000) {
      if (frame.type === "input_audio_buffer.append") return;
      throw new Error("The call connection is too slow. Try again.");
    }
    this.socket.send(JSON.stringify(frame));
  }
  // capture: "microphone" streams the browser microphone (default); "none" opens
  // the conversation without any capture so the caller can push PCM16 frames
  // through appendInputAudio (the workflow voice test injects synthesized speech).
  async startConversation({ avatarSession, capture = "microphone", inputStream, beforeConnect, playback = true }) {
    await this.endConversation();
    const generation = ++this.generation;
    this.ending = false; this.fallback = false; this.mediaReady = false; this.active = false; this.conversationId = null;
    this.beforeConnect = beforeConnect;
    this.callId = null; this.capabilities = { textInput: true }; this.videoPlaybackBlocked = false;
    this.emit("avatar.phase", "starting");
    const stale = () => generation !== this.generation;
    try {
      const context = this.context = new AudioContext();
      context.onstatechange = () => { if (!stale() && context.state !== "closed") this.reportPlayback(); };
      // A browser may require a fresh gesture after asynchronous setup. Keep
      // signaling alive and expose a resume action instead of losing the call.
      if (context.state === "suspended") this.emit("avatar.playback", "blocked");
      void context.resume().then(() => { if (!stale()) this.reportPlayback(); }).catch(() => { if (!stale()) this.reportPlayback(); });
      this.gain = context.createGain(); this.gain.gain.value = this.held ? 0 : 1;
      if (playback) this.gain.connect(context.destination);
      if (context.createMediaStreamDestination) {
        this.playbackDestination = context.createMediaStreamDestination();
        this.gain.connect(this.playbackDestination); this.playbackStream = this.playbackDestination.stream;
      }
      if (inputStream) {
        this.microphone = new MediaStream(inputStream.getAudioTracks().map(track => track.clone()));
      } else if (capture === "microphone") {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        if (stale()) { stream.getTracks().forEach((track) => track.stop()); return; }
        this.microphone = stream;
      }
      const session = await avatarSession();
      if (stale()) return;
      this.transport = session.transport || (session.avatarEnabled === false ? "pcm" : "webrtc");
      if (!["pcm", "webrtc"].includes(this.transport)) throw new Error("Unsupported assistant transport");
      this.fallback = session.avatarEnabled === false;
      this.avatarEnabled = session.avatarEnabled !== false;
      this.setCapabilities(session.capabilities);
      if (this.transport === "pcm" && this.microphone) {
        await context.audioWorklet.addModule("/audio/telnyx-avatar-input.js");
        if (stale()) return;
        this.input = context.createMediaStreamSource(this.microphone);
        this.worklet = new AudioWorkletNode(context, "telnyx-avatar-input");
        const resampler = new StreamingPcm16MonoResampler({ sampleRate: context.sampleRate, channels: 1 }, 16000);
        this.worklet.port.onmessage = ({ data }) => {
          if (!this.active || stale()) return;
          const bytes = new Uint8Array(data.length * 2), view = new DataView(bytes.buffer);
          for (let i = 0; i < data.length; i++) view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(data[i] * 32768))), true);
          const pcm = resampler.push(bytes);
          if (!pcm.length) return;
          try { this.send({ type: "input_audio_buffer.append", audio: pcm16Base64(pcm) }); } catch (error) { this.fail(error); }
        };
        this.input.connect(this.worklet).connect(context.destination); // Worklet output is silence.
      }
      // Only the intentional PCM path starts immediately after authentication.
      // WebRTC waits for the room playback gate before sending its SDP offer.
      if (this.transport === "pcm") await this.beforeConnect?.();
      if (stale()) return;
      await new Promise((resolve, reject) => {
        this.resolveStart = resolve; this.rejectStart = reject;
        this.setupTimer = setTimeout(() => this.fail(new Error("Avatar preparation timed out")), 125000);
        const socket = this.socket = new WebSocket(session.url);
        let delivery = Promise.resolve();
        socket.onopen = () => { if (!stale()) this.send({ type: session.authentication || "widget.authenticate", token: session.token, ...(session.publicId ? { publicId: session.publicId } : {}) }); };
        socket.onmessage = ({ data }) => {
          delivery = delivery.then(() => stale() ? undefined : this.receive(JSON.parse(data), generation)).catch((error) => { if (!stale()) this.fail(error); });
        };
        socket.onerror = () => { if (!stale()) this.fail(new Error("Avatar connection failed")); };
        socket.onclose = (event) => {
          // Let queued terminal frames finish before interpreting the close.
          void delivery.then(() => {
            if (stale() || this.ending) return;
            if (event.code !== 1000 || !this.active) this.fail(new Error("Avatar service unavailable"));
            else void this.endConversation();
          });
        };
      });
    } catch (error) {
      if (!stale()) await this.endConversation();
      throw error;
    }
  }
  // Push one PCM16 mono 16 kHz chunk as the caller's voice. Only valid while the
  // conversation is active; congested uploads are dropped by send() like the
  // microphone path.
  appendInputAudio(pcm) {
    if (!this.active) throw new Error("Conversation not ready");
    if (this.transport !== "pcm") throw new Error("WebRTC input requires an audio track");
    if (!(pcm instanceof Uint8Array) || !pcm.length || pcm.length % 2) throw new Error("Invalid PCM16 audio");
    this.send({ type: "input_audio_buffer.append", audio: pcm16Base64(pcm) });
  }
  setCapabilities(capabilities) {
    if (!capabilities) return;
    this.capabilities = { textInput: capabilities.textInput !== false, images: capabilities.images === true };
    this.emit("conversation.capabilities", this.capabilities);
  }
  async prepareWebRtc(frame, generation) {
    if (this.transport !== "webrtc" || this.pc) throw new Error("Unexpected WebRTC configuration");
    const pc = this.pc = new RTCPeerConnection({ iceServers: frame.ice_servers, iceTransportPolicy: "relay", bundlePolicy: "max-bundle" });
    const stale = () => generation !== this.generation;
    this.stream = new MediaStream();
    pc.ontrack = ({ track }) => {
      if (stale()) return;
      this.stream.addTrack(track);
      if (track.kind === "audio") {
        this.remoteInput?.disconnect();
        this.remoteInput = this.context.createMediaStreamSource(new MediaStream([track]));
        this.remoteInput.connect(this.gain);
      }
      if (this.video) this.attachVideo(this.video);
      this.emit("avatar.stream", this.stream);
    };
    pc.onconnectionstatechange = () => {
      if (stale()) return;
      if (pc.connectionState === "failed") this.fail(new Error("Assistant media connection failed. Start a new call."));
      if (pc.connectionState === "connected") clearTimeout(this.connectionTimer);
    };
    if (!this.microphone?.getAudioTracks().length) {
      this.silentInput = this.context.createMediaStreamDestination();
      this.silence = this.context.createConstantSource(); this.silence.offset.value = 0;
      this.silence.connect(this.silentInput); this.silence.start();
      this.microphone = this.silentInput.stream;
    }
    const audio = pc.addTransceiver(this.microphone.getAudioTracks()[0], { direction: "sendrecv", streams: [this.microphone] });
    const opus = RTCRtpSender.getCapabilities?.("audio")?.codecs.filter(codec => codec.mimeType.toLowerCase() === "audio/opus");
    if (opus?.length) audio.setCodecPreferences?.(opus);
    if (this.avatarEnabled) {
      const video = pc.addTransceiver("video", { direction: "recvonly" });
      const vp8 = RTCRtpSender.getCapabilities?.("video")?.codecs.filter(codec => codec.mimeType.toLowerCase() === "video/vp8");
      if (vp8?.length) video.setCodecPreferences?.(vp8);
    }
    await pc.setLocalDescription(await pc.createOffer());
    if (stale()) return;
    await new Promise((resolve, reject) => {
      if (pc.iceGatheringState === "complete") return resolve();
      let relayTimer;
      // TURN allocations on unused network interfaces can take 40 seconds to
      // time out after a usable relay is already in the SDP. Send one candidate-
      // bearing offer after a short collection window, not trickled candidates.
      // max-bundle makes that relay usable for both audio and video. Retain all
      // provider UDP/TCP URLs and the longer timeout when no relay is available.
      const hasRelay = () => / typ relay(?:\s|$)/m.test(pc.localDescription?.sdp || "");
      const finish = error => {
        clearTimeout(this.iceTimer); clearTimeout(relayTimer);
        pc.removeEventListener("icegatheringstatechange", changed); pc.removeEventListener("icecandidate", candidate);
        this.cancelIce = null; error ? reject(error) : resolve();
      };
      const changed = () => { if (pc.iceGatheringState === "complete") finish(); };
      const candidate = () => { if (!relayTimer && hasRelay()) relayTimer = setTimeout(() => finish(), 500); };
      this.cancelIce = () => finish(new Error("Conversation cancelled"));
      this.iceTimer = setTimeout(() => finish(new Error("Assistant TURN connection timed out")), 45000);
      pc.addEventListener("icegatheringstatechange", changed);
      pc.addEventListener("icecandidate", candidate);
      candidate();
    });
    if (stale()) return;
    if (!/ typ relay(?:\s|$)/m.test(pc.localDescription.sdp)) throw new Error("Could not reach Telnyx TURN. Check your network and try again.");
    await this.beforeConnect?.();
    if (stale()) return;
    this.send({ type: "webrtc.offer", sdp: pc.localDescription.sdp });
    this.connectionTimer = setTimeout(() => this.fail(new Error("Assistant media connection timed out")), 20000);
  }
  async receive(frame, generation) {
    // Every upstream frame is also exposed raw, so callers can run their own
    // turn logic on the documented Telnyx events without re-deriving them from
    // the simplified agent/user state events below.
    this.emit("assistant.event", frame);
    if (frame.type === "webrtc.config") {
      await this.prepareWebRtc(frame, generation);
    } else if (frame.type === "webrtc.answer") {
      if (this.transport !== "webrtc" || !this.pc) throw new Error("Unexpected WebRTC answer");
      this.callId = frame.call_id || null;
      await this.pc.setRemoteDescription({ type: "answer", sdp: frame.sdp });
    } else if (frame.type === "avatar.updated") {
      if (["unavailable", "off"].includes(frame.state)) this.useAudioFallback(frame.state === "off" ? null : "Avatar media unavailable");
      else if (frame.state === "active") { this.fallback = false; this.emit("avatar.phase", "ready"); }
      else if (frame.state === "starting") this.emit("avatar.phase", "starting");
    } else if (frame.type === "session.created") {
      const rate = frame.session?.audio?.output?.format?.rate;
      if (this.transport === "pcm" && (!Number.isFinite(rate) || rate < 8000 || rate > 96000)) throw new Error("Unsupported assistant audio format");
      this.setCapabilities(frame.session?.capabilities);
      this.outputRate = rate; this.active = true; this.conversationId = frame.session?.conversation_id || null;
      clearTimeout(this.setupTimer);
      this.call = { state: "active", rtcCallId: this.callId, localStream: this.microphone, remoteStream: this.stream, muteAudio: () => this.microphone?.getAudioTracks().forEach((track) => { track.enabled = false; }), unmuteAudio: () => this.microphone?.getAudioTracks().forEach((track) => { track.enabled = true; }) };
      this.emit("conversation.update", { call: this.call });
      this.emit("conversation.agent.state", { state: "listening" });
      this.resolveStart?.(); this.resolveStart = null; this.rejectStart = null;
    } else if (frame.type === "avatar.error") {
      if (frame.error?.fatal === false) {
        this.useAudioFallback(frame.error?.message || "Avatar provider degraded to audio");
      } else throw new Error(frame.error?.message || "Avatar unavailable");
    } else if (frame.type === "error") {
      if (frame.error?.code === "live_text_turn_unsupported") {
        this.setCapabilities({ ...this.capabilities, textInput: false });
        this.emit("conversation.warning", "This assistant accepts spoken requests. Text input is unavailable during this call.");
        return;
      }
      throw new Error(frame.error?.message || "Assistant request failed");
    } else if (frame.type === "response.output_audio.delta") {
      if (this.transport === "pcm") this.playPcm(frame.delta);
    } else if (frame.type === "response.output_audio_transcript.delta") {
      const itemId = frame.item_id || frame.response_id || "assistant";
      this.emit("transcript.item", { id: itemId, role: "assistant", content: frame.delta || "", timestamp: new Date().toISOString() });
      this.emit("conversation.agent.state", { state: "speaking", itemId });
    } else if (frame.type === "conversation.item.input_audio_transcription.completed") {
      this.emit("conversation.user.state", { state: "idle" });
      this.emit("transcript.item", { id: frame.item_id || crypto.randomUUID(), role: "user", content: frame.transcript || "", timestamp: new Date().toISOString() });
      this.emit("conversation.agent.state", { state: "thinking" });
    } else if (frame.type === "input_audio_buffer.speech_started") {
      this.clearPcm(); this.emit("conversation.agent.state", { state: "listening" });
      this.emit("conversation.user.state", { state: "speaking" });
    } else if (frame.type === "input_audio_buffer.speech_stopped") {
      this.emit("conversation.user.state", { state: "transcribing" });
    } else if (frame.type === "response.created") {
      this.emit("conversation.agent.state", { state: "thinking" });
    } else if (frame.type === "response.done") {
      this.emit("conversation.agent.state", { state: "listening" });
    } else if (frame.type === "session.ended") {
      await this.endConversation();
    }
  }
  useAudioFallback(reason = "Avatar media unavailable") {
    if (this.fallback) return;
    this.fallbackReason = reason;
    this.fallback = true;
    // Rendering degradation leaves RTP audio on the same peer and track.
    if (this.transport !== "webrtc") { this.closeMedia(); this.clearPcm(); }
    this.emit("avatar.unavailable", "audio_only");
  }
  playPcm(encoded) {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    if (!bytes.length || bytes.length % 2) return;
    const buffer = this.context.createBuffer(1, bytes.length / 2, this.outputRate), view = new DataView(bytes.buffer);
    for (let i = 0; i < buffer.length; i++) buffer.getChannelData(0)[i] = view.getInt16(i * 2, true) / 32768;
    const start = Math.max(this.context.currentTime + 0.02, this.nextAudioTime);
    // Telnyx can generate a spoken answer much faster than real-time playback.
    // A normal paragraph can queue over 15 seconds; that is not a network error.
    // Keep a bounded queue to prevent an unbounded response consuming memory.
    if (start + buffer.duration - this.context.currentTime > 120) throw new Error("The assistant's response is too long to play. Try a shorter request.");
    const source = this.context.createBufferSource(); source.buffer = buffer; source.connect(this.gain);
    this.sources.add(source); source.onended = () => { this.sources.delete(source); source.disconnect(); };
    source.start(start); this.nextAudioTime = start + buffer.duration;
  }
  clearPcm() { for (const source of this.sources) { try { source.stop(); } catch {} source.disconnect(); } this.sources.clear(); this.nextAudioTime = 0; }
  sendConversationMessage(text) {
    if (!this.active) throw new Error("Conversation not ready");
    if (this.capabilities.textInput === false) throw Object.assign(new Error("This assistant accepts spoken requests. Text input is unavailable during this call."), { code: "live_text_turn_unsupported", fatal: false });
    this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
  }
  closeMedia() {
    this.cancelIce?.(); this.cancelIce = null; clearTimeout(this.connectionTimer);
    this.videoPlay = null; this.videoPlaybackBlocked = false;
    this.remoteInput?.disconnect(); this.remoteInput = null;
    if (this.pc) { this.pc.onconnectionstatechange = null; this.pc.onicecandidate = null; this.pc.ontrack = null; this.pc.close(); this.pc = null; }
    this.stream?.getTracks().forEach((track) => track.stop()); this.stream = null;
    if (this.video) { this.video.onplaying = null; this.video.pause(); this.video.srcObject = null; }
  }
  fail(error) {
    if (this.ending) return;
    // An error listener may synchronously disconnect. Preserve the original
    // startup failure before that teardown can replace it with "cancelled".
    this.rejectStart?.(error); this.rejectStart = null; this.resolveStart = null;
    this.emit("agent.error", error);
    void this.endConversation({ failed: true });
  }
  async endConversation({ failed = false } = {}) {
    this.ending = true; this.generation += 1; clearTimeout(this.setupTimer); clearTimeout(this.connectionTimer);
    this.rejectStart?.(new Error("Conversation cancelled")); this.rejectStart = null; this.resolveStart = null;
    const active = this.active; this.active = false;
    // Browser WebSockets allow application codes in 3000–4999, not 1011.
    if (this.socket) { this.socket.onopen = null; this.socket.onmessage = null; this.socket.onclose = null; this.socket.onerror = null; this.socket.close(failed ? 4000 : 1000, failed ? "Avatar client failed" : "Call ended"); this.socket = null; }
    this.closeMedia(); this.clearPcm();
    this.playbackStream?.getTracks().forEach((track) => track.stop()); this.playbackStream = null;
    this.playbackDestination?.disconnect(); this.playbackDestination = null;
    this.microphone?.getTracks().forEach((track) => track.stop()); this.microphone = null;
    this.silence?.stop(); this.silence?.disconnect(); this.silence = null;
    this.silentInput?.disconnect(); this.silentInput = null;
    if (this.worklet) { this.worklet.port.onmessage = null; this.worklet.disconnect(); this.worklet = null; }
    this.input?.disconnect(); this.input = null;
    const context = this.context; this.context = null;
    if (context && context.state !== "closed") await context.close();
    this.emit("avatar.playback", "idle");
    this.emit("avatar.phase", "idle");
    this.emit("conversation.user.state", { state: "idle" });
    this.emit("conversation.agent.state", { state: "listening" });
    if (active) this.emit("conversation.update", { call: { state: "hangup" } });
  }
}
