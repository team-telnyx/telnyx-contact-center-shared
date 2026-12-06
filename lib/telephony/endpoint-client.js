"use client";

import { decodeVoiceEndpointResponse as decode } from "./endpoint-response.mjs";

let registration = null;
let current = null;
let pending = null;
let epoch = 0;
let loginChoice = null;
const listeners = new Set();
const path = "/api/contact-center/agent/voice-endpoints";
const publish = () => { for (const listener of listeners) listener(current); };
export function subscribeVoiceEndpoints(listener) { listeners.add(listener); listener(current); return () => listeners.delete(listener); }
export function voiceEndpointSnapshot() { return current; }
export function voiceEndpointRegistration() { return registration; }
export function setVoiceLoginChoice(value) { loginChoice=value; publish(); }
export function voiceLoginChoice() { return loginChoice; }
export function browserVoiceDeviceId() {
  let id=sessionStorage.getItem('cc.voice.device');
  if (!id) { id=crypto.randomUUID();sessionStorage.setItem('cc.voice.device',id); }
  return id;
}
export function adoptStationRegistration(value) {
  epoch++;pending=null;registration=value.registration;current=value;loginChoice=value.choice;publish();
}
export function resetVoiceEndpoint() { epoch++; registration=null; current=null; pending=null; publish(); }

export async function ensureVoiceEndpoint() {
  if (registration) return registration;
  if (pending) return pending;
  const version=epoch;
  pending=(async () => {
    const deviceId=browserVoiceDeviceId();
    if (!loginChoice) {
      const state=await decode(await fetch('/api/telephony/stations',{cache:'no-store'}));
      if (version!==epoch) throw new Error('Voice session changed');
      loginChoice=state.choice;
      publish();
    }
    if (loginChoice?.kind === 'none') return { kind:'none' };
    if (['deskphone','sip'].includes(loginChoice?.kind)) {
      const value=await decode(await fetch('/api/telephony/stations',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({stationId:loginChoice.station_id,deviceId})}));
      if(version!==epoch)throw new Error('Voice session changed');
      registration=value.registration;current=value;publish();return registration;
    }
    const value=await decode(await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({deviceId,kind:'web',label:'Computer'})}));
    if (version!==epoch) throw new Error('Voice session changed');
    registration=value.registration; current=value; publish();
    return registration;
  })();
  try { return await pending; } finally { if(version===epoch) pending=null; }
}
export async function refreshVoiceEndpoints() {
  const version=epoch;
  const value=await decode(await fetch(path,{cache:'no-store'}));
  if (version===epoch && (!current || BigInt(value.generation)>=BigInt(current.generation))) {
    if (value.choice?.kind === 'none' && value.choice.no_voice_reason === 'webrtc_taken_over') {
      loginChoice=value.choice; registration=null; pending=null; epoch++;
    }
    current=value; publish();
  }
  return value;
}
export async function selectVoiceEndpoint(endpointId) {
  const value=await decode(await fetch(path,{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({endpointId,expectedGeneration:current?.generation})}));
  current=value; publish(); return value;
}
export function voiceFetch(url, options={}) {
  const headers=new Headers(options.headers);
  if (registration) headers.set('X-CC-Endpoint-Token',registration.token);
  if (current) headers.set('X-CC-Voice-Generation',current.generation);
  return fetch(url,{...options,headers});
}
// The server retires a browser tab's connection after a day unused. A tab that wakes up after
// that registers again, once, instead of reading the refusal as "voice is not permitted".
export async function requestVoiceToken() {
  const request=() => voiceFetch('/api/voice/token',{method:'POST',credentials:'include',cache:'no-store'});
  const response=await request();
  if (response.status!==403 || !registration) return response;
  const body=await response.clone().json().catch(() => ({}));
  if (body.code!=='VOICE_ENDPOINT_REVOKED') return response;
  await refreshVoiceEndpoints();
  if (loginChoice?.kind === 'none') return response;
  resetVoiceEndpoint();
  await ensureVoiceEndpoint();
  return request();
}
export async function withdrawVoiceEndpoint() {
  if (!registration) return;
  await decode(await voiceFetch(path,{method:'DELETE'}));
  resetVoiceEndpoint();
}
