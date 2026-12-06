import test from 'node:test';
import assert from 'node:assert/strict';

test('remote hold never masquerades as the local user pressing Hold',()=>{
  for(const call of [{Ref:'a',CallState:'remote_hold'},{Ref:'a',CallState:'held',LocalHeld:false}]){
    const state=nativePhoneState({call:[call]});
    assert.equal(state.isLocallyHeld,false);assert.equal(state.isConnected,true);
    assert.equal(nativeActionAllowed(state,'resume'),false);assert.equal(nativeActionAllowed(state,'hold'),true);
    for(const action of ['mute','unmute','send_dtmf'])assert.equal(nativeActionAllowed(state,action),false);
  }
});
import { existsSync } from 'node:fs';
import { nativePhoneState, nativeActionAllowed, nativePhoneChangeKey } from '../lib/telephony/native-phone-state.mjs';
import { PHONE_MODEL_CATALOG, modelCatalogEntry } from '../lib/hardphones/model-catalog.mjs';
const observe=(state,extra={})=>nativePhoneState({call:[{CallHandle:'42',CallState:state,...extra}]});
test('incoming, outgoing, connected and held device observations expose appropriate controls',()=>{
 const ringing=observe('Ringing',{Type:'Incoming'});assert.equal(ringing.status,'ringing');assert.ok(nativeActionAllowed(ringing,'answer'));assert.equal(nativeActionAllowed(ringing,'hold'),false);
 const outgoing=observe('RingBack',{Type:'Outgoing'});assert.equal(outgoing.status,'dialing');assert.equal(nativeActionAllowed(outgoing,'answer'),false);assert.ok(nativeActionAllowed(outgoing,'hangup'));
 const active=observe('Connected',{Muted:'1',RemotePartyNumber:'+15555550100'});assert.equal(active.status,'active');assert.equal(active.isMuted,true);assert.ok(nativeActionAllowed(active,'hold'));assert.ok(nativeActionAllowed(active,'send_dtmf'));
 const held=observe('Held');assert.equal(held.status,'held');assert.ok(nativeActionAllowed(held,'resume'));assert.equal(nativeActionAllowed(held,'mute'),false);assert.equal(nativeActionAllowed(held,'send_dtmf'),false);
});
test('unknown, ambiguous, idle and unidentifiable calls cannot be controlled',()=>{
 for(const state of [nativePhoneState({call:null}),nativePhoneState({call:null},{callStateKnown:false}),observe('UnrecognizedState'),nativePhoneState({call:[{CallState:'Connected'}]}),nativePhoneState({call:[{Ref:'1',CallState:'Connected'},{Ref:'2',CallState:'Ringing'}]})]){
  for(const action of ['answer','hangup','hold','resume','mute','unmute','send_dtmf','dial','transfer'])assert.equal(nativeActionAllowed(state,action),false);
 }
 assert.equal(nativePhoneState({call:null},{callStateKnown:false}).status,'unknown');
});
test('ended observations are excluded; mute absence remains unknown',()=>{
 assert.equal(observe('Disconnected').status,'idle');assert.equal(observe('Connected').isMuted,null);assert.equal(observe('Connected',{Muted:'0'}).isMuted,false);
});
test('all shared catalog images have corresponding compact thumbnails and previews',()=>{
 let count=0;
 for(const [vendor,models] of Object.entries(PHONE_MODEL_CATALOG))for(const [model,entry] of Object.entries(models)){
  assert.ok(entry.image,`${vendor} ${model}`);
  const shared=modelCatalogEntry(vendor,model);
  for(const file of [shared.image,shared.thumbnail,shared.preview])assert.ok(existsSync(new URL('../public'+file,import.meta.url)),file);
  count++;
 }
 assert.ok(count>=60);
 assert.equal(modelCatalogEntry('Polycom','VVX300').thumbnail,modelCatalogEntry('poly','VVX 300').thumbnail);
 assert.equal(modelCatalogEntry('Yealink','SIP-T22P').model,'T22P');
 assert.equal(modelCatalogEntry('AudioCodes','440 HD').model,'440HD');
 assert.equal(modelCatalogEntry('polycom','Rove 40').image,'/images/hardphones/studio-v2/source/poly-rove-40.png');
 assert.equal(modelCatalogEntry('polycom','not-a-real-model'),null);
});

test('remote resume restores media controls and invalidates the toolbar observation',()=>{
 const remote={ok:true,call:[{Ref:'a',CallState:'held',LocalHeld:false,Muted:false}]};
 const resumed={...remote,call:[{...remote.call[0],CallState:'connected'}]};
 assert.notEqual(nativePhoneChangeKey(remote),nativePhoneChangeKey(resumed));
 for(const action of ['mute','unmute','send_dtmf'])assert.equal(nativeActionAllowed(nativePhoneState(resumed),action),true);
});
