import { reconciliationChange } from './handoff-reconciliation.mjs';
import {assistantLifecycle} from './assistant-lifecycle.mjs';
import {numberLifecycle} from './number-lifecycle.mjs';
import {directoryChanges} from './directory-changes.mjs';
import {userChanges} from './user-changes.mjs';
import {assistantChanges} from './assistant-changes.mjs';
import {voiceFlowPublication,voiceNumberBinding} from './voice-routing.mjs';
import {whatsappRoutingChange} from './whatsapp-routing.mjs';
import {draftChanges} from './draft-changes.mjs';
import {emailChanges} from './email-changes.mjs';
import {messagingChanges} from './messaging-changes.mjs';
import {authorizeNumberImpact,voiceChange,numberSettingsChange} from './voice-changes.mjs';
import {accessible} from './tool-scope.mjs';
import {queueChanges} from './queue-changes.mjs';
import { z } from 'zod';
import { digest } from '../ai-reporting/hash.mjs';
import { queueInScope, channelInScope } from '../authz/scope.mjs';
import { smsId, smsRequest } from '../sms/provider.mjs';
import { smsWebhookPatch, storeSmsProfile } from '../sms/admin.mjs';
import { emailAdminAction, ownInbox } from '../email/admin.mjs';
import { emailRequest } from '../email/provider.mjs';

export const unavailable = () => Object.assign(Error('Resource unavailable'),{status:404});
export const conflict = () => Object.assign(Error('Configuration changed. Request a new preview.'),{status:409});
const id=z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const forQueue = (scopes, queue, channel) => {
  if(scopes.some(scope=>!(scope.clauses||[scope]).some(s=>queueInScope(s,queue)&&(!channel||channelInScope(s,channel)))))throw unavailable();
};
function callback(url) {
  if(!url)return null;
  const parsed=new URL(url);
  return parsed.origin+parsed.pathname;
}
async function boundNumbers(request,path) {
  const numbers=[], numberIds=[];
  for(let page=1;page<=10;page++){
    const separator=path.includes('?')?'&':'?';
    const result=await request(path+separator+'page[size]=100&page[number]='+page);
    if(!Array.isArray(result.data)) throw Error('Invalid number inventory');
    for(const n of result.data){
      if(!n.id)throw Error('Missing number identity');
      numberIds.push(String(n.id));
      numbers.push(String(n.phone_number||n.id));
    }
    if(result.meta?.total_pages ? page>=result.meta.total_pages : result.data.length<100)
      return {numbers:numbers.sort(),numberIds:numberIds.sort()};
  }
  throw Error('Too many number bindings for an individual change');
}
const smsFields=p=>({webhook_url:callback(p.webhook_url),webhook_api_version:p.webhook_api_version||null,
  enabled:p.enabled,whitelisted_destinations:[...(p.whitelisted_destinations||[])].sort()});
