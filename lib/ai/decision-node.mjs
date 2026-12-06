import { readPreTransferContext } from '../acd/pre-transfer-context.mjs';
import { workflowAssistantApiKey } from './workflow-assistant-account.mjs';
import { evaluateDecisionRouting } from './decision-routing.mjs';

export function handoffMessageText(message) {
  if (typeof message?.text === 'string' && message.text.trim()) return message.text;
  if (typeof message?.content === 'string') return message.content;
  if (!Array.isArray(message?.content)) return '';
  return message.content.filter(part => ['text','input_text','output_text'].includes(part?.type) && typeof part.text === 'string').map(part => part.text).join('');
}

/** Ongoing conversations may not expose messages yet. Never wait for insights. */
export async function readHandoffTranscript(db, {aiCallControlId,workflowId}, request=fetch) {
  if(!aiCallControlId||!workflowId) return null;
  const w=(await db.query('SELECT ai_assistant_id FROM aa_workflows WHERE id=$1 AND is_active=true',[workflowId])).rows[0];
  if(!w?.ai_assistant_id) return null;
  const signal=AbortSignal.timeout(2500);
  const boundedRequest=(url,options)=>request(url,{...options,signal});
  const apiKey=await workflowAssistantApiKey(w.ai_assistant_id,{db,request:boundedRequest});
  const get=async path=>{const r=await request(`https://api.telnyx.com/v2${path}`,{headers:{Authorization:`Bearer ${apiKey}`},signal,cache:'no-store'});if(!r.ok) return null;return (await r.json()).data;};
  const params=new URLSearchParams({'metadata->call_control_id':`eq.${aiCallControlId}`,'metadata->assistant_id':`eq.${w.ai_assistant_id}`,'page[size]':'2'});
  const list=await get(`/ai/conversations?${params}`);
  if(!Array.isArray(list)||list.length!==1||list[0].metadata?.call_control_id!==aiCallControlId||list[0].metadata?.assistant_id!==w.ai_assistant_id) return null;
  const messages=await get(`/ai/conversations/${encodeURIComponent(list[0].id)}/messages`);
  if(!Array.isArray(messages)) return null;
  const transcript=messages.filter(m=>['user','assistant'].includes(m.role)).map(m=>({role:m.role,text:handoffMessageText(m)})).filter(m=>m.text.trim()).map(m=>`${m.role}: ${m.text}`).join('\n').slice(-20000);
  return transcript?{conversation_id:list[0].id,transcript}:null;
}
export async function runAiDecisionNode(db,config,clientState,explicitContext,{onModelResponse}={}) {
  const scope={workflowId:clientState.agent_assist_config?.workflow_id,aiCallControlId:clientState.ai_call_control_id};
  const packet=await readPreTransferContext(db,scope);
  let conversation=null;
  try {conversation=await readHandoffTranscript(db,scope);}catch{/* Current brief still supports immediate routing. */}
  const context={summary:[packet?.summary,explicitContext].filter(value=>typeof value==='string'&&value.trim()).join('\n\nAdditional context:\n'),slots:packet?.slots||{},...conversation};
  return runRoutingDecision(db,config,context,{onModelResponse});
}

export async function runRoutingDecision(db,config,context,options={}) {
  const [queues,skills]=await Promise.all([db.query('SELECT id,name,display_name,description,routing_strategy FROM cc_queues WHERE enabled=true AND active=true'),db.query('SELECT name,description FROM skills WHERE is_active=true')]);
  return evaluateDecisionRouting({config,context,queues:queues.rows,skills:skills.rows,...options});
}
