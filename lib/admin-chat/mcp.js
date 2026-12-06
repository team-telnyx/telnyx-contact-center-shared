import { artifactContent, reportExportCommands, flowImageCommand } from './artifacts.mjs';
import { generateCopilotImage } from './images.mjs';
import { resolveImageGenerator } from '@/lib/ai-operations/runtime.mjs';
import { supervisorReportCommands } from './supervisor-reports.mjs';
import { supervisorExceptions } from './supervisor-exceptions.mjs';
import { incidentToolNames } from './incident-reports.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {workspaceCommands} from './workspace-tools.mjs';
import {workspaceTool,canOpenCopilot,workspaces} from './workspaces.mjs';
import {accessible,visibleIds,queueConfigConditions,toolScope,channelObjectConditions} from './tool-scope.mjs';
import { readCommands } from './read-commands.mjs';
import { changes } from './change-adapters.mjs';
import { prepareOperation, inspectOperation } from './operations.mjs';
import { allowsTool, checkControl, controlRules, toolFamily } from './control-store.mjs';
import { canReport, listReportingQueues, queueReportCommand, ReportParameterError } from './queue-reports.mjs';
import { jsonSchema, tool } from 'ai';
import { z } from 'zod';
import { HELP_TOPICS } from '@/lib/help/help-registry';
import { requirePermission } from '@/lib/authz/guard';
import { listProviderDirectory } from '@/lib/admin-chat/provider-directories.mjs';
import { listTeams } from '@/lib/teams/store.mjs';
import { proposeQueueDescription } from '@/lib/admin-chat/queue-proposal.mjs';

import { getPostgresPool } from '@/lib/postgres.mjs';
import { buildTelnyxV2Url } from '@/lib/telnyx';

const isConversationReport = name =>
  ['trace_latest_email','trace_latest_voice_call','summarize_assistant_handoffs',...incidentToolNames].includes(name) || name === 'generate_assistant_period_report' || name === 'analyze_recent_assistant_conversations';

const topics = {
  queues: 'admin.queues.screen',
  teams: 'admin.teams.screen',
  voice: 'admin.call-flows.screen',
  wrapup: 'admin.wrapup-codes.screen',
  schedules: 'admin.system.schedules.screen',
  sms: 'admin.sms.screen',
  email: 'admin.email.screen',
  assistants: 'admin.ai-assistants.screen',
};

