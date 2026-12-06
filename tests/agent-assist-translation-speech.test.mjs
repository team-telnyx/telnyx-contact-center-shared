import test from 'node:test';
import assert from 'node:assert/strict';
import {enqueueTranslationSpeech} from '../lib/agent-assist/translation-speech.mjs';
import {recipientVoiceOptions} from '../lib/agent-assist/translation-languages.mjs';
import {chooseTranslationVoice} from '../lib/agent-assist/translation-voices.mjs';
import {inheritedVoiceLanguage} from '../lib/agent-assist/inherited-voice-language.mjs';
import {loadRoute} from './helpers/route-harness.mjs';
import {randomUUID} from 'node:crypto';

const voices = [
  {id:'Telnyx.Ultra.english', name:'English',language:'en-US'}, {id:'Telnyx.Ultra.polish',name:'Polish',language:'pl-PL'},
  {id:'Telnyx.Ultra.mexico',name:'Mexican',language:'es-MX'}, {id:'Telnyx.Ultra.spain',name:'Spanish',language:'es-ES'},
  {id:'azure.pl-PL-Zofia',name:'Zofia',language:'pl-PL'},
  {id:'Google.gemini-2.5-flash.Achernar', name:'Achernar', language:'en-US', languages:['pl-PL','es']}
];
const catalogOrSpeak = handler => (url, options) => url.includes('/text-to-speech/voices')
  ? Promise.resolve({ok:true,json:async()=>({voices})}) : handler(url,options);

test('translation speech uses the provider queue and preserves microphones and call-flow state',async()=>{
  const originalFetch=globalThis.fetch; const requests=[];
  globalThis.fetch=catalogOrSpeak(async(url,options)=>{requests.push({url,body:JSON.parse(options.body)});return {ok:true};});
  try {
    assert.equal((await enqueueTranslationSpeech('agent','Dzień dobry','pl')).ok,true);
    await enqueueTranslationSpeech('agent','Druga wypowiedź','pl');
    await enqueueTranslationSpeech('caller','Good morning','en');
    assert.equal(requests.length,3);
    assert.ok(requests.every(x=>x.url.endsWith('/actions/speak')&&x.body.target_legs==='self'));
    assert.ok(requests.every(x=>!Object.hasOwn(x.body,'client_state')&&!Object.hasOwn(x.body,'stop')));
    assert.deepEqual(requests.map(x=>x.body.language),['pl-PL','pl-PL','en-US']);
    assert.equal(new Set(requests.map(x=>x.body.command_id)).size,3);
    assert.equal(requests[1].body.payload,'Druga wypowiedź');
    const routed=[];
    const {handleAcdMediaEvent}=await loadRoute('lib/acd/media-events.mjs',{
      '../contact-center/speak-queue.js':{isTranscriptionSuppressed:()=>false},
      '../agent-assist-transcription-router.mjs':{routeAgentAssistTranscription:async event=>{routed.push(event);return {handled:true};}},
    });
    await handleAcdMediaEvent('call.transcription',{call_control_id:'agent',transcription_data:{transcription_track:'outbound',transcript:'Immediate agent reply'}});
    assert.equal(routed.length,1,'translation audio must not time-mute the agent reply');
  }finally{globalThis.fetch=originalFetch;}
});

test('translation speech failure is reported without stopping transcription',async()=>{
  const originalFetch=globalThis.fetch;let calls=0;
  globalThis.fetch=catalogOrSpeak(async(url)=>{assert.match(url,/\/actions\/speak$/);calls++;return {ok:false,status:422};});
  try {
    assert.equal((await enqueueTranslationSpeech('failed','Test speech','en')).ok,false);
    assert.equal((await enqueueTranslationSpeech('failed','Test speech','auto_detect')).ok,false);
    assert.equal(calls,1);
  }finally{globalThis.fetch=originalFetch;}
});

test('agent and caller use independent preferences and a same-language Ultra default', () => {
  const agent={language:'pl-PL',translation_voice:'azure.pl-PL-Zofia'};
  const metadata={agent_assist_config:{caller_language:'es-MX',caller_translation_voices:{es:'Telnyx.Ultra.spain'}}};
  const resolve=(lang,leg) => {
    const {locale,preference}=recipientVoiceOptions(lang,leg,agent,metadata);
    return chooseTranslationVoice(voices,locale,preference)?.id;
  };
  assert.equal(resolve('pl','agent'),'azure.pl-PL-Zofia');
  assert.equal(resolve('es','caller'),'Telnyx.Ultra.spain');
  assert.equal(chooseTranslationVoice(voices,'es-MX','obsolete-or-incompatible').id,'Telnyx.Ultra.mexico');
  assert.equal(chooseTranslationVoice(voices,'pl','Telnyx.Ultra.english').id,'Telnyx.Ultra.polish');
  assert.equal(chooseTranslationVoice(voices,'el'),null);
});

