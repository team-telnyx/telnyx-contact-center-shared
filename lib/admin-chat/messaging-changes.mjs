import {z} from 'zod';
import {smsRequest} from '../sms/provider.mjs';
import {smsAdminAction,smsWebhookUrl,storeSmsProfile} from '../sms/admin.mjs';
import {digest} from '../ai-reporting/hash.mjs';
import {queueInScope,channelInScope} from '../authz/scope.mjs';
import {accessible,scopeForObject} from './tool-scope.mjs';
import {authorizeNumberImpact} from './voice-changes.mjs';
const id=z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/), countries=z.array(z.string().regex(/^(\*|[A-Z]{2})$/)).min(1).max(250);
const unavailable=()=>Object.assign(Error('Managed resource unavailable'),{status:404});
const base={family:'sms',provider:true,permissions:['sms_admin:read','sms_admin:profile.manage'],async authorize(db,a,scopes){if(scopes.some(s=>s.restricted))throw unavailable();}};
export function messagingChanges(boundNumbers){return {
  propose_sms_profile_creation:{...base,creates:true,requiresReceipt:true,description:'Create a dedicated messaging profile with the specified destination countries and the installation callback.',
    schema:z.strictObject({name:z.string().trim().min(1).max(120),destinations:countries}),target:a=>'sms-profile-name/'+a.name.toLowerCase(),
    async snapshot(db,a,{sms=smsRequest}={}){
      const name=a.name,found=[];
      for(let page=1;page<=20;page++){const res=await sms('/messaging_profiles?page[size]=250&page[number]='+page);
        found.push(...res.data.filter(p=>p.name===name));if(!res.meta?.total_pages||page>=res.meta.total_pages)break;if(page===20)throw Error('Too many profiles');}
      if(found.length>1)throw unavailable();
      const profile=found[0],after={name,destinations:[...new Set(a.destinations)].sort(),callback:smsWebhookUrl()};
      const before=profile?{name,destinations:[...profile.whitelisted_destinations||[]].sort(),callback:profile.webhook_url?new URL(profile.webhook_url).origin+new URL(profile.webhook_url).pathname:null}:null;
      const matches=profile?.webhook_url===after.callback&&digest(before)===digest(after);
      if(profile && !(await db.query('SELECT 1 FROM cc_sms_profiles WHERE id=$1',[profile.id])).rowCount && !matches)throw unavailable();
      return {before,after,impact:{name},matches,revision:digest(before),profile};
    },
    async dispatch(db,a,s,{sms=smsRequest}={}){if(s.before)throw unavailable();const response=await sms('/messaging_profiles',{method:'POST',body:{name:a.name,whitelisted_destinations:s.after.destinations,webhook_url:s.after.callback,webhook_api_version:'2'}});if(!response.data?.id)throw unavailable();return {profileId:response.data.id};},
    async reconcile(db,a,s,actor,receipt){if(receipt?.profileId!==s.profile?.id)throw unavailable();await storeSmsProfile(db,s.profile,null);},
  },
  propose_sms_destinations:{...base,description:'Change the allowed destination countries for one managed messaging profile and inspect affected numbers.',
    usesRawScope:true,
    authorize(_db,args,scopes,{keys}){
      keys.forEach((key,i)=>{if(key.startsWith('sms_admin:'))accessible(scopes[i],args.profileId);});
    },
    reviewPermissions:preview=>preview.impact.numbers.length?['numbers:read']:[],
    authorizePreview:authorizeNumberImpact,
    schema:z.strictObject({profileId:id,destinations:countries}),target:a=>'sms-profile/'+a.profileId,
    async snapshot(db,a,{sms=smsRequest}={}){if(!(await db.query('SELECT 1 FROM cc_sms_profiles WHERE id=$1',[a.profileId])).rowCount)throw unavailable();
      const path='/messaging_profiles/'+a.profileId,profile=(await sms(path)).data;
      if(profile?.id!==a.profileId)throw unavailable();
      const before={destinations:[...profile.whitelisted_destinations||[]].sort()},after={destinations:[...new Set(a.destinations)].sort()};
      return {before,after,impact:await boundNumbers(sms,path+'/phone_numbers'),revision:digest(before),matches:digest(before)===digest(after)};
    },
    async dispatch(db,a,s,{sms=smsRequest}={}){await sms('/messaging_profiles/'+a.profileId,{method:'PATCH',body:{whitelisted_destinations:s.after.destinations}});},
  },
  propose_sms_number_route:{...base,permissions:['sms_admin:read','sms_admin:numbers.manage','queues:read','numbers:read'],description:'Assign an account business number to a connected profile and an SMS-enabled queue.',
    schema:z.strictObject({numberId:id,profileId:id,queueId:id,name:z.string().trim().min(1).max(120)}),target:a=>'sms-number/'+a.numberId,
    usesRawScope:true,
    authorize(_db,args,scopes,{keys}){
      accessible(scopes[keys.indexOf('numbers:read')],args.numberId);
      accessible(scopes[keys.indexOf('queues:read')],args.queueId,'queueIds');
    },
    authorizePreview({before,after,impact},scopes){
      for(const queue of new Set([before.queueId,after.queueId].filter(Boolean))){
        accessible(scopes['queues:read'],queue,'queueIds');
        for(const key of ['sms_admin:read','sms_admin:numbers.manage']){
          const scope=scopeForObject(scopes[key],impact.mappingId);
          if(!(scope.clauses||[scope]).some(grant=>!grant.teamIds && !grant.campaignIds && queueInScope(grant,queue) && channelInScope(grant,'sms')))throw unavailable();
        }
      }
    },
    async snapshot(db,a,{sms=smsRequest}={}){
      if(!(await db.query("SELECT 1 FROM cc_queue_channels c JOIN cc_queues q ON q.id=c.queue_id JOIN cc_sms_profiles p ON p.id=$2 WHERE c.queue_id=$1 AND c.channel='sms' AND c.enabled AND q.enabled",[a.queueId,a.profileId])).rowCount)throw unavailable();
      const path='/phone_numbers/'+a.numberId+'/messaging',num=(await sms(path)).data;
      if(String(num.id)!==a.numberId||!num.phone_number)throw unavailable();
      const row=(await db.query('SELECT id,name,version,queue_id,sending_enabled FROM cc_sms_numbers WHERE phone_number=$1',[num.phone_number])).rows[0];
      const before={profileId:num.messaging_profile_id||null,queueId:row?.queue_id||null,name:row?.name||null};
      return {before,after:{profileId:a.profileId,queueId:a.queueId,name:a.name},impact:{number:num.phone_number,mappingId:row?.id??null},localVersion:row?.version||null,
        revision:digest(before),matches:num.messaging_profile_id===a.profileId,path,row};
    },
    async dispatch(db,a,s,{sms=smsRequest}={}){await sms(s.path,{method:'PATCH',body:{messaging_profile_id:a.profileId}});},
    async reconcile(db,a,s,actor){
      await smsAdminAction(db,{action:'save_number',id:s.row?.id,version:s.row?.version,phoneNumber:s.impact.number,name:a.name,queueId:a.queueId,profileId:a.profileId,providerNumberId:a.numberId,assignProfile:false,routingEnabled:true,sendingEnabled:s.row?.sending_enabled||false},actor);
      const r=await db.query('SELECT 1 FROM cc_sms_numbers WHERE phone_number=$1 AND queue_id=$2 AND messaging_profile_id=$3 AND routing_enabled',[s.impact.number,a.queueId,a.profileId]);if(!r.rowCount)throw Error('Local route not verified');
    },
  },
};}
