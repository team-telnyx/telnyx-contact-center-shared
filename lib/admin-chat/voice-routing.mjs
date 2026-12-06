import {syncHardphonePhoneNumberAssignment} from '../hardphones/number-sync.mjs';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {flowKindSql} from '../pgdb-voice-flows.js';
import {digest} from '../ai-reporting/hash.mjs';
import {validateFlowAssistantInvites} from '../ai/assistant-invite-policy.mjs';
import {createScheduleStore} from '../schedules/store.mjs';
import {resolveWebhookBaseUrl} from '../webhook-base-url.mjs';
import {authorizeNumberImpact,voiceRequest} from './voice-changes.mjs';
import {accessible} from './tool-scope.mjs';

const id=z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const appId=z.string().regex(/^[0-9]{1,32}$/);
const unavailable=()=>Object.assign(Error('Voice routing resource unavailable'),{status:404});
const conflict=()=>Object.assign(Error('Voice routing changed'),{status:409});
const applicationPath=(kind,id)=>'/'+(kind==='texml'?'texml_applications':'call_control_applications')+'/'+id;
const flowDestination=id=>{
  const url=new URL('/api/voice/webhook/incoming/'+encodeURIComponent(id),resolveWebhookBaseUrl());
  if(url.protocol!=='https:')throw unavailable();
  return url.href;
};
function inventory(scopes) {
  if(scopes.some(scope=>scope.restricted))throw unavailable();
}
async function flowRecord(db,flowId) {
  const {rows:[flow]}=await db.query(`SELECT id,name,nodes,edges,variables,metadata,telnyx_voice_app_id,updated_at::text AS revision FROM voice_flows WHERE id=$1 AND ${flowKindSql}='call'`,[flowId]);
  if(!flow)throw unavailable();
  return flow;
}
export function voiceFlowPublication(boundNumbers) {
  return {
    family:'voice',provider:true,permissions:['call_flows:read','call_flows:update','telephony_connections:update','numbers:read','queues:read','ai_assistants:read','schedules:read'],
    description:'Publish a saved incoming call flow by routing its managed Call Control application to the validated Contact Center flow.',
    schema:z.strictObject({flowId:id,applicationId:appId}),target:a=>'voice-application/'+a.applicationId,
    usesRawScope:true,
    async authorize(db,args,scopes,{keys}){
      keys.forEach((key,i)=>{
        if(key.startsWith('call_flows:'))accessible(scopes[i],args.flowId);
        else if(key==='telephony_connections:update')accessible(scopes[i],args.applicationId);
        else if(key!=='numbers:read')inventory([scopes[i]]);
      });
      const flow=await flowRecord(db,args.flowId);
      if(flow.telnyx_voice_app_id!==args.applicationId)throw unavailable();
    },
    authorizePreview:authorizeNumberImpact,
    async snapshot(db,a,{voice=voiceRequest,validate}={}) {
      const flow=await flowRecord(db,a.flowId);
      if(flow.telnyx_voice_app_id!==a.applicationId||!flow.nodes.some(n=>n.data?.nodeType==='incoming_call'))throw unavailable();
      const validateGraph=validate || (await import('../voice-flow-validator.js')).validateFlow;
      const queues=(await db.query('SELECT id,name FROM cc_queues WHERE enabled')).rows;
      if(!validateGraph({...flow,flowKind:'call',globalVariables:flow.variables},queues).valid)throw conflict();
      await createScheduleStore(db).validateFlow(flow.nodes);
      await validateFlowAssistantInvites(flow.nodes,voice);
      const path=applicationPath('call-control',a.applicationId),app=(await voice(path)).data;
      if(String(app.id)!==a.applicationId)throw unavailable();
      const after={callback:flowDestination(flow.id)},before={callback:app.webhook_event_url?new URL(app.webhook_event_url).origin+new URL(app.webhook_event_url).pathname:null};
      return {before,after,revision:digest([flow.revision,app.webhook_event_url]),
        impact:{flow:flow.name,flowRevision:flow.revision,...await boundNumbers(voice,'/phone_numbers?filter[connection_id]='+a.applicationId)},
        path,matches:app.webhook_event_url===after.callback};
    },
    async dispatch(db,a,s,{voice=voiceRequest}={}){await voice(s.path,{method:'PATCH',body:{webhook_event_url:s.after.callback}});}
  };
}

