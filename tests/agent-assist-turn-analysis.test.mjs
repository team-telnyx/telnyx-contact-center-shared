import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {analyzeTranscription} from '../lib/agent-assist/sentiment-analysis.js';
import {CHIT_CHAT_INTENT, DEFAULT_TURN_ANALYSIS, UNRECOGNIZED_INTENT, validateTurnAnalysis} from '../lib/agent-assist/turn-analysis-config.mjs';
import {loadTurnAnalysisSettings} from '../lib/agent-assist/turn-analysis-settings.mjs';
import {getIntentLabel} from '../lib/agent-assist/sentiment-display.js';
import {calculateAgentAssistTranscriptSummary} from '../lib/agent-assist/transcription-persistence.mjs';
import {loadAgentAssistRouter,waitUntil} from './helpers/agent-assist-router.mjs';

test('dictionary choices reserve an abstention and enforce provider limits only for Flash',()=>{
  const manual={...DEFAULT_TURN_ANALYSIS,intent_source:'manual'};
  const labels=Array.from({length:64},(_,i)=>'Intent '+i);
  assert.equal(validateTurnAnalysis({...manual,intents:labels}).intents.length,64);
  assert.throws(()=>validateTurnAnalysis({...manual,intents:labels,use_decision_model:true}),/63/);
  for(const intents of [[' '],['AAA',' aaa '],[UNRECOGNIZED_INTENT]]) assert.throws(()=>validateTurnAnalysis({...manual,intents}));
  assert.deepEqual(validateTurnAnalysis({...manual,intents:[]}).intents,[]);
  assert.deepEqual(validateTurnAnalysis({...manual,intents:['Chit-chat','chit chat','Book']}).intents,['Book']);
  assert.throws(()=>validateTurnAnalysis({...manual,intent_source:'slot',slot_item_id:null}),/select slot/);
  assert.deepEqual(validateTurnAnalysis({...manual,intents:[' Cancel ','Book']} ).intents,['Cancel','Book']);
  assert.deepEqual(validateTurnAnalysis({...DEFAULT_TURN_ANALYSIS,intents:['Cancel']}).intents,['Cancel']);
  const savedSlot = randomUUID();
  assert.equal(validateTurnAnalysis({...DEFAULT_TURN_ANALYSIS,slot_item_id:savedSlot}).slot_item_id,savedSlot);
});

test('linked dictionaries follow edits and stay closed when their source disappears',async()=>{
  const workflow={turn_analysis:{use_decision_model:true,intent_source:'slot',slot_item_id:randomUUID()},slot_options:['New','Cancel']};
  const pool={query:async()=>({rows:[workflow]})};
  assert.deepEqual((await loadTurnAnalysisSettings(pool,'id')).intentLabels,['New','Cancel',CHIT_CHAT_INTENT]);
  workflow.slot_options=['Status','chit chat'];
  assert.deepEqual((await loadTurnAnalysisSettings(pool,'id')).intentLabels,['Status',CHIT_CHAT_INTENT]);
  workflow.slot_options=null;
  assert.deepEqual((await loadTurnAnalysisSettings(pool,'id')).intentLabels,[]);
});

