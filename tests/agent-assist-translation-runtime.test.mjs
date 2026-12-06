import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {loadAgentAssistRouter,waitUntil} from './helpers/agent-assist-router.mjs';
import {resolveTranslationLanguages,transcriptTranslationLanguages,concreteLanguage} from '../lib/agent-assist/translation-languages.mjs';
import {__telnyxSttTestUtils as stt} from '../lib/telnyx-stt-handler.mjs';
import {extractAcdIntakeContext,materializeAcdIntakeState} from '../lib/acd/intake-source.mjs';

function interaction(config={}){return {id:randomUUID(),is_contact_center:true,agent_username:'controlled-agent',metadata:{
  agent_assist_config:{assist_type:'workflows',enable_translation:true,...config},
  original_call_control_id:randomUUID(),agent_call_control_id:randomUUID(),
}};}
function payload(work,track,text,language){return {call_control_id:track==='inbound'?work.metadata.original_call_control_id:work.metadata.agent_call_control_id,
  interaction_id:work.id,transcription_data:{transcript:text,transcription_track:track,is_final:true,speech_final:true,language,timestamp:new Date().toISOString()}};}

test('static caller language and profile language translate both bubbles and persist enhancements',async()=>{
  const work=interaction({caller_language:'en-US'});
  const h=await loadAgentAssistRouter({interaction:work,translate:async x=>({text:x.targetLanguage==='pl'?'Dzień dobry':'Good morning',detectedSourceLanguage:x.sourceLanguage})});
  const first=await h.route(payload(work,'inbound','Hello customer'));
  const second=await h.route(payload(work,'outbound','Witam serdecznie'));
  await waitUntil(()=>h.history.filter(x=>x.transcriptions[0].translation).length===2);
  assert.deepEqual(h.requests.map(x=>[x.sourceLanguage,x.targetLanguage]),[['en','pl'],['pl','en']]);
  assert.deepEqual(h.audio,[]);
  for(const key of [first.transcriptionKey,second.transcriptionKey]) assert.ok(h.events.some(x=>x.transcriptionKey===key&&x.updates?.translation?.text));
  assert.equal(work.metadata.caller_language,'en');assert.equal(work.metadata.agent_language,'pl');
});

test('automatic caller detection survives a concurrent agent reply without using auto as a target',async()=>{
  const work=interaction({caller_language:'auto'});work.metadata.telnyx_stt_config={language:'auto_detect'};
  const h=await loadAgentAssistRouter({interaction:work,translate:async x=>{
    await new Promise(resolve=>setTimeout(resolve,15));
    return {text:x.targetLanguage==='pl'?'Zmiana rezerwacji':'Change reservation',detectedSourceLanguage:x.sourceLanguage==='auto'?'en':x.sourceLanguage};
  }});
  await h.route(payload(work,'inbound','Change my booking','auto_detect'));
  await h.route(payload(work,'outbound','Zmienimy rezerwację','pl'));
  await waitUntil(()=>h.requests.length===2);
  assert.deepEqual(h.requests.map(x=>[x.sourceLanguage,x.targetLanguage]),[['auto','pl'],['pl','en']]);
  assert.ok(h.events.some(x=>x.type==='translation_languages'&&x.metadata.caller_language==='en'));
});

test('provider language is used for automatic mode; static caller language remains authoritative',()=>{
  assert.deepEqual(resolveTranslationLanguages({agent_assist_config:{caller_language:'en'},caller_language:'fr'},'pl-PL','de'),{callerLanguage:'en',agentLanguage:'pl'});
  assert.equal(resolveTranslationLanguages({agent_assist_config:{caller_language:'auto'}},'pl','es').callerLanguage,'es');
  for(const language of ['auto','auto_detect','auto-detect','multi']) assert.equal(concreteLanguage(language),null);
});

test('routing preserves regional language codes while translation normalizes its own inputs',()=>{
  const state=materializeAcdIntakeState({clientState:{caller_language:'en-US',agent_language:'pl-PL'}});
  const intake=extractAcdIntakeContext(state);
  assert.equal(intake.callerLanguage,'en-US');assert.equal(intake.agentLanguage,'pl-PL');
  assert.deepEqual(intake.languages,['en-US','pl-PL']);
  assert.deepEqual(resolveTranslationLanguages(state,'pl-PL'),{callerLanguage:'en',agentLanguage:'pl'});
});

test('header orientation is caller to agent after either speaker and excludes auto aliases',()=>{
  assert.deepEqual(transcriptTranslationLanguages([{isFinal:true,track:'outbound',translation:{text:'Hello',sourceLanguage:'pl',targetLanguage:'en'}}]),{callerLanguage:'en',agentLanguage:'pl'});
  assert.deepEqual(transcriptTranslationLanguages([{isFinal:true,track:'inbound',translation:{text:'Cześć',sourceLanguage:'auto',detectedSourceLanguage:'en',targetLanguage:'pl'}}]),{callerLanguage:'en',agentLanguage:'pl'});
});

