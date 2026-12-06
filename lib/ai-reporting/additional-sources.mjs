// Approved business adapters. All source identifiers below are fixed in code.
export function additionalSource(dataset, details) {
  const evidence=details?`,ARRAY(SELECT DISTINCT s.queue_id FROM acd_segments s WHERE s.work_item_id=w.id AND s.queue_id IS NOT NULL) segment_queues,
    ARRAY(SELECT DISTINCT s.agent_id FROM acd_segments s WHERE s.work_item_id=w.id AND s.agent_id IS NOT NULL) segment_agents`:'';
  const shared=`w.id work_item_id,w.channel,w.queue_id${evidence}`;
  if(dataset==='message_volumes')return {columns:[],sql:`SELECT m.id::text,m.created_at cohort_at,m.sender_role,NULL::text agent_id,${shared}
    FROM acd_messages m JOIN acd_work_items w ON w.id=m.work_item_id`};
  if(dataset==='workflow_sessions')return {columns:['f.workflow_name'],sql:`SELECT s.id::text,s.started_at cohort_at,s.completed_at,s.status,s.workflow_id::text,flow.name workflow_name,NULL::text agent_id,${shared}
    FROM aa_workflow_sessions s JOIN aa_workflows flow ON flow.id=s.workflow_id JOIN acd_work_items w ON w.id=s.work_item_id`};
  if(dataset==='assisted_intake')return {columns:['f.queue_name'],sql:`SELECT w.id::text id,w.id work_item_id,w.channel,v.queue_id,q.name queue_name,
    v.started_at cohort_at,v.outcome,CASE WHEN w.channel='voice' THEN a.answered_at ELSE m.served_at END served_at,
    CASE WHEN w.channel='voice' THEN a.agent_id ELSE m.service_agent_id END agent_id
    FROM acd_work_items w JOIN LATERAL (SELECT s.* FROM acd_segments s WHERE s.work_item_id=w.id AND s.kind='queue_wait' ORDER BY s.seq LIMIT 1) v ON true
    LEFT JOIN cc_queues q ON q.id=v.queue_id
    LEFT JOIN LATERAL (SELECT s.kind,s.queue_id,s.agent_id,s.answered_at FROM acd_segments s WHERE s.work_item_id=w.id AND s.seq>v.seq AND s.kind IN ('agent','queue_wait','park') ORDER BY s.seq LIMIT 1) a
      ON w.channel='voice' AND a.kind='agent' AND a.queue_id=v.queue_id AND v.outcome='answered' AND a.answered_at>=v.started_at
    LEFT JOIN LATERAL (SELECT m.served_at,m.service_agent_id FROM acd_sla_measurements m WHERE m.work_item_id=w.id AND m.channel='chat' AND m.queue_id=v.queue_id
      AND m.served_at>=v.started_at AND NOT EXISTS(SELECT 1 FROM acd_segments s WHERE s.work_item_id=w.id AND s.kind='queue_wait' AND s.seq>v.seq AND s.started_at<=m.served_at)
      ORDER BY m.served_at LIMIT 1) m ON w.channel='chat'
    WHERE w.direction='inbound' AND ((w.channel='chat' AND EXISTS(SELECT 1 FROM cc_widget_handoffs h WHERE h.work_item_id=w.id))
      OR (w.channel='voice' AND (nullif(w.attributes#>>'{handoff,provider_conversation_id}','') IS NOT NULL OR nullif(w.attributes->>'ai_call_control_id','') IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM acd_assistant_invites i WHERE i.work_item_id=w.id AND (i.provider_call_id=w.attributes->>'ai_call_control_id' OR i.transcript_state->>'conversationId'=w.attributes#>>'{handoff,provider_conversation_id}'))))`};
  if(dataset==='ai_handoffs')return {columns:[],sql:`SELECT h.id::text,h.created_at cohort_at,h.status,NULL::text agent_id,${shared}
    FROM aa_ai_handoff_events h JOIN acd_work_items w ON w.id=h.work_item_id`};
  if(dataset==='copilot_requests')return {columns:[],sql:`SELECT r.work_item_id::text||':'||r.agent_id||':'||r.request_id::text id,r.created_at cohort_at,r.state status,r.agent_id,${shared}
    FROM acd_chat_copilot_requests r JOIN acd_work_items w ON w.id=r.work_item_id`};
  if(dataset==='form_submissions'||dataset==='form_choices')return {columns:['f.form_version_name','f.catalog_schema'],sql:`SELECT s.id::text,s.created_at cohort_at,s.status,au.id agent_id,
    s.form_id::text||':'||s.form_version::text form_version_id,d.name||' · v'||s.form_version::text form_version_name,
    ${dataset==='form_choices'?'v.schema':'NULL::jsonb'} catalog_schema,${details&&dataset==='form_choices'?'s.data':'NULL::jsonb'} answers,${shared}
    FROM form_submissions s JOIN form_definitions d ON d.id=s.form_id JOIN form_versions v ON v.form_id=s.form_id AND v.version=s.form_version
    JOIN acd_work_items w ON w.id=s.work_item_id LEFT JOIN users au ON au.username=s.agent_username ${dataset==='form_choices'?"WHERE s.status='submitted'":''}`};
  if(dataset==='task_outcomes')return {columns:[],sql:`SELECT t.id,t.created_at cohort_at,t.resolved_at,t.status,t.assigned_to agent_id,t.task_type,t.priority,${shared}
    FROM tasks t JOIN acd_work_items w ON w.id::text=t.interaction_id WHERE t.deleted_at IS NULL`};
  if(dataset==='contact_activity')return {columns:[],sql:`SELECT c.id,c.created_at cohort_at,c.created_by agent_id,NULL::text channel,NULL::text queue_id,
    COALESCE(NULLIF(trim(c.phone),''),NULLIF(trim(c.mobile),''),NULLIF(trim(c.business_phone_1),''),NULLIF(trim(c.business_phone_2),''),NULLIF(trim(c.home_phone_1),''),NULLIF(trim(c.home_phone_2),'')) IS NOT NULL has_phone,
    COALESCE(NULLIF(trim(c.email_address_1),''),NULLIF(trim(c.email_address_2),'')) IS NOT NULL has_email FROM contacts c WHERE c.deleted_at IS NULL`};
  if(dataset==='artifact_coverage')return {columns:[],sql:`SELECT w.id::text,w.created_at cohort_at,NULL::text agent_id,${shared},
    EXISTS(SELECT 1 FROM acd_recordings r WHERE r.work_item_id=w.id) has_recording,
    EXISTS(SELECT 1 FROM acd_transcripts t WHERE t.work_item_id=w.id) has_transcript FROM acd_work_items w WHERE w.channel IN ('voice','video')`};
  return null;
}