export function createAdminMcpServer({ authz, authorize, searchQuery, signal, publicOrigin, reportContext, control, verifyPrincipal, externalImageEnabled }) {
  const workspace=authz.workspace || 'admin';
  const external = control?.surface === 'external';
  const commands = {
    configuration_guide: {
      description:
        'Read the Contact Center configuration guide for this topic. Returns product guidance and a Help link.',
      schema: z.strictObject({ topic: z.enum(Object.keys(topics)) }),
      async run({ topic }) {
        const { title, summary, paragraphs, articleHref } = HELP_TOPICS[topics[topic]];
        return { title, summary, paragraphs, articleHref };
      },
    },
  };
  if (canReport(authz)) {
    const owner = String(authz.user.id);
    commands.list_reporting_queues = {
      description: 'List queues with visible historical reporting evidence.',
      schema: z.strictObject({ offset: z.number().int().min(0).optional() }),
      async run({offset = 0}) {
        await currentScope('reports:ai');
        const queues = await listReportingQueues(getPostgresPool(),owner);
        return {items:queues.slice(offset,offset+25),nextOffset:offset+25<queues.length ? offset+25 : null};
      },
    };
    if (workspace !== 'agent')
      Object.assign(commands, supervisorReportCommands(getPostgresPool(), owner, reportContext || {}, () => currentScope('reports:ai')));
    if (workspace !== 'agent' && authz.can('interactions_history:read') && authz.can('monitor:read'))
      commands.list_supervisor_exceptions = supervisorExceptions(getPostgresPool(),owner,reportContext || {}, async () => {
        await currentScope('interactions_history:read');
        return currentScope('monitor:read');
      });
    if (workspace !== 'agent' && authz.can('reports:export'))
      Object.assign(commands, reportExportCommands(getPostgresPool(), owner, currentScope, external));
    commands.generate_queue_report = queueReportCommand(getPostgresPool(), owner, reportContext, () => currentScope('reports:ai'));
  }
  if (authz.can('queues:read')) {
    commands.get_queue = {
      description:'Inspect the live configuration of a queue by its exact ID.',
      schema:z.strictObject({queueId:z.string().min(1).max(160)}),
      async run({queueId}) {
        const scope=await currentScope('queues:read');
        accessible(scope,queueId,'queueIds');
        const result=await getPostgresPool().query('SELECT id,name,display_name,description,enabled,routing_strategy,max_wait_time_secs FROM cc_queues WHERE id=$1',[queueId]);
        if(!result.rowCount) throw Error('Queue unavailable');
        return result.rows[0];
      },
    };
    commands.list_queues = {
      description:
        'List live queue names, enabled state, routing strategy and maximum wait in seconds. Filter by name and paginate with offset.',
      schema: z.strictObject({ name: z.string().max(100).optional(), offset: z.number().int().min(0).optional() }),
      async run({ name, offset = 0 }) {
        const scope = await currentScope('queues:read');
        const params = [];
        const conditions = queueConfigConditions(scope, 'id', params);
        if (name) {
          params.push(name);
          conditions.push(`strpos(lower(concat_ws(' ', name, display_name)), lower($${params.length})) > 0`);
        }
        params.push(offset);
        const result = await getPostgresPool().query(
          `SELECT id, name, display_name, description, routing_strategy, enabled, max_wait_time_secs FROM cc_queues
           ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
           ORDER BY name,id LIMIT 26 OFFSET $${params.length}`,
          params,
        );
        return { queues: result.rows.slice(0, 25), nextOffset: result.rows.length > 25 ? offset + 25 : null };
      },
    };
  }
  async function currentScope(permission) {
    const current = await authorize(permission);
    if (String(current.user.id) !== String(authz.user.id)) throw new Error('Access expired');
    return toolScope(current.scope,current.access,permission,getPostgresPool(),current.user);
  }
  if (authz.can('teams:read')) {
    commands.list_teams = {
      description: 'List visible teams, their active state and member counts.',
      schema: z.strictObject({
        name: z.string().max(100).optional(),
        page: z.number().int().min(1).max(10000).optional(),
      }),
      async run({ name, page }) {
        const scope = await currentScope('teams:read');
        return listTeams(getPostgresPool(), {
          page,
          pageSize: 25,
          q: name,
          teamIds: visibleIds(scope,'teamIds'),
        });
      },
    };
  }
  if (authz.can('system_settings:read')) {
    commands.list_voice_applications = {
      description: 'List Telnyx Call Control, TeXML or SIP connections by type, name and ID.',
      schema: z.strictObject({ kind: z.enum(['voice-api','texml','credential','ip','fqdn']), page: z.number().int().min(1).optional() }),
      async run({ kind, page = 1 }) {
        const ids = visibleIds(await currentScope('system_settings:read'));
        return listProviderDirectory(kind, page, 25, signal, ids);
      },
    };
  }
  if (authz.can('messaging_admin:read')) {
    commands.list_messaging_profiles = {
      description: 'List Telnyx messaging profile names and IDs.',
      schema: z.strictObject({ page: z.number().int().min(1).optional() }),
      async run({ page = 1 }) {
        const ids = visibleIds(await currentScope('messaging_admin:read'));
        return listProviderDirectory('sms', page, 25, signal, ids);
      },
    };
  }
  if (authz.can('ai_assistants:read')) {
    commands.list_ai_assistants = {
      description: 'List Telnyx AI assistants with their names, IDs and configured models.',
      schema: z.strictObject({ page: z.number().int().min(1).optional() }),
      async run({ page = 1 }) {
        const ids = visibleIds(await currentScope('ai_assistants:read'));
        return listProviderDirectory('assistants', page, 25, signal, ids);
      },
    };
  }
  if (workspace === 'supervisor' && canReport(authz) && authz.can('ai_assistants:read') && authz.can('ai_insights:read')) {
    commands.list_reporting_assistants = {family:'assistants',description:'Find assistant names and IDs available for full-cohort reports.',schema:z.strictObject({page:z.int().min(1).optional()}),
      async run({page=1}) {
        for (const key of ['reports:read','reports:ai','screen:supervisor.ai-reporting','ai_insights:read']) {
          if ((await currentScope(key)).restricted) throw Object.assign(Error('Full cohort permission required'),{status:403});
        }
        const result = await commands.list_ai_assistants.run({page});
        return {...result,items:result.items.map(({id,name})=>({id,name}))};
      },
    };
  }
  if (authz.can('email_admin:read') && authz.can('queues:read')) {
    commands.list_email_mailboxes = {
      description: 'List configured mailbox names, their queues and whether routing and sending are enabled.',
      schema: z.strictObject({ offset: z.number().int().min(0).optional() }),
      async run({ offset = 0 }) {
        const scope = await currentScope('email_admin:read'),
          queues = await currentScope('queues:read');
        const params = [];
        const where = [...queueConfigConditions(queues, 'queue_id', params), ...channelObjectConditions(scope, 'email', params)];
        params.push(offset);
        const { rows } = await getPostgresPool().query(
          `SELECT id,name,queue_id,routing_enabled,sending_enabled FROM cc_email_mailboxes
          WHERE ${where.join(' AND ')} ORDER BY name,id LIMIT 26 OFFSET $${params.length}`,
          params,
        );
        return { items: rows.slice(0, 25), nextOffset: rows.length > 25 ? offset + 25 : null };
      },
    };
  }
  const directories = [
    [
      'list_skills',
      'skills:read',
      'List configured skills, categories and active status.',
      'SELECT id,name,category,is_active FROM skills ORDER BY name,id',
    ],
    [
      'list_wrapup_codes',
      'wrapup_codes:read',
      'List wrap-up codes, their display order and default status.',
      'SELECT id,name,is_active,is_default,display_order FROM cc_wrapup_codes ORDER BY display_order,name,id',
    ],
    [
      'list_schedules',
      'schedules:read',
      'List business schedules and calendars with publication state.',
      "SELECT id,kind,draft->>'name' AS name,published_revision FROM cc_schedule_resources WHERE archived_at IS NULL ORDER BY name,id",
    ],
  ];
  for (const [name, permission, description, select] of directories) {
    if (!authz.can(permission)) continue;
    commands[name] = {
      description,
      schema: z.strictObject({ offset: z.number().int().min(0).optional() }),
      async run({ offset = 0 }) {
        const scope=await currentScope(permission);
        const ids=visibleIds(scope);
        const [from,order]=select.split(' ORDER BY ');
        const { rows } = await getPostgresPool().query('SELECT * FROM ('+from+') d WHERE ($1::text[] IS NULL OR id=ANY($1)) ORDER BY '+order+' LIMIT 26 OFFSET $2',[ids,offset]);
        return { items: rows.slice(0, 25), nextOffset: rows.length > 25 ? offset + 25 : null };
      },
    };
  }
  if (authz.can('queues:read') && authz.can('queues:update')) {
    commands.propose_queue_description = {
      description:
        'Prepare a queue description change for human review. Obtain the exact queue ID via list_queues. The administrator must press Apply to save.',
      schema: z.strictObject({ queueId: z.string().min(1).max(160), description: z.string().trim().min(1).max(1000),requestId:z.uuid().optional() }),
      async run({ queueId, description,requestId }) {
        const read = await currentScope('queues:read'),
          write = await currentScope('queues:update');
        accessible(read,queueId,'queueIds');accessible(write,queueId,'queueIds');
        const proposal = await proposeQueueDescription(getPostgresPool(), authz.user.id, queueId, description,{requestId,grantId:authz.grantId});
        if (publicOrigin)
          proposal.reviewUrl = new URL('/admin/administration-chat?proposal=' + proposal.id, publicOrigin).href;
        return proposal;
      },
    };
  }
  Object.assign(commands,readCommands(authz,currentScope,getPostgresPool()));
  if (workspace === 'admin' && commands.inspect_call_app_flow)
    commands.render_call_app_flow = flowImageCommand(commands.inspect_call_app_flow, external, async id =>
      accessible(await currentScope('call_flows:read'), id));
  if (external && externalImageEnabled && workspace === 'admin' && authz.can('ai_models:read')) {
    commands.generate_image = {
      family:'images', artifact:true,
      description:'Generate a standalone illustration with the globally configured image model and return a PNG. Send only the requested illustration brief. For saved flows use render_call_app_flow. For actual statistics generate a report and use export_report_chart.',
      schema:z.strictObject({prompt:z.string().trim().min(1).max(4000)}),
      async run({prompt}) {
        await currentScope('ai_models:read');
        const {model,provider} = await resolveImageGenerator();
        if (!provider) throw Object.assign(Error('Image generation is unavailable.'), {status:422});
        const bytes = await generateCopilotImage(model, prompt, AbortSignal.any([signal, AbortSignal.timeout(150000)].filter(Boolean)));
        await currentScope('ai_models:read');
        return {metadata:{model}, bytes, type:'image/png'};
      },
    };
  }
  for (const [name, change] of Object.entries(changes)) {
    if ((authz.oauthScopes && !authz.oauthScopes.has('cc.config.propose')) || !change.permissions.every(p => authz.can(p)) || (authz.grantId && change.provider && !authz.providerManage)) continue;
    commands[name] = {family:change.family,requiredFamilies:change.requiredFamilies,description:change.description,schema:change.schema.extend({requestId:z.uuid().optional()}),
      async run(args) {
        const result=await prepareOperation(getPostgresPool(),String(authz.user.id),name,args,authz.grantId);
        if(publicOrigin)result.reviewUrl=new URL('/admin/administration-chat?operation='+result.id,publicOrigin).href;
        return result;
      }};
  }
  if(authz.can('administration_chat:use') || authz.grantId) commands.get_operation = {
    family:'operations',description:'Read the current state of your reviewed configuration change.',schema:z.strictObject({id:z.uuid()}),
    async run({id}) {
      const db=getPostgresPool();
      const p=(await db.query('SELECT queue_id,applied_at,declined_at,expires_at FROM cc_chat_queue_proposals WHERE id=$1 AND user_id=$2 AND ($3::uuid IS NULL OR grant_id=$3)',[id,authz.user.id,authz.grantId || null])).rows[0];
      if(!p)return inspectOperation(db,String(authz.user.id),id,authz.grantId);
      accessible(await currentScope('queues:read'),p.queue_id,'queueIds');accessible(await currentScope('queues:update'),p.queue_id,'queueIds');
      return {id,queueId:p.queue_id,status:p.applied_at?'verified':p.declined_at?'declined':new Date(p.expires_at)<=new Date()?'expired':'pending'};
    },
  };
  if (searchQuery) {
    commands.web_search = {
      description: 'Search the public web with the current question supplied by the administrator.',
      schema: z.strictObject({}),
      async run() {
        const response = await fetch(buildTelnyxV2Url('/web_search'), {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: searchQuery, count: 4 }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        });
        if (!response.ok) throw new Error('Web search failed');
        const hits = (await response.json()).data?.results?.web;
        if (!Array.isArray(hits)) throw new Error('Invalid search response');
        return {
          sources: hits.slice(0, 4).map((hit) => ({
            title: hit.title,
            url: hit.url,
            excerpt: String(hit.description || hit.snippets?.[0] || '').slice(0, 600),
          })),
        };
      },
    };
  }

  const mutation = name => name.startsWith('propose_') || name.endsWith('_propose');
  Object.assign(commands,workspaceCommands(authz,currentScope,getPostgresPool(),workspace, async () => !control || allowsTool(await controlRules(control.db,control.surface),'reporting'), reportContext?.timezone));
  commands.my_copilot_access={family:'guides',description:'Describe this connection’s role, visible tools and ability to propose configuration changes.',schema:z.strictObject({}),async run(){
    return {workspace,tools:published.map(([name])=>name),configurationChanges:published.some(([name])=>mutation(name))};
  }};
  function sourceFamilies(name,cmd) {
    const families = [cmd.family || toolFamily(name),...(cmd.requiredFamilies || [])];
    if (name === 'summarize_assistant_handoffs') families.push('assistants','diagnostics');
    if (['list_reporting_assistants','generate_assistant_period_report'].includes(name) && workspace === 'supervisor') families.push('reporting');
    return families;
  }
  const published = Object.entries(commands).filter(([name,cmd])=>workspaceTool(workspace,name,authz.oauthScopes) &&
    (!(authz.oauthScopes && cmd.family === 'diagnostics') || (authz.oauthScopes.has('cc.config.read') && authz.oauthScopes.has('cc.diagnostics.read'))) &&
    (name==='get_operation'||!control||sourceFamilies(name,cmd).every(f=>allowsTool(control.rules,f,mutation(name)))));
  const serverInfo = { name: 'contact-center-admin', title: 'Telnyx Contact Center', version: '1' };
  if (publicOrigin) {
    serverInfo.icons = [{
      src: new URL('/telnyx-mark.png', publicOrigin).href,
      mimeType: 'image/png',
      sizes: ['256x256'],
    }];
  }
  const offered = new Set(published.map(([name]) => name));
  const instructions = [
    offered.has('render_call_app_flow') && 'For a diagram of a saved Contact Center flow, resolve its name using list_call_app_flows and call render_call_app_flow with its ID.',
    offered.has('export_report_chart') && 'For a chart of Contact Center statistics, generate a report for the requested window and call export_report_chart with the returned runId to receive a PNG.',
    offered.has('export_report_document') && 'Use export_report_document with the report runId to return a PowerPoint or Word file.',
    offered.has('generate_image') && 'For a standalone illustration use generate_image, which uses this installation’s configured image generator.',
  ].filter(Boolean).join(' ');
  const server = new Server(serverInfo, { capabilities: { tools: {} }, instructions });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: published.map(([name, cmd]) => ({
      name,
      description: cmd.description,
      inputSchema: z.toJSONSchema(cmd.schema,{io:"input"}),
      annotations:{readOnlyHint:!mutation(name) && !['generate_queue_report','generate_supervisor_report','generate_image'].includes(name),destructiveHint:false,openWorldHint:name==='generate_image' || ['sms','email','voice','assistants','web'].includes(cmd.family||toolFamily(name))},
      _meta:{'contact-center/version':1,'contact-center/family':cmd.family||toolFamily(name)},
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const cmd = published.find(([name])=>name===params.name)?.[1];
    if (!cmd) return {isError:true,content:[{type:'text',text:'Permission denied or tool unavailable in this workspace.'}]};
    try {
      if (verifyPrincipal) await verifyPrincipal();
      if (control && params.name!=='get_operation') {
        for (const family of sourceFamilies(params.name,cmd)) await checkControl(control.db,control.surface,family,mutation(params.name));
      }
      const input = cmd.schema.parse(params.arguments || {});
      let result;
      if (isConversationReport(params.name)) {
        const progressToken = params._meta?.progressToken;
        result = await cmd.run(input, {
          signal: signal ? AbortSignal.any([signal, extra.signal]) : extra.signal,
          onProgress: control?.surface === 'internal' && progressToken != null
            ? progress => extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress } })
            : undefined,
        });
        if (verifyPrincipal) await verifyPrincipal();
        if (control) for (const family of sourceFamilies(params.name,cmd)) await checkControl(control.db,control.surface,family);
      } else result = await cmd.run(input);
      if (cmd.artifact) {
        if (verifyPrincipal) await verifyPrincipal();
        if (control) for (const family of sourceFamilies(params.name,cmd)) await checkControl(control.db,control.surface,family);
        return artifactContent(result);
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      const message = error instanceof ReportParameterError || (cmd.family==='reporting' && [400,422].includes(error.status)) ? error.message
        : error.status===403 || /permission|access expired|revoked/i.test(error.message) ? 'Permission denied for this operation.'
        : error.status===404 ? 'Resource unavailable. Check the identifier, permitted scope and managed resource settings.'
        : error.status===429 ? 'The provider rate limit was reached. Please retry shortly.'
        : error.name==='TimeoutError' || error.status===504 ? 'The evidence source timed out. Please retry.'
        : error.status>=500 ? 'The provider could not complete this request.'
        : error.status===409 ? 'The configuration conflicts with this change. Check the current version, existing references and protected records before requesting a new preview.'
        : error.status===422 || error.name==='ZodError' ? 'The supplied settings did not pass validation.'
        : 'Administration tool failed';
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  });
  return server;
}