test('automatic audio sends each translation to the opposite participant and text precedes audio',async()=>{
  const work=interaction({caller_language:'en',auto_send_response:true});
  const retry={playbackId:randomUUID(),nextChunk:1};
  let h;
  h=await loadAgentAssistRouter({interaction:work,translate:async x=>({text:x.targetLanguage==='pl'?'Dzień dobry':'Good morning',detectedSourceLanguage:x.sourceLanguage}),speak:async()=>{
    assert.ok(h.events.some(x=>x.updates?.translation?.text));return {ok:false,retry};
  }});
  await h.route(payload(work,'inbound','Customer says hello'));
  await h.route(payload(work,'outbound','Agent wita klienta'));
  await waitUntil(()=>h.events.filter(x=>x.updates?.translation?.audioStatus==='failed').length===2);
  assert.deepEqual(h.audio.map(x=>[x[0],x[2]]),[[work.metadata.agent_call_control_id,'pl'],[work.metadata.original_call_control_id,'en']]);
  assert.deepEqual(h.history.at(-1).transcriptions[0].translation.audioRetry,retry);
});

test('disabled translation and assistant speech never synthesize translations',async()=>{
  for(const config of [{enabled:false},{enable_translation:false}]) {
    const work=interaction(config);const h=await loadAgentAssistRouter({interaction:work,translate:()=>{throw Error('Unexpected translation');}});
    await h.route(payload(work,'inbound','Test disabled'));await new Promise(resolve=>setTimeout(resolve,20));assert.equal(h.requests.length,0);
  }
});

test('last-turn analysis and translation persist after hangup without playing audio',async()=>{
  for(const endDuring of ['analysis','translation']) {
    const work=interaction({caller_language:'en',auto_send_response:true,enable_intent_recognition:true,enable_sentiment_analysis:true});
    const h=await loadAgentAssistRouter({interaction:work,
      analyze:async()=>{if(endDuring==='analysis')work.state='completed';return {intent:'reservation',sentiment:'positive'};},
      translate:async()=>{if(endDuring==='translation')work.state='completed';return {text:'Zmiana rezerwacji',detectedSourceLanguage:'en'};},
    });
    await h.route(payload(work,'inbound','Change my reservation','en'));
    await waitUntil(()=>h.history.some(x=>x.transcriptions[0].translation?.audioStatus==='skipped'));
    const saved=h.history.at(-1).transcriptions[0];
    assert.equal(saved.translation.text,'Zmiana rezerwacji');assert.equal(saved.intent,'reservation');assert.equal(saved.sentiment,'positive');assert.equal(h.audio.length,0);
    h.dispose();
  }
});

test('an active caller STT socket changes language without restarting the microphone media fork',async()=>{
  const {startTelnyxSttTranscription,stopTelnyxSttTranscription}=await import('../lib/telnyx-stt-handler.mjs');
  const id=randomUUID();const previousKey=process.env.TELNYX_API_KEY;
  delete process.env.TELNYX_API_KEY;
  const media={clientState:{},getBuffer:()=>[],clearBuffer:()=>{}};
  globalThis.__telnyxSttStreamSessions.set(id,media);
  globalThis.__telnyxSttMediaStreamCommandIds.set(id,'preserved-media-command');
  try{
    const config={enabled:true,transcription_engine:'Deepgram',model:'deepgram/nova-3',language:'en'};
    await startTelnyxSttTranscription(id,config,null,null);
    const first=globalThis.__telnyxSttActiveSessions.get(id).sessions[0];
    await startTelnyxSttTranscription(id,{...config,language:'es'},'work','agent');
    const second=globalThis.__telnyxSttActiveSessions.get(id).sessions[0];
    assert.notEqual(first,second);assert.equal(first.closed,true);
    assert.equal(new URL(second.buildUrl()).searchParams.get('language'),'es');
    assert.equal(media.clientState.telnyx_stt_config.language,'es');
    assert.equal(globalThis.__telnyxSttMediaStreamCommandIds.get(id),'preserved-media-command');
    await startTelnyxSttTranscription(id,{...config,language:'es'},'work','updated-agent');
    assert.equal(globalThis.__telnyxSttActiveSessions.get(id).sessions[0],second);
    assert.equal(second.agentUsername,'updated-agent');
    await startTelnyxSttTranscription(id,{...config,language:'es'});
    assert.equal(second.agentUsername,'updated-agent');assert.equal(second.interactionId,'work');
  }finally{
    await stopTelnyxSttTranscription(id);globalThis.__telnyxSttStreamSessions.delete(id);
    if(previousKey!==undefined)process.env.TELNYX_API_KEY=previousKey;
  }
});

