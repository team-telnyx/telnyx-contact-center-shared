"use client";

import { TelnyxRTC } from '@telnyx/webrtc';
import { decodeVoiceEndpointResponse as decode } from './endpoint-response.mjs';
import { webrtcRegionOptions } from './webrtc-regions.mjs';

const path = '/api/telephony/stations/takeover';
let prepared = null;
const earlyCalls = new WeakMap();
const stopBuffering = new WeakMap();
// Consumers call this immediately AFTER attaching their notification handler.
// The provider receiving the SDK is earlier than the React render that attaches it.
export function preparedWebRtcCalls(client) {
  stopBuffering.get(client)?.();
  stopBuffering.delete(client);
  return [...(earlyCalls.get(client)?.values() || [])]
    .filter(call => !['destroy','hangup','purge'].includes(String(call.state).toLowerCase()));
}
export function takePreparedWebRtcClient(id) {
  if (prepared?.id !== id) return null;
  const value = prepared;
  prepared = null;
  value.stopWatching(true);
  return value;
}

// Keep the already-connected SDK instance across the login screen / portal transition.
// A different credential means preparation cannot steal the previous SDK's registration.
export async function takeOverWebRtcPhone(station) {
  let region = process.env.NEXT_PUBLIC_TELNYX_WEBRTC_REGION || 'auto';
  try { region = localStorage.getItem('webrtc.region') || region; } catch (_) {}
  const regionOptions = webrtcRegionOptions(region);
  // No credentials or microphone are needed to warm the selected signaling host.
  // Do not delay the takeover if this best-effort request fails.
  void TelnyxRTC.prepareConnection(regionOptions);
  const media = await navigator.mediaDevices.getUserMedia({ audio: true });
  media.getTracks().forEach(track => track.stop());
  const deviceId = crypto.randomUUID();
  const attempt = await decode(await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stationId: station.id, expectedLeaseGeneration: station.lease_generation, deviceId }) }));
  const headers = { 'Content-Type': 'application/json', 'X-CC-Endpoint-Token': attempt.registration.token };
  let client, ready = false, stopWatching = () => {};
  try {
    client = new TelnyxRTC({ login_token: attempt.loginToken, keepConnectionAliveOnSocketClose: true, maxReconnectAttempts: 10,
      ...regionOptions,
      ringbackFile: '/audio/ringback.mp3', ringtoneFile: '/audio/ringtone.mp3' });
    earlyCalls.set(client, new Map());
    const notification = event => { if (event.type === 'callUpdate' && event.call) earlyCalls.get(client).set(event.call.id, event.call); };
    const onReady = () => { ready = true; };
    const onClose = () => { ready = false; };
    stopBuffering.set(client, () => client.off('telnyx.notification', notification));
    client.on('telnyx.notification', notification);
    client.on('telnyx.ready', onReady);
    client.on('telnyx.socket.close', onClose);
    stopWatching = (keepBuffering = false) => {
      if (!keepBuffering) { stopBuffering.get(client)?.(); stopBuffering.delete(client); }
      client.off('telnyx.ready', onReady);
      client.off('telnyx.socket.close', onClose);
    };
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer); client.off('telnyx.ready', success); client.off('telnyx.error', failure);
        error ? reject(error) : resolve();
      };
      const success = () => finish();
      const failure = () => finish(new Error('Could not connect WebRTC. The previous phone is unchanged.'));
      const timer = setTimeout(() => finish(new Error('WebRTC connection timed out. The previous phone is unchanged.')), 20000);
      client.on('telnyx.ready', success); client.on('telnyx.error', failure);
      Promise.resolve(client.connect()).catch(failure);
    });
    if (!ready) throw new Error('WebRTC disconnected. Please try again.');
    let result;
    try {
      result = await decode(await fetch(path, { method: 'PUT', headers, body: JSON.stringify({ ready: true }) }));
    } catch (error) {
      // A lost response is ambiguous. Cancellation serializes with commit and returns
      // the committed selection if it already succeeded, without revoking that phone.
      const outcome = await decode(await fetch(path, { method: 'DELETE', headers }));
      if (!outcome.committed) throw error;
      result = outcome;
    }
    prepared = { id: attempt.registration.id, client, get ready() { return ready; }, stopWatching };
    sessionStorage.setItem('cc.voice.device', deviceId);
    return result;
  } catch (error) {
    const outcome = await decode(await fetch(path, { method: 'DELETE', headers })).catch(() => null);
    if (outcome?.committed && client) {
      prepared = { id: attempt.registration.id, client, get ready() { return ready; }, stopWatching };
      sessionStorage.setItem('cc.voice.device', deviceId);
      return outcome;
    }
    stopWatching();
    client?.clearReconnectToken?.();
    await Promise.resolve(client?.disconnect?.()).catch(() => {});
    throw error;
  }
}
