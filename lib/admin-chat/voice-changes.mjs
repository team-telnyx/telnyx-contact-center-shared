import {z} from 'zod';
import {digest} from '../ai-reporting/hash.mjs';
import {buildTelnyxV2Url} from '../telnyx.js';
import {resolveWebhookBaseUrl} from '../webhook-base-url.mjs';
import {accessible,visibleIds} from './tool-scope.mjs';

export function authorizeNumberImpact(preview,scopes){
  if(!preview.impact.numbers.length)return;
  const allowed=visibleIds(scopes['numbers:read']);
  if(allowed===null)return;
  const {numbers,numberIds}=preview.impact;
  if(numberIds?.length!==numbers.length || numberIds.some(id=>!allowed.includes(id)))
    throw Object.assign(Error('Affected number outside the permitted scope'),{status:403});
}
export async function voiceRequest(path,options={}){
  const res=await fetch(buildTelnyxV2Url(path),{method:options.method||'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000),
    headers:{Authorization:'Bearer '+(options.apiKey || process.env.TELNYX_API_KEY),'Content-Type':'application/json'},body:options.body?JSON.stringify(options.body):undefined});
  if(!res.ok)throw Object.assign(Error('Voice API unavailable'),{status:res.status});
  const text=await res.text();
  return text ? JSON.parse(text) : {};
}
export function voiceChange(texml,boundNumbers){
  const resource=texml?'texml_applications':'call_control_applications',field=texml?'voice_url':'webhook_event_url';
  const destination=texml?'MCP_TEXML_VOICE_URL':'MCP_CALL_CONTROL_WEBHOOK_URL';
  return {family:'voice',provider:true,description:texml?'Review an account TeXML application callback and preserve the inbound codecs with OPUS for WebRTC.':'Review the callback of an account Call Control application. Show affected numbers.',
    permissions:['telephony_connections:read','telephony_connections:update','numbers:read'],schema:z.strictObject({applicationId:z.string().regex(/^[0-9]{1,32}$/)}),
    target:a=>'voice-application/'+a.applicationId,
    usesRawScope:true,
    authorize(_db,args,scopes,{keys}){
      keys.forEach((key,i)=>{if(key.startsWith('telephony_connections:'))accessible(scopes[i],args.applicationId);});
    },
    authorizePreview:authorizeNumberImpact,
    async snapshot(db,a,{voice=voiceRequest}={}){
      const url=new URL(process.env[destination]);
      if(url.protocol!=='https:'||url.search||url.hash||url.username||url.password||url.origin!==new URL(resolveWebhookBaseUrl()).origin)throw Error('Configure an installation callback');
      const path='/'+resource+'/'+a.applicationId,app=(await voice(path)).data;
      if(String(app?.id)!==a.applicationId)throw Error('Voice application unavailable');
      const current=app[field]?new URL(app[field]):null,codecs=app.inbound?.codecs;
      if(texml&&!Array.isArray(codecs))throw Error('Cannot preserve unknown codecs');
      const before={callback:current?current.origin+current.pathname:null,...(texml?{codecs}:{})};
      const nextCodecs=texml?[...new Set([...codecs,'OPUS'])]:null;
      const after={callback:url.href,...(texml?{codecs:nextCodecs}:{})};
      const impact=await boundNumbers(voice,'/phone_numbers?filter[connection_id]='+a.applicationId);
      return {before,after,impact:{applicationId:a.applicationId,...impact},revision:digest([app[field],codecs??null]),matches:app[field]===url.href&&(!texml||codecs.includes('OPUS')),
        path,body:{[field]:url.href,...(texml?{inbound:{codecs:nextCodecs}}:{})}};
    },
    async dispatch(db,a,s,{voice=voiceRequest}={}){await voice(s.path,{method:'PATCH',body:s.body});},
  };
}

export const numberSettingsChange = {
  family:'voice', provider:true, permissions:['numbers:read','numbers:update'],
  description:'Review changes to the tags, customer reference, deletion lock, HD voice or inbound recording settings of an accessible Telnyx phone number.',
  target:args=>'phone-number/'+args.numberId,
  usesRawScope:true,
  schema:z.strictObject({
    numberId:z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
    settings:z.strictObject({
      tags:z.array(z.string().trim().min(1).max(64)).max(50).optional(),
      deletion_lock_enabled:z.boolean().optional(),
      customer_reference:z.string().max(255).optional(),hd_voice_enabled:z.boolean().optional(), inbound_call_recording_enabled:z.boolean().optional(),
      inbound_call_recording_format:z.enum(['mp3','wav']).optional(),
      inbound_call_recording_channels:z.enum(['single','dual']).optional(),
    }).refine(settings=>{
      const fields=Object.keys(settings);
      return fields.length>0 && fields.every(key=>key.startsWith('inbound_call_recording_')===fields[0].startsWith('inbound_call_recording_'));
    },'Review inventory and recording changes separately.'),
  }),
  authorize(_db,args,scopes){
    for(const scope of scopes)accessible(scope,args.numberId);
  },
  async snapshot(_db,args,{voice=voiceRequest}={}){
    const recording=Object.keys(args.settings)[0].startsWith('inbound_call_recording_');
    const path='/phone_numbers/'+args.numberId+(recording?'/voice':'');
    const {data}=await voice(path);
    if(String(data?.id)!==args.numberId)throw Object.assign(Error('Number unavailable'),{status:404});
    const baseline=recording?data.call_recording:data;
    if(!baseline)throw Object.assign(Error('Recording settings unavailable'),{status:422});
    const before=recording?{...baseline}:Object.fromEntries(Object.keys(args.settings).map(key=>[key,data[key]??null]));
    const after={...(recording?before:{}),...args.settings};
    if(after.tags){after.tags=[...new Set(after.tags)].sort();before.tags=[...(before.tags||[])].sort();}
    return {path,before,after,body:recording?{call_recording:after}:after,revision:digest(before),matches:digest(before)===digest(after),impact:{numberId:args.numberId}};
  },
  async dispatch(_db,_args,state,{voice=voiceRequest}={}){await voice(state.path,{method:'PATCH',body:state.body});},
};
