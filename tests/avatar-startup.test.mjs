import test from 'node:test';
import assert from 'node:assert/strict';
import { TelnyxAvatarClient } from '../lib/ai/telnyx-avatar-client.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const relaySdp = 'v=0\r\na=group:BUNDLE 0 1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=candidate:1 1 udp 1 192.0.2.1 1234 typ relay\r\n';
function fakePeer(t) {
  class Peer extends EventTarget {
    iceGatheringState = 'gathering';
    constructor(config) { super(); this.config = config; }
    addTransceiver() { return {}; }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
    async setLocalDescription(offer) { this.localDescription = offer; }
    close() { this.closed = true; }
    candidate(sdp) { this.localDescription.sdp = sdp; this.dispatchEvent(new Event('icecandidate')); }
    complete() { this.iceGatheringState = 'complete'; this.dispatchEvent(new Event('icegatheringstatechange')); }
  }
  const globals = { RTCPeerConnection: Peer, RTCRtpSender: { getCapabilities: () => ({ codecs: [] }) }, MediaStream: class { getTracks() { return []; } } };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new TelnyxAvatarClient();
  client.transport = 'webrtc'; client.avatarEnabled = true; client.microphone = { getAudioTracks: () => [{}] };
  const sent = []; client.send = frame => sent.push(frame);
  return { client, sent };
}

test('a usable TURN relay starts BUNDLE without waiting for other interfaces to time out', async t => {
  const { client, sent } = fakePeer(t);
  const ice = [{ urls: ['turn:test:3478?transport=udp', 'turn:test:3478?transport=tcp'] }];
  const pending = client.prepareWebRtc({ ice_servers: ice }, client.generation); await flush();
  assert.deepEqual(client.pc.config, { iceServers: ice, iceTransportPolicy: 'relay', bundlePolicy: 'max-bundle' });
  client.pc.candidate('v=0\r\na=candidate:1 1 udp 1 192.0.2.1 1234 typ host\r\n');
  t.mock.timers.tick(1000); await flush(); assert.equal(sent.length, 0);
  client.pc.candidate(relaySdp); t.mock.timers.tick(499); await flush(); assert.equal(sent.length, 0);
  const bothRelays = relaySdp + 'a=candidate:2 1 udp 1 192.0.2.2 5678 typ relay\r\n';
  client.pc.candidate(bothRelays); t.mock.timers.tick(1); await pending;
  assert.equal(client.pc.iceGatheringState, 'gathering');
  assert.deepEqual(sent, [{ type: 'webrtc.offer', sdp: bothRelays }]);
  client.pc.complete(); t.mock.timers.tick(1000); await flush(); assert.equal(sent.length, 1);
  clearTimeout(client.connectionTimer);
});

test('slow TCP-only relay remains eligible; no offer is sent without a relay', async t => {
  const { client, sent } = fakePeer(t);
  const pending = client.prepareWebRtc({ ice_servers: [] }, client.generation); await flush();
  t.mock.timers.tick(14000); await flush(); assert.equal(sent.length, 0);
  client.pc.candidate(relaySdp); t.mock.timers.tick(500); await pending;
  assert.equal(sent.length, 1); clearTimeout(client.connectionTimer);
});

test('completed gathering sends immediately and still rejects an empty candidate set', async t => {
  const { client, sent } = fakePeer(t);
  const pending = client.prepareWebRtc({ ice_servers: [] }, client.generation); await flush();
  client.pc.candidate(relaySdp); client.pc.complete(); await pending;
  assert.equal(sent.length, 1); clearTimeout(client.connectionTimer);
  client.pc = null;
  const empty = assert.rejects(client.prepareWebRtc({ ice_servers: [] }, client.generation), /Could not reach Telnyx TURN/);
  await flush(); client.pc.complete(); await empty;
});

test('unreachable TURN has a bounded timeout', async t => {
  const { client, sent } = fakePeer(t);
  const pending = assert.rejects(client.prepareWebRtc({ ice_servers: [] }, client.generation), /TURN connection timed out/);
  await flush(); t.mock.timers.tick(45000); await pending;
  assert.equal(sent.length, 0); assert.equal(client.cancelIce, null);
});

test('cancelling during relay collection cannot send a delayed offer', async t => {
  const { client, sent } = fakePeer(t);
  const pending = assert.rejects(client.prepareWebRtc({ ice_servers: [] }, client.generation), /cancelled/);
  await flush(); client.pc.candidate(relaySdp); client.closeMedia(); await pending;
  t.mock.timers.tick(45000); await flush(); assert.equal(sent.length, 0);
});

test('audio then video attach the same stream once and only start video when present', async () => {
  const client = new TelnyxAvatarClient(); let videoPresent = false, assignments = 0, plays = 0, stream;
  client.stream = { getVideoTracks: () => videoPresent ? [{}] : [] };
  const video = { get srcObject() { return stream; }, set srcObject(value) { assignments++; stream = value; }, play: async () => { plays++; } };
  client.attachVideo(video); await flush(); assert.equal(plays, 0);
  videoPresent = true; client.attachVideo(video); client.attachVideo(video); await flush();
  assert.equal(assignments, 1); assert.equal(plays, 1); assert.equal(video.muted, true);
});

test('play AbortError is not reported as an autoplay restriction', async () => {
  const client = new TelnyxAvatarClient(); client.stream = { getVideoTracks: () => [{}] };
  const states = []; client.on('avatar.playback', state => states.push(state));
  client.attachVideo({ play: async () => { throw new DOMException('New load request', 'AbortError'); } });
  await flush(); assert(!states.includes('blocked'));
});

test('late play rejection after detach cannot show a resume button', async () => {
  const client = new TelnyxAvatarClient(); client.stream = { getVideoTracks: () => [{}] };
  const states = []; client.on('avatar.playback', state => states.push(state));
  let reject; client.attachVideo({ play: () => new Promise((_, fail) => { reject = fail; }) });
  await flush(); client.attachVideo(null); reject(new DOMException('Blocked', 'NotAllowedError'));
  await flush(); assert(!states.includes('blocked'));
});

test('successful muted video does not hide a suspended audio context', async () => {
  const client = new TelnyxAvatarClient(); client.stream = { getVideoTracks: () => [{}] };
  client.context = { state: 'suspended', async resume() { this.state = 'running'; } };
  const states = []; client.on('avatar.playback', state => states.push(state));
  client.attachVideo({ play: async () => {} }); await flush(); assert.equal(states.at(-1), 'blocked');
  await client.resumePlayback(); assert.equal(states.at(-1), 'playing');
});