test('static upstream language, dynamic values and divergent call-flow paths',()=>{
  const n=(id,type,config={})=>({id,data:{nodeType:type,config}});
  const nodes=[n('a','answer',{telnyx_stt_language:'es'}),n('b','transcription_start',{transcription_engine_config:{language:'pl'}}),n('middle','speak'),n('assist','agent_assist')];
  const edges=[{source:'a',target:'middle'},{source:'middle',target:'assist'}];
  assert.equal(inheritedVoiceLanguage(nodes,edges,'assist'),'es');
  assert.equal(inheritedVoiceLanguage(nodes,[...edges,{source:'b',target:'assist'}],'assist'),null);
  nodes[0].data.config.telnyx_stt_language_source='variable';
  assert.equal(inheritedVoiceLanguage(nodes,edges,'assist'),null);
});

test('partial playback retries only the remaining suffix and keeps the timed-out command id',async()=>{
  const originalFetch=globalThis.fetch;const requests=[];let fail=true;
  const text='This is a controlled translation sentence with enough words to create multiple audio fragments. '.repeat(12);
  globalThis.fetch=catalogOrSpeak(async(_url,options)=>{
    requests.push(JSON.parse(options.body));
    if(fail&&requests.length===2)throw new Error('Timed out after sending');
    return {ok:true};
  });
  try{
    const initial=await enqueueTranslationSpeech('recipient',text,'en');
    assert.equal(initial.ok,false);assert.equal(initial.retry.nextChunk,1);
    fail=false;
    assert.equal((await enqueueTranslationSpeech('recipient',text,'en',initial.retry)).ok,true);
    assert.equal(requests[2].command_id,requests[1].command_id);
    assert.equal(requests[2].payload,requests[1].payload);
    assert.equal(requests.filter(x=>x.command_id===requests[0].command_id).length,1,'accepted first chunk must not be resent');
    const priorIds=new Set(requests.map(x=>x.command_id));
    const count=requests.length;
    await enqueueTranslationSpeech('recipient',text,'en');
    assert.ok(requests.slice(count).every(x=>!priorIds.has(x.command_id)),'intentional new playback uses new IDs');
  }finally{globalThis.fetch=originalFetch;}
});

test('manual playback API preserves automatic retry progress across another provider rejection',async()=>{
  const received=[];const playbackId=randomUUID();
  const {POST}=await loadRoute('app/api/agent-assist/workflow/speak-translation/route.js',{
    'next-auth':{getServerSession:async()=>({user:{username:'agent',roles:[]}})},
    '@/app/api/auth/[...nextauth]/route':{authOptions:{}},
    '@/lib/authz/guard':{withPermission:(_permission,handler)=>handler},
    '@/lib/postgres.mjs':{getPostgresPool:()=>({query:async()=>({rows:[{agent_username:'agent',metadata:{original_call_control_id:'caller',agent_call_control_id:'recipient'}}]})})},
    '@/lib/agent-assist/translation-languages.mjs':{recipientVoiceOptions},
    '@/lib/agent-assist/translation-speech.mjs':{enqueueTranslationSpeech:async(...args)=>{received.push(args);return {ok:false,error:'HTTP 503',retry:{playbackId,nextChunk:2}};}},
    '@/lib/agent-assist/logging.mjs':{translationLogger:{error:()=>{}},agentAssistRuntimePayload:x=>x},
  });
  const response=await POST({json:async()=>({interactionId:'work',sourceCallControlId:'caller',text:'Translated speech',targetLanguage:'pl',retry:{playbackId,nextChunk:1}})});
  assert.equal(response.status,500);
  assert.deepEqual(received[0],['recipient','Translated speech','pl',{playbackId,nextChunk:1},{locale:'pl',preference:undefined}]);
  assert.deepEqual(response.body.retry,{playbackId,nextChunk:2});
});