export async function connectAdminTools({ request, authz, searchQuery, signal, reportContext }) {
  const authorize = (permission) => requirePermission(permission, { request, webSessionOnly:true });
  const db = getPostgresPool();
  const control = {surface:'internal',rules:await controlRules(db,'internal'),db};
  async function verifyPrincipal() {
    const workspace=authz.workspace||'admin';
    const current=await authorize(workspaces[workspace][1]);
    if(JSON.stringify(current.access?.definitions)!==JSON.stringify(authz.access?.definitions) || String(current.user.id)!==String(authz.user.id)||!canOpenCopilot(current.can,workspace)||(workspace==='admin'&&!current.can('ai_models:read')))throw Error('Chat access expired');
  }
  const server = createAdminMcpServer({ authz, authorize, searchQuery, signal, reportContext, control, verifyPrincipal });
  const client = new Client({ name: 'admin-chat', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const close = () => Promise.allSettled([client.close(), server.close()]);
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const list = await client.listTools();
    const tools = Object.fromEntries(
      list.tools.map(({ name, description, inputSchema }) => [
        name,
        tool({
          description,
          inputSchema: jsonSchema(inputSchema),
          execute: async (args) => {
            const options = isConversationReport(name)
              ? { signal, onprogress: () => {}, resetTimeoutOnProgress: true, timeout: 180000 }
              : { signal };
            const result = await client.callTool({ name, arguments: args }, undefined, options);
            if (result.isError) throw new Error(result.content[0]?.text || 'Administration tool failed');
            return JSON.parse(result.content[0].text);
          },
        }),
      ]),
    );
    if(list.tools.length>96){
      const groups=new Map();
      for(const entry of list.tools){
        const group=entry._meta?.['contact-center/family']||'operations';
        if(!groups.has(group))groups.set(group,[]);
        groups.get(group).push(entry.name);
      }
      tools.select_copilot_tool_group=tool({
        description:'Show and activate tools from one authorized group for your next step. Use when an action is missing. Available groups: '+[...groups.keys()].sort().join(', '),
        inputSchema:z.object({group:z.enum([...groups.keys()])}),
        execute:async({group})=>({group,names:groups.get(group)||[]}),
      });
    }
    return { tools, close };
  } catch (error) {
    await close();
    throw error;
  }
}