async function bindings(db,numberId){
  return (await db.query('SELECT flow_id,phone_number,updated_at::text AS version FROM voice_flow_phone_numbers WHERE phone_number_id=$1 ORDER BY flow_id',[numberId])).rows;
}
export const voiceNumberBinding={
  family:'voice',provider:true,permissions:['numbers:read','numbers:update','system_settings:read'],
  description:'Review a number assignment to a TeXML, Call Control or SIP connection, or disconnect it using unassigned and a null applicationId. Check OPUS for TeXML routing and verify the callback for linked Contact Center flows.',
  schema:z.strictObject({numberId:id,applicationId:appId.nullable(),kind:z.enum(['call-control','texml','credential','ip','fqdn','unassigned'])}),target:a=>'phone-number/'+a.numberId,
  usesRawScope:true,
  reviewPermissions:preview=>preview.impact.flowId || preview.impact.previousFlows?.length ? ['call_flows:read','call_flows:update'] : [],
  authorize(_db,args,scopes,{keys,preview}){
    keys.forEach((key,index)=>{
      const scope=scopes[index];
      if(key.startsWith('numbers:'))accessible(scope,args.numberId);
      if(key==='system_settings:read'){
        if(args.applicationId)accessible(scope,args.applicationId);
        if(preview?.before.applicationId)accessible(scope,preview.before.applicationId);
      }
      if(key.startsWith('call_flows:')){
        for(const id of [...(preview.impact.previousFlows || []),preview.impact.flowId].filter(Boolean))accessible(scope,id);
      }
    });
  },
  async snapshot(db,a,{voice=voiceRequest}={}) {
    const number=(await voice('/phone_numbers/'+a.numberId)).data;
    if(String(number?.id)!==a.numberId || !/^\+[1-9]\d{6,14}$/.test(number.phone_number))throw unavailable();
    const previous=number.connection_id?String(number.connection_id):null;
    if((a.kind==='unassigned')!==(a.applicationId===null))throw unavailable();
    const sip=['credential','ip','fqdn'].includes(a.kind);
    const targetPath=sip?'/'+a.kind+'_connections/'+a.applicationId:applicationPath(a.kind,a.applicationId);
    const app=a.applicationId?(await voice(targetPath)).data:{};
    if(a.applicationId && String(app?.id)!==a.applicationId)throw unavailable();
    let flowId=null;
    if(a.kind==='texml'){
      if(!app.inbound?.codecs?.includes('OPUS'))throw conflict();
    }else if(a.kind==='call-control'){
      const flows=await db.query(`SELECT id FROM voice_flows WHERE telnyx_voice_app_id=$1 AND ${flowKindSql}='call'`,[a.applicationId]);
      if(flows.rows.length>1)throw unavailable();
      flowId=flows.rows[0]?.id ?? null;
      if(flowId && app.webhook_event_url!==flowDestination(flowId))throw conflict();
    }
    const local=await bindings(db,a.numberId);
    const before={applicationId:previous},after={applicationId:a.applicationId};
    const callback=a.kind==='texml'?app.voice_url:app.webhook_event_url;
    const impact={number:number.phone_number,kind:a.kind,applicationName:app.friendly_name||app.application_name||app.connection_name||app.id||null,flowId,previousFlows:local.map(row=>row.flow_id)};
    return {before,after,impact,revision:digest([previous,callback??null,app.inbound?.codecs??null]),localVersion:digest(local),matches:previous===a.applicationId};
  },
  async dispatch(db,a,s,{voice=voiceRequest}={}){await voice('/phone_numbers/'+a.numberId,{method:'PATCH',body:{connection_id:a.applicationId}});},
  async reconcile(db,a,s,actor){
    const local=await bindings(db,a.numberId);
    if(digest(local)!==s.localVersion)throw conflict();
    await db.query('DELETE FROM voice_flow_phone_numbers WHERE phone_number_id=$1 AND flow_id IS DISTINCT FROM $2',[a.numberId,s.impact.flowId]);
    if(s.impact.flowId)await db.query('INSERT INTO voice_flow_phone_numbers(id,flow_id,phone_number_id,phone_number,assigned_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(flow_id,phone_number_id) DO NOTHING',[randomUUID(),s.impact.flowId,a.numberId,s.impact.number,actor]);
    await syncHardphonePhoneNumberAssignment(db,{id:a.numberId,phone_number:s.impact.number,connection_id:a.applicationId});
    const stored=await bindings(db,a.numberId);
    if(s.impact.flowId?stored.length!==1||stored[0].flow_id!==s.impact.flowId:stored.length!==0)throw conflict();
  },
};