test('Google translation sends the selected multilingual voice and an inline audio payload to the recipient', async () => {
  const {normalizeCatalogVoice} = await import('../lib/speech/voice-catalog.mjs');
  const raw = voices.find(v => v.id.startsWith('Google.'));
  const voice = normalizeCatalogVoice(raw);
  assert.equal(voice.model, 'gemini-2.5-flash');
  assert.equal(chooseTranslationVoice([voice], 'pl', voice.id).language, 'pl-PL');
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    if (url.includes('/text-to-speech/voices')) return Response.json({voices:[raw]});
    calls.push({url, body:JSON.parse(options.body)});
    if (url.endsWith('/text-to-speech/speech')) return new Response(new Uint8Array([1,2,3]), {headers:{'Content-Type':'audio/mpeg'}});
    return Response.json({data:{result:'ok'}});
  };
  try {
    const result = await enqueueTranslationSpeech('google-recipient', 'Dzień dobry.', 'pl', {}, {preference:voice.id});
    assert.equal(result.ok,true);
    assert.equal(calls[0].body.voice, voice.id);
    assert.equal(calls[0].body.language, 'pl-PL');
    assert.match(calls[1].url,/\/actions\/playback_start$/);
    assert.equal(calls[1].body.playback_content,'AQID');
    assert.equal(calls[1].body.target_legs,'self');
    assert.equal(calls[1].body.stop,undefined);
  } finally {globalThis.fetch = originalFetch;}
});

test('standalone speech excludes realtime voices and the unavailable Mateo reference across FishAudio models', async () => {
  const {standaloneVoiceIssue} = await import('../lib/speech/voice-catalog.mjs');
  for (const id of ['PersonaPlex.NATM0', 'OpenAILive.bossa', 'NemotronVoiceChat.Aria']) {
    assert.match(standaloneVoiceIssue(id), /realtime AI assistant/);
  }
  for (const model of ['s1', 's2-pro', 's2.1-pro']) {
    assert.match(standaloneVoiceIssue(`FishAudio.${model}.35199d5438854f5d9157c500479ab684`), /Mateo/);
    assert.equal(standaloneVoiceIssue(`FishAudio.${model}.933563129e564b19a115bedd57b7406a`), null);
  }
});

test('language menus display the locale region, recognize provider aliases and sort displayed labels', async () => {
  const {languageOptionPresentation} = await import('../lib/speech/language-presentation.mjs');
  const {sortSpeechOptions} = await import('../lib/speech/catalog-order.mjs');
  const option = (value, label) => languageOptionPresentation({value, label}, 'en-US');
  assert.equal(option('pt-PT', 'Português').flag, '🇵🇹');
  assert.equal(option('pt-BR', 'Brazilian Portuguese').flag, '🇧🇷');
  assert.equal(option('Chinese,Yue', 'Chinese,Yue').flag, '🇭🇰');
  assert.equal(option('de-DE', 'Deutsch').label, 'Deutsch');
  assert.equal(option('es', 'es').label, 'Spanish');
  const unsorted = [{label:'Voice 12', value:'a'}, {label:'Ágata', value:'z'}, {label:'voice 2',value:'c'}];
  assert.deepEqual(sortSpeechOptions(unsorted,'pl-PL').map(x => x.value), ['z','c','a']);
  assert.equal(unsorted[0].value, 'a');
});

test('ElevenLabs sends the recipient’s saved reference to both the voice catalog and Call Control', async () => {
  const ref = 'test-caller-elevenlabs';
  const voice = 'ElevenLabs.Test.Spanish';
  const options = recipientVoiceOptions('es', 'caller', {translation_voice_api_key_ref:'test-agent-key'}, {
    agent_assist_config:{caller_translation_voices:{es:voice}, caller_translation_voice_api_key_refs:{es:ref}},
  });
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const endpoint = new URL(url);
    if (endpoint.pathname.endsWith('/voices')) {
      if (endpoint.searchParams.get('provider') === 'elevenlabs') {
        assert.equal(endpoint.searchParams.get('elevenlabs_api_key_ref'), ref);
        return Response.json({voices:[{id:voice, name:'Test', language:'es'}]});
      }
      return Response.json({voices});
    }
    calls.push(JSON.parse(init.body));
    return Response.json({});
  };
  try {
    assert.equal((await enqueueTranslationSpeech('test-leg', 'Hola', 'es', {}, options)).ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].voice, voice);
    assert.deepEqual(calls[0].voice_settings, {type:'elevenlabs', api_key_ref:ref});
  } finally { globalThis.fetch = original; }
});