test('Flash batches enabled fields, computes polarity, and distinguishes abstention from an unavailable result',async t=>{
  const calls=[];
  let responseStatus=200;
  let choice='no_match';
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    const {model,questions}=JSON.parse(options.body);
    calls.push(questions);
    const answers={};
    if(questions.intent) answers.intent={type:'choice',choice};
    if(questions.sentiment) answers.sentiment={type:'choice',choice:'negative',probabilities:{negative:.8,neutral:.1,positive:.1}};
    return Response.json({model,answers},{status:responseStatus});
  });
  const options={useDecisionModel:true,intentLabels:['Cancel Transport']};
  assert.deepEqual(await analyzeTranscription('Hello!',options),{intent:UNRECOGNIZED_INTENT,sentiment:'negative',sentimentScore:15});
  assert.deepEqual(Object.keys(calls[0]),['intent','sentiment']);
  choice='i0';
  assert.deepEqual(await analyzeTranscription('Cancel it',{...options,includeSentiment:false}),{intent:'Cancel Transport'});
  assert.deepEqual(Object.keys(calls[1]),['intent']);
  choice='unexpected';
  assert.deepEqual(await analyzeTranscription('Cancel it',{...options,includeSentiment:false}),{});
  responseStatus=503;
  assert.deepEqual(await analyzeTranscription('Hello!',options),{});
  assert.deepEqual(await analyzeTranscription('Hello!',{...options,includeSentiment:false,includeIntent:false}),{});
  assert.equal(calls.length,4);
});

test('the router uses the linked workflow dictionary and publishes an unmatched bubble without counting it as top intent',async t=>{
  const id=randomUUID();
  const workflow = {
    id: randomUUID(),
    turn_analysis: {use_decision_model: true, intent_source: 'slot', slot_item_id: randomUUID()},
    slot_options: ['New Transport', 'Check Status'],
  };
  const interaction={id,is_contact_center:true,agent_username:'controlled-agent',metadata:{original_call_control_id:id,agent_assist_config:{workflow_id:workflow.id,assist_type:'workflows',enable_intent_recognition:true,enable_sentiment_analysis:false}}};
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const {model, questions} = JSON.parse(init.body);
    calls.push(questions);
    return Response.json({model, answers: {intent: {type: 'choice', choice: 'no_match'}}});
  });
  const h=await loadAgentAssistRouter({interaction,workflow,analyze:analyzeTranscription});
  try {
    await h.route({interaction_id:id,call_control_id:id,transcription_data:{transcript:'Hello',transcription_track:'inbound',is_final:true,speech_final:true}});
    await waitUntil(()=>h.history.some(x=>x.transcriptions[0].intent===UNRECOGNIZED_INTENT));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].intent.criteria.i1, 'Check Status');
    assert.equal(calls[0].sentiment, undefined);
    assert(h.events.some(e=>e.updates?.intent===UNRECOGNIZED_INTENT && !Object.hasOwn(e.updates,'sentiment')));
    const turns=[{intent:'Check Status'},{intent:UNRECOGNIZED_INTENT},{intent:UNRECOGNIZED_INTENT},{intent:CHIT_CHAT_INTENT},{intent:CHIT_CHAT_INTENT}];
    assert.equal(calculateAgentAssistTranscriptSummary(turns).topIntent,'Check Status');
    assert.equal(getIntentLabel(UNRECOGNIZED_INTENT, key=>key==='Unrecognized'?'Nie rozpoznano':key),'Nie rozpoznano');
  } finally {h.dispose();}
});

test('a full Flash dictionary resolves its system choices in the same request and preserves business labels',async t=>{
  const labels=Array.from({length:63},(_,i)=>'Workflow intent '+i);
  const choices=['system','system','i62'];
  const social=['chit_chat','no_match','chit_chat'];
  const requests=[];
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    const {model,questions}=JSON.parse(options.body);
    requests.push(questions);
    return Response.json({model, answers: {
      intent:{type:'choice',choice:choices.shift()},
      system_intent:{type:'choice',choice:social.shift()},
    }});
  });
  const options={useDecisionModel:true,intentLabels:[...labels,CHIT_CHAT_INTENT],includeSentiment:false};
  for (const intent of [CHIT_CHAT_INTENT,UNRECOGNIZED_INTENT,labels[62]]) {
    assert.deepEqual(await analyzeTranscription('Test turn',options),{intent});
  }
  assert.equal(requests.length,3);
  assert.equal(Object.keys(requests[0].intent.criteria).length,64);
  assert.deepEqual(Object.keys(requests[0].system_intent.criteria),['chit_chat','no_match']);
});
