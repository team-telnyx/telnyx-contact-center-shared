import {canOpenCopilot,copilotScreens} from '@/lib/admin-chat/workspaces.mjs';
import { withPermission } from '@/lib/authz/guard';
import { connectAdminTools } from '@/lib/admin-chat/mcp';

const directoryTools = {
  number:'list_phone_numbers',flow: 'list_call_app_flows', workflow:'list_workflows',status:'list_statuses',
  user: 'list_users',
  queue: 'list_queues',
  reportQueue: 'list_reporting_queues',
  reportTeam:'describe_supervisor_reports', reportAgent:'describe_supervisor_reports',
  team: 'list_teams',
  skill: 'list_skills',
  mailbox: 'list_email_mailboxes',
  schedule: 'list_schedules',
  wrapup: 'list_wrapup_codes',
  profile: 'list_messaging_profiles',
  assistant: 'list_ai_assistants',
  texml: 'list_voice_applications',
  voice: 'list_voice_applications',
};
const pageSize = 25;
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export const GET = withPermission(
  copilotScreens,
  async (request, _context, authz) => {

    const params = new URL(request.url).searchParams;
    const kind = params.get('kind');
    authz.workspace=params.get('workspace')||'admin';
    if(!canOpenCopilot(authz.can,authz.workspace) || (authz.workspace==='admin'&&!authz.can('ai_models:read')) ||
       (authz.workspace!=='admin' && kind!=='user' && !(authz.workspace==='supervisor'&&['reportQueue','reportTeam','reportAgent','queue','assistant'].includes(kind))))return reply({},403);
    const page = Number(params.get('page') ?? 1);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000 ||
      !Object.hasOwn(directoryTools, kind)
    )
      return reply({}, 400);
    const offset = (page - 1) * pageSize;
    if (kind === 'user' && authz.workspace !== 'admin')
      return reply({items:page === 1 ? [{id:String(authz.user.id),name:authz.user.username || String(authz.user.id)}] : [],next:null});
    let result;
    if(kind==='number' && !authz.can('numbers:read'))return reply({},403);
    {
      const mcp = await connectAdminTools({ request, authz, signal: request.signal });
      try {
        const reportFilter = authz.workspace === 'supervisor' && ({reportTeam:'teamIds',reportAgent:'agentIds',reportQueue:'queueIds'})[kind];
        const selector = authz.workspace === 'supervisor' && kind === 'assistant' ? 'list_reporting_assistants' : directoryTools[kind];
        const tool = mcp.tools[reportFilter ? 'describe_supervisor_reports' : authz.workspace === 'supervisor' && kind === 'queue' ? 'live_queue_activity' : selector];
        if (!tool) return reply({}, 403);
        let args = { offset };
        if (['number','team', 'assistant', 'profile'].includes(kind)) args = { page };
        if (kind === 'texml' || kind === 'voice')
          args = { page, kind: kind === 'voice' ? 'voice-api' : 'texml' };
        if (reportFilter) args = {offset,dataset:params.get('dataset') || (kind==='reportQueue'?'queue_traffic':'agent_handling'),filter:reportFilter};
        result = await tool.execute(args);
      } finally {
        await mcp.close();
      }
    }
    const rows = result.queues || result.items;
    const items = rows.map((row) => ({
      id: String(row.id),
      name: row.phone_number || row.username || row.display_name || row.name || String(row.id),
    }));
    return reply({
      items,
      next: result.nextPage ?? (result.nextOffset != null || offset + pageSize < result.total ? page + 1 : null),
    });
  },
  { webSessionOnly: true },
);
