import { liveQueueTool, staffingTool } from './supervisor-monitoring.mjs';
import { canReport } from './queue-reports.mjs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import { personalCommands } from './personal-tools.mjs';

const common={
  mcp_connection:'connect-mcp',getting_started:'getting-started',availability:'agent/status-and-queues',transfers:'webrtc-phone/transfer-consult',
  calls:'agent/handling-calls',performance:'agent/dashboard',softphone:'webrtc-phone/active-call-controls',wrapup:'agent/wrapup',calendar:'agent/workforce',profile:'profile',
};
const supervisor={monitoring:'supervisor/monitoring',analytics:'supervisor/analytics',reporting:'supervisor/ai-reporting',planning:'supervisor/workforce',coaching:'supervisor/quality'};
const admin={configuration:'administration/administration-chat',queue_configuration:'administration/queues',messaging:'administration/sms',email:'administration/email',permissions:'administration/permissions'};
export function workspaceCommands(authz,scopeFor,db,workspace,reportsEnabled,timezone) {
  const articles={...common,...(workspace!=='agent'?supervisor:{}),...(workspace==='admin'?admin:{})};
  const tools={
    contact_center_help:{family:'guides',description:'Read the product manual for availability and Away status, queue activation, softphone transfers, reporting or your workspace. Cite articleHref.',schema:z.strictObject({topic:z.enum(Object.keys(articles))}),async run({topic}){
      const slug=articles[topic];
      const markdown=await readFile(join(process.cwd(),'content/help',slug+'.mdx'),'utf8');
      return {articleHref:'/help/'+slug,text:markdown.replace(/^---[\s\S]*?---\s*/,'').slice(0,20000)};
    }},
  };
  Object.assign(tools, personalCommands(authz,scopeFor,db,timezone));
  if (authz.can('monitor:read')) {
    tools.live_queue_activity = liveQueueTool(db,scopeFor);
    if (workspace !== 'agent') {
      const reportsAllowed = canReport(authz) && (!authz.oauthScopes || authz.oauthScopes.has('cc.reports.read'));
      tools.get_queue_staffing = staffingTool(db,scopeFor,authz,reportsAllowed,reportsEnabled);
    }
  }
  return tools;
}