export function registeredFormFields(schema) {
  return (Array.isArray(schema?.fields)?schema.fields:[]).filter(f=>['select','radio','checkbox'].includes(f.type)&&typeof f.id==='string'&&f.id.length<=100)
    .map(f=>({...f,options:f.type==='checkbox'?[{value:true,label:'Yes'},{value:false,label:'No'}]:
      (Array.isArray(f.options)?f.options:[]).filter(o=>o&&typeof o==='object'&&['string','number'].includes(typeof o.value)&&JSON.stringify(o.value).length<=50).map(o=>({value:o.value,label:String(o.label??o.value)}))}));
}
const choiceId=(field,option)=>field+':'+JSON.stringify(option);
export function formChoiceFacets(row) {
  return registeredFormFields(row.catalog_schema).map(f=>{
    const id=row.form_version_id+':'+f.id,label=row.form_version_name+' · '+(f.label||f.id);
    return {field:{id,label},choices:[...f.options.map(o=>({id:choiceId(id,o.value),label:label+' · '+o.label})),{id:id+':__missing__',label:label+' · Missing or invalid'}]};
  });
}
export function additionalSamples(row,dataset,asOf) {
  if(dataset==='form_choices')return registeredFormFields(row.catalog_schema).map(f=>{
    const fieldId=row.form_version_id+':'+f.id,label=row.form_version_name+' · '+(f.label||f.id),value=row.answers?.[f.id],option=f.options.find(o=>o.value===value);
    return {identity:fieldId,dimensions:{field:{id:fieldId,label},choice:{id:option?choiceId(fieldId,option.value):fieldId+':__missing__',label:option?.label||'Missing or invalid'}},values:{selected:option?1:0,missing:option?0:1}};
  });
  let values={};
  if(dataset==='assisted_intake'){
    const served=row.served_at!=null && +new Date(row.served_at)<=asOf;
    const abandoned=!served && row.outcome==='abandoned';
    values={entered:1,served:Number(served),abandoned:Number(abandoned),unconfirmed:Number(!served&&!abandoned),waitSeconds:served?(+new Date(row.served_at)-+new Date(row.cohort_at))/1000:null};
  }
  if(dataset==='message_volumes')values={[row.sender_role]:1};
  if(dataset==='workflow_sessions'){
    const elapsed=(+new Date(row.completed_at)-+new Date(row.cohort_at))/1000,timed=row.status==='completed'&&row.completed_at!=null&&Number.isFinite(elapsed)&&elapsed>=0&&+new Date(row.completed_at)<=asOf;
    values={[row.status==='in_progress'?'inProgress':row.status]:1,sessions:1,timed:timed?1:0,completionSeconds:timed?elapsed:null};
  }
  if(dataset==='ai_handoffs')values={[row.status==='processed'?'processed':['pending','pending_session'].includes(row.status)?'pending':['error','failed'].includes(row.status)?'failed':'other']:1};
  if(dataset==='copilot_requests'||dataset==='form_submissions')values={[row.status]:1};
  if(dataset==='task_outcomes'){
    const elapsed=(+new Date(row.resolved_at)-+new Date(row.cohort_at))/1000,timed=['resolved','closed'].includes(row.status)&&row.resolved_at!=null&&Number.isFinite(elapsed)&&elapsed>=0&&+new Date(row.resolved_at)<=asOf;
    values={[row.status==='in_progress'?'inProgress':row.status]:1,timed:timed?1:0,resolutionSeconds:timed?elapsed:null};
  }
  if(dataset==='contact_activity')values={[row.has_phone&&row.has_email?'both':row.has_phone?'phoneOnly':row.has_email?'emailOnly':'neither']:1};
  if(dataset==='artifact_coverage')values={[row.has_recording&&row.has_transcript?'both':row.has_recording?'recordingOnly':row.has_transcript?'transcriptOnly':'neither']:1};
  return [{values}];
}