test('STT retains provider language fields and Flux EndOfTurn finality',()=>{
  const frames=[
    {transcript:'Hello',language:'en-US',is_final:true},
    {channel:{alternatives:[{transcript:'Hola',languages:['es','en']}]}},
    {type:'transcription',transcription:{transcript:'Cześć',language_code:'pl'}},
    {channel:{alternatives:[{transcript:'Bonjour',words:[{language:'fr'}]}]}},
  ];
  assert.deepEqual(frames.map(x=>stt.normalizeTranscriptFrame(x).language),['en','es','pl','fr']);
  assert.equal(stt.normalizeTranscriptFrame({transcript:'Hello',language:'auto_detect'}).language,null);
  assert.equal(stt.normalizeTranscriptFrame({type:'TurnInfo',event:'EndOfTurn',transcript:'Hola'}).speechFinal,true);
  assert.equal(stt.normalizeTranscriptFrame({type:'TurnInfo',event:'Update',transcript:'Hola'}).speechFinal,false);
});

test('caller language overrides use model-specific regional codes on the provider socket',()=>{
  assert.equal(stt.normalizeTelnyxSttWebSocketLanguage('Google','latest_long','pl'),'pl-PL');
  assert.equal(stt.normalizeTelnyxSttWebSocketLanguage('Google','latest_long','en'),'en-US');
  assert.equal(stt.normalizeTelnyxSttWebSocketLanguage('Google','latest_long','en-GB'),'en-GB');
  assert.equal(stt.normalizeTelnyxSttWebSocketLanguage('Deepgram','nova-3','pl-PL'),'pl');
  assert.equal(stt.normalizeTelnyxSttWebSocketLanguage('Deepgram','flux-multi','auto_detect'),'auto');
});

test('agent greeting is translated after caller detection without replaying stale audio',async()=>{
  const work=interaction({caller_language:'auto',auto_send_response:true});
  const h=await loadAgentAssistRouter({interaction:work,translate:async x=>({text:x.targetLanguage==='pl'?'Proszę o pomoc':'Hello there',detectedSourceLanguage:x.sourceLanguage==='auto'?'en':x.sourceLanguage})});
  const greeting=await h.route(payload(work,'outbound','Witam, jak mogę pomóc?','pl'));
  await h.route(payload(work,'inbound','Please help me','en'));
  await waitUntil(()=>h.events.some(x=>x.transcriptionKey===greeting.transcriptionKey&&x.updates?.translation?.text));
  assert.equal(h.audio.length,1);
});

test('hangup cleanup discards agent turns waiting for caller language',async()=>{
  const work=interaction({caller_language:'auto'});
  const h=await loadAgentAssistRouter({interaction:work,translate:async()=>({text:'Tłumaczenie klienta',detectedSourceLanguage:'en'})});
  await h.route(payload(work,'outbound','Agent greeting','pl'));
  await waitUntil(()=>h.events.some(x=>x.type==='translation_languages'));
  await new Promise(resolve=>setTimeout(resolve,0));
  h.clearPending(work.id);
  await h.route(payload(work,'inbound','Customer phrase','en'));
  await waitUntil(()=>h.history.some(x=>x.transcriptions[0].translation));
  assert.equal(h.requests.length,1);
  h.dispose();
});

test('empty provider end-of-utterance frame finalizes the last interim instead of losing its translation',()=>{
  const state={};
  stt.normalizeTranscriptFrame({transcript:'Please change my reservation',is_final:false},state);
  const final=stt.normalizeTranscriptFrame({utterance_end:true,transcript:'',is_final:true},state);
  assert.equal(final.transcript,'Please change my reservation');assert.equal(final.speechFinal,true);
  assert.equal(stt.normalizeTranscriptFrame({utterance_end:true,transcript:'',is_final:true},state),null);
});

test('Polish profile uses Nova 3 on the agent leg when the caller selected Flux',async()=>{
  const {agentSttConfigForLanguage}=await import('../lib/telnyx-stt-handler.mjs');
  const config={model:'deepgram/flux',transcription_engine:'Deepgram',language:'en',supported_languages:[{value:'en'}]};
  assert.equal(agentSttConfigForLanguage('pl-PL',config).language,'pl');
  assert.equal(agentSttConfigForLanguage('pl-PL',config).model,'deepgram/nova-3');
  assert.equal(config.model,'deepgram/flux');
  assert.equal(agentSttConfigForLanguage('en-US',config).model,'deepgram/flux');
  assert.equal(agentSttConfigForLanguage('pl',{...config,model:'flux'}).model,'deepgram/nova-3');
});
