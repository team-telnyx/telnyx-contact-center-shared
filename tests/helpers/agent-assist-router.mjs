import { build } from 'esbuild';
import { randomUUID } from 'node:crypto';

// Bundle the real router, turn handling and language state. Replace only I/O.
export async function loadAgentAssistRouter({interaction,workflow,translate,speak=async()=>({ok:true}),analyze=async()=>({intent:null,tags:[]})}) {
  const events=[],history=[],requests=[],audio=[];
  const pool={async query(sql,params){
    if(sql.includes('FROM aa_workflows') && workflow?.id === params[0]) return {rows:[workflow]};
    if(sql.includes('FROM users')) return {rows:[{language:'pl-PL'}]};
    if(sql.includes('UPDATE acd_work_items')) {
      interaction.metadata={...interaction.metadata,...JSON.parse(params[1])};
    }
    return {rows:[],rowCount:1};
  }};
  const key=`__assist_test_${randomUUID()}`;
  const noop=()=>{};
  const boundaries={
    'postgres.mjs':{getPostgresPool:()=>pool},
    'sse.js':{broadcastToKey:async(channel,event)=>events.push(structuredClone({channel,...event}))},
    'work-item-repository.mjs':Object.fromEntries(['findInteractionViewByCallControlId','findInteractionViewByCallSessionId','findInteractionViewByReference'].map(name=>[name,async()=>structuredClone(interaction)])),
    'transcription-persistence.mjs':{persistAgentAssistTranscriptions:async(_pool,data)=>history.push(structuredClone(data))},
    'translation-service.js':{translateText:async(data)=>{requests.push(data);return translate(data);}},
    'translation-speech.mjs':{enqueueTranslationSpeech:async(...args)=>{audio.push(args);return speak(...args);}},
    'sentiment-analysis.js':{analyzeTranscription:analyze},
    'workflow-testing.mjs':{handleWorkflowTestingFinalTranscription:async()=>{}},
    'logging.mjs':{agentAssistRuntimePayload:value=>value,workflowLogger:{info:noop,warn:noop,debug:noop},translationLogger:{info:noop,warn:noop}},
  };
  globalThis[key]=boundaries;
  const result=await build({entryPoints:['lib/agent-assist-transcription-router.mjs'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{
    name:'io-boundaries',setup(build){
      build.onResolve({filter:/.*/},args=>{
        const name=args.path.split('/').at(-1);
        if(boundaries[name])return {path:name,namespace:'boundary'};
      });
      build.onLoad({filter:/.*/,namespace:'boundary'},args=>({contents:Object.keys(boundaries[args.path]).map(name=>`export const ${name}=globalThis[${JSON.stringify(key)}][${JSON.stringify(args.path)}][${JSON.stringify(name)}];`).join('\n'),loader:'js'}));
    },
  }]});
  const routerModule=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text+`\n// ${key}`).toString('base64')}`);
  return {route:routerModule.routeAgentAssistTranscription,clearPending:routerModule.clearPendingTranslations,events,history,requests,audio,dispose:()=>{routerModule.clearPendingTranslations(interaction.id);delete globalThis[key];}};
}
export async function waitUntil(predicate) {
  for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,5));}
  throw Error('Expected router result did not arrive');
}