export const changes = {
  propose_assistant_handoff_reconciliation: reconciliationChange,
  ...assistantLifecycle, ...numberLifecycle, ...assistantChanges, ...userChanges, ...directoryChanges,
  propose_voice_flow_publication:voiceFlowPublication(boundNumbers),
  propose_voice_number_binding:voiceNumberBinding,
  propose_phone_number_settings:numberSettingsChange,
  propose_whatsapp_number_routing:whatsappRoutingChange,
  ...draftChanges,...queueChanges,...emailChanges,...messagingChanges(boundNumbers),
  propose_call_control_callback:voiceChange(false,boundNumbers),
  propose_texml_webrtc_callback:voiceChange(true,boundNumbers),
  propose_sms_profile_connection:{
    family:'sms',description:'Connect an existing account messaging profile. Preview its callback, destinations and affected numbers.',
    permissions:['sms_admin:read','sms_admin:profile.manage'], provider:true,
    schema:z.strictObject({profileId:id}),target:a=>'sms-profile/'+a.profileId,
    usesRawScope:true,
    authorize(_db,args,scopes,{keys}){
      keys.forEach((key,i)=>{if(key.startsWith('sms_admin:'))accessible(scopes[i],args.profileId);});
    },
    reviewPermissions:preview=>preview.impact.numbers.length?['numbers:read']:[],
    authorizePreview:authorizeNumberImpact,
    async snapshot(db,a,{sms=smsRequest}={}){
      const path='/messaging_profiles/'+smsId(a.profileId);
      const profile=(await sms(path)).data;
      if(profile?.id!==a.profileId)throw unavailable();
      const impact=await boundNumbers(sms,path+'/phone_numbers');
      const patch=smsWebhookPatch(profile);
      const row=(await db.query('SELECT version FROM cc_sms_profiles WHERE id=$1',[a.profileId])).rows[0];
      const before=smsFields(profile), after=smsFields({...profile,...patch});
      return {before,after,impact:{...impact,profileId:a.profileId},localVersion:row?.version||null,
        revision:digest([profile.webhook_url,profile.webhook_failover_url,before]), matches:!Object.keys(patch).length, profile,patch};
    },
    async dispatch(db,a,s,{sms=smsRequest}={}){
      await sms('/messaging_profiles/'+smsId(a.profileId),{method:'PATCH',body:s.patch});
    },
    async reconcile(db,a,s){ await storeSmsProfile(db,s.profile,null);
      const row=(await db.query('SELECT webhook_url,webhook_api_version,last_error FROM cc_sms_profiles WHERE id=$1',[a.profileId])).rows[0];
      if(row?.webhook_url!==s.profile.webhook_url||row.webhook_api_version!=='2'||row.last_error)throw conflict();
    },
  },
  propose_email_inbox_connection:{
    family:'email',description:'Connect an existing inbox on a managed mail domain to an email-enabled queue for inbound routing.',
    permissions:['email_admin:read','email_admin:mailboxes.manage','queues:read'],provider:true,
    schema:z.strictObject({inboxId:id,queueId:id,name:z.string().trim().min(1).max(120)}),target:a=>'email-inbox/'+a.inboxId,
    async authorize(db,a,scopes){
      forQueue(scopes,a.queueId,'email');
      const existing=(await db.query('SELECT queue_id FROM cc_email_mailboxes WHERE provider_inbox_id=$1',[a.inboxId])).rows[0];
      if(existing)forQueue(scopes,existing.queue_id,'email');
    },
    async snapshot(db,a,{email=emailRequest}={}){
      const inbox=await ownInbox(db,a.inboxId,email);
      if(inbox.id!==a.inboxId||!inbox.domain_id)throw unavailable();
      const domain=(await email('/email_domains/'+smsId(inbox.domain_id))).data;
      if(domain?.id!==inbox.domain_id||String(domain.domain||domain.name).toLowerCase()!==inbox.address.split('@')[1])throw unavailable();
      const enabled=(await db.query("SELECT 1 FROM cc_queues q JOIN cc_queue_channels c ON c.queue_id=q.id WHERE q.id=$1 AND c.channel='email' AND c.enabled AND q.enabled",[a.queueId])).rowCount;
      if(!enabled)throw conflict();
      const row=(await db.query('SELECT id,name,queue_id,routing_enabled,sending_enabled,version FROM cc_email_mailboxes WHERE provider_inbox_id=$1',[a.inboxId])).rows[0];
      const before=row?{name:row.name,queueId:row.queue_id,routing:row.routing_enabled,sending:row.sending_enabled}:null;
      const after={name:a.name,queueId:a.queueId,routing:true,sending:row?.sending_enabled||false};
      return {before,after,impact:{address:inbox.address,domain:domain.domain||domain.name},revision:row?.version||null,matches:digest(before)===digest(after),row};
    },
    async dispatch(db,a,s,{email=emailRequest}={},actor){
      await emailAdminAction(db,{action:'save_mailbox',id:s.row?.id,version:s.row?.version,inboxId:a.inboxId,queueId:a.queueId,name:a.name,routingEnabled:true,sendingEnabled:s.after.sending},actor,{request:email});
    },
  },
};
export const previewOf=s=>({before:s.before,after:s.after,impact:s.impact,revision:s.revision,localVersion:s.localVersion??null});
