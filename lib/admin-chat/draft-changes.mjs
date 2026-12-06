import {z} from 'zod';
import {digest} from '../ai-reporting/hash.mjs';
import {normalizeResource} from '../schedules/evaluator.mjs';
import {checkProcessGraph} from '../processes/catalog.mjs';
import {publish} from '../processes/runtime.mjs';
const id=z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const base={highImpact:false,async authorize(db,a,scopes){if(scopes.some(s=>s.restricted))throw Object.assign(Error('Draft outside scope'),{status:404});}};
const stale=()=>Object.assign(Error('Draft changed'),{status:409});
const view=(before,after,revision,impact)=>({before,after,revision,impact,matches:digest(before)===digest(after)});
export const draftChanges={
  propose_calendar_exception:{...base,family:'schedules',permissions:['schedules:read','schedules:update'],
    description:'Add or edit a closed date range in a calendar draft. Published routing uses the previously published revision.',
    schema:z.strictObject({calendarId:id,entryId:id,name:z.string().min(1).max(100),startDate:z.iso.date(),endDate:z.iso.date(),repeat:z.enum(['once','annual'])}),
    target:a=>'calendar/'+a.calendarId,
    async snapshot(db,a){const row=(await db.query("SELECT draft,edit_version FROM cc_schedule_resources WHERE id=$1 AND kind='calendar' AND archived_at IS NULL",[a.calendarId])).rows[0];if(!row)throw stale();
      const entry={id:a.entryId,name:a.name,availability:'closed',periods:[],startDate:a.startDate,endDate:a.endDate,repeat:a.repeat};
      const current=row.draft.definition.entries||[];const draft=normalizeResource({...row.draft,definition:{...row.draft.definition,entries:[...current.filter(e=>e.id!==entry.id),entry]}});
      return {...view(current.find(e=>e.id===entry.id)||null,draft.definition.entries.find(e=>e.id===entry.id),row.edit_version,{calendarId:a.calendarId}),draft};
    },
    async dispatch(db,a,s,services,actor){if(!(await db.query('UPDATE cc_schedule_resources SET draft=$3,edit_version=edit_version+1,updated_by=$4,updated_at=now() WHERE id=$1 AND edit_version=$2',[a.calendarId,s.revision,s.draft,actor])).rowCount)throw stale();},
  },
  propose_workflow_draft_description:{...base,family:'workflows',objectId:(_key,a)=>a.workflowId,permissions:['workflows:read','workflows:update'],description:'Edit the description of an inactive Agent Assist workflow.',
    schema:z.strictObject({workflowId:z.uuid(),description:z.string().trim().min(1).max(1000)}),target:a=>'workflow/'+a.workflowId,
    async snapshot(db,a){const row=(await db.query('SELECT name,description,updated_at::text AS revision FROM aa_workflows WHERE id=$1 AND NOT is_active',[a.workflowId])).rows[0];if(!row)throw stale();return view(row.description,a.description,row.revision,{workflow:row.name});},
    async dispatch(db,a,s){if(!(await db.query('UPDATE aa_workflows SET description=$2,updated_at=clock_timestamp() WHERE id=$1 AND updated_at=$3::timestamptz AND NOT is_active',[a.workflowId,a.description,s.revision])).rowCount)throw stale();},
  },
  propose_widget_welcome:{...base,family:'widgets',objectId:(_key,a)=>a.widgetId,permissions:['widgets:read','widgets:update'],description:'Update the welcome message of a widget draft while preserving its published revision.',
    schema:z.strictObject({widgetId:z.uuid(),message:z.string().trim().max(1000)}),target:a=>'widget/'+a.widgetId,
    async snapshot(db,a){const row=(await db.query("SELECT id,edit_version,config->'content'->>'welcomeMessage' AS welcome FROM cc_widget_revisions WHERE state='draft' AND widget_id=$1",[a.widgetId])).rows[0];
      if(!row||row.welcome===null)throw stale();return view(row.welcome,a.message,row.edit_version,{widgetId:a.widgetId,revisionId:row.id});},
    async dispatch(db,a,s,services,actor){if(!(await db.query("UPDATE cc_widget_revisions SET config=jsonb_set(config,'{content,welcomeMessage}',to_jsonb($3::text)),edit_version=edit_version+1 WHERE id=$1 AND state='draft' AND edit_version=$2",[s.impact.revisionId,s.revision,a.message])).rowCount)throw stale();
      await db.query("INSERT INTO cc_widget_audit(widget_id,actor_id,action,details) VALUES($1,$2,'widget.draft.updated',$3)",[a.widgetId,actor,{source:'mcp'}]);},
  },
  propose_process_publication:{...base,highImpact:true,family:'processes',objectId:(key,a)=>key.startsWith('process_definitions:')?a.flowId:undefined,permissions:['process_definitions:read','process_definitions:publish','forms:read','queues:read'],
    description:'Validate and publish a reviewed process definition revision with its pinned forms and queues.',
    schema:z.strictObject({flowId:id}),target:a=>'process/'+a.flowId,
    async snapshot(db,a){
      const row=(await db.query("SELECT id,name,nodes,edges,variables,metadata,updated_at::text AS revision FROM voice_flows WHERE id=$1 AND metadata->>'flowKind'='process'",[a.flowId])).rows[0];if(!row)throw stale();
      const checked=checkProcessGraph(row,{publish:true});if(checked.errors?.length)throw stale();
      const latest=(await db.query('SELECT version,graph FROM cc_process_versions WHERE flow_id=$1 ORDER BY version DESC LIMIT 1',[a.flowId])).rows[0];
      const draft=digest([row.name,row.nodes,row.edges,row.variables,row.revision]),desired={draft};
      const matching=latest?.graph?.metadata?.mcpDraftDigest===draft;
      return {...view(matching?desired:{version:latest?.version||0},desired,row.revision,{flowId:row.id,name:row.name,nodes:row.nodes.length}),matches:matching};
    },
    async dispatch(db,a,s,services,actor){const result=await publish(db,a.flowId,actor,s.revision);
      await db.query("UPDATE cc_process_versions SET graph=jsonb_set(graph,'{metadata}',COALESCE(graph->'metadata','{}'::jsonb)||jsonb_build_object('mcpDraftDigest',$3::text)) WHERE flow_id=$1 AND version=$2",[a.flowId,result.version,s.after.draft]);},
  },
};
