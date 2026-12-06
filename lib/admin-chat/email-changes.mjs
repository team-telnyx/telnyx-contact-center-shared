import {z} from 'zod';
import {configuredEmailDomains,listEmailDomains,normalizeEmailDomain,rememberEmailDomain} from '../email/domains.mjs';
import {emailAdminAction,emailAdminResource,ownInbox} from '../email/admin.mjs';
import {emailRequest} from '../email/provider.mjs';
import {address} from '../email/policy.mjs';
import {digest} from '../ai-reporting/hash.mjs';
const id=z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const base={family:'email',provider:true,permissions:['email_admin:read','email_admin:domain.manage'],async authorize(db,a,scopes){
  if(scopes.some(s=>s.restricted))throw Object.assign(Error('Domain inventory unavailable'),{status:403});
}};
const view=(before,after,impact)=>({before,after,impact,revision:digest(before),matches:digest(before)===digest(after)});
async function domainById(db,id,request){
  const domain=(await request('/email_domains/'+id)).data;
  if(domain?.id!==id||!(await configuredEmailDomains(db)).includes((domain.domain||domain.name||'').toLowerCase()))throw Object.assign(Error('Managed domain unavailable'),{status:404});
  return domain;
}
export const emailChanges={
  propose_email_domain_registration:{...base,description:'Register a domain explicitly assigned to this installation and leave DNS verification pending.',
    schema:z.strictObject({domain:z.string().min(3).max(253)}),target:a=>'email-domain/'+normalizeEmailDomain(a.domain),
    async snapshot(db,a,{email=emailRequest}={}){
      const name=normalizeEmailDomain(a.domain);
      if(!(process.env.MCP_EMAIL_DOMAIN_NAMES||'').split(',').map(d=>d.trim().toLowerCase()).includes(name))throw Object.assign(Error('Domain is not assigned to this installation'),{status:403});
      const domain=(await listEmailDomains(email)).find(d=>(d.domain||d.name).toLowerCase()===name);
      return view(domain?{domain:name}:null,{domain:name},{domain:name});
    },
    async dispatch(db,a,s,{email=emailRequest}={}){await email('/email_domains',{method:'POST',body:{domain:s.after.domain,inbound_enabled:true}});},
    async reconcile(db,a,s){await rememberEmailDomain(db,s.after.domain);},
  },
  propose_email_domain_verification:{...base,description:'Ask Telnyx to check DNS for a managed domain, and verify its status independently.',schema:z.strictObject({domainId:id}),target:a=>'email-domain-id/'+a.domainId,
    async snapshot(db,a,{email=emailRequest}={}){
      const d=await domainById(db,a.domainId,email),status=String(d.verification_status||d.status||'pending').toLowerCase();
      return view({verified:['verified','active','valid'].includes(status)||d.verified===true},{verified:true},{domain:d.domain||d.name});
    },
    async dispatch(db,a,s,{email=emailRequest}={}){await email('/email_domains/'+a.domainId+'/verify',{method:'POST'});},
  },
  propose_email_inbox_creation:{...base,permissions:[...base.permissions,'email_admin:mailboxes.manage'],description:'Create an inbox on an existing managed email domain.',
    schema:z.strictObject({domainId:id,username:z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)}),target:a=>'email-domain-id/'+a.domainId,
    async snapshot(db,a,{email=emailRequest}={}){const d=await domainById(db,a.domainId,email);
      const addr=a.username+'@'+(d.domain||d.name).toLowerCase();
      const {data}=await emailAdminResource(db,new URLSearchParams({resource:'inboxes'}),{request:email});
      const found=data.find(i=>(i.email||i.email_address||i.address||'').toLowerCase()===addr);
      return view(found?{address:addr}:null,{address:addr},{domainId:a.domainId});
    },
    async dispatch(db,a,s,{email=emailRequest}={}){await email('/email_inboxes',{method:'POST',body:{username:a.username,domain_id:a.domainId}});},
  },
  propose_email_filter_list:{...base,permissions:['email_admin:read','email_admin:filters.manage'],description:'Review and update one sender allowlist or blocklist for a managed inbox.',
    schema:z.strictObject({inboxId:id,type:z.enum(['allowlist','blocklist']),entries:z.array(z.string().trim().min(3).max(254)).max(100)}),target:a=>'email-inbox/'+a.inboxId,
    async snapshot(db,a,{email=emailRequest}={}){await ownInbox(db,a.inboxId,email);const {data}=await email('/email_inboxes/'+a.inboxId+'/filters');
      if(!Array.isArray(data?.[a.type]))throw Error('Invalid filter data');
      const entries=[...new Set(a.entries.map(v=>v.startsWith('@')?'@'+normalizeEmailDomain(v.slice(1)):address(v)))].sort();
      return view({entries:[...data[a.type]].sort()},{entries},{inboxId:a.inboxId,type:a.type});
    },
    async dispatch(db,a,s,{email=emailRequest}={},actor){await emailAdminAction(db,{action:'save_filters',inboxId:a.inboxId,payload:{type:a.type,entries:s.after.entries}},actor,{request:email});},
  },
  propose_email_template_update:{...base,permissions:['email_admin:read','email_admin:templates.manage'],description:'Update the subject and plain-text body of an existing account email template.',
    objectId:(_key,args)=>args.templateId,
    schema:z.strictObject({templateId:id,subject:z.string().min(1).max(998),text:z.string().min(1).max(8000)}),target:a=>'email-template/'+a.templateId,
    async snapshot(db,a,{email=emailRequest}={}){
      const {data}=await email('/email_templates/'+a.templateId);
      if(data?.id!==a.templateId)throw Object.assign(Error('Template unavailable'),{status:404});
      return view({subject:data.subject,text:data.text_body||''},{subject:a.subject,text:a.text},{templateId:a.templateId});
    },
    async dispatch(db,a,s,{email=emailRequest}={}){await email('/email_templates/'+a.templateId,{method:'PATCH',body:{subject:a.subject,text_body:a.text}});},
  },
};
