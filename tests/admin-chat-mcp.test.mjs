import * as supervisorReports from '../lib/admin-chat/supervisor-reports.mjs';
import * as supervisorExceptions from '../lib/admin-chat/supervisor-exceptions.mjs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import sharp from 'sharp';
import * as workspaceTools from '../lib/admin-chat/workspace-tools.mjs';
import * as workspaces from '../lib/admin-chat/workspaces.mjs';
import * as toolScopes from '../lib/admin-chat/tool-scope.mjs';
import * as incidentTools from '../lib/admin-chat/incident-reports.mjs';
import {readCommands} from '../lib/admin-chat/read-commands.mjs';
import {changes} from '../lib/admin-chat/change-adapters.mjs';
import * as controls from '../lib/admin-chat/control-store.mjs';
import * as artifacts from '../lib/admin-chat/artifacts.mjs';
import * as images from '../lib/admin-chat/images.mjs';
import * as reports from '../lib/admin-chat/queue-reports.mjs';
import * as ai from 'ai';
import * as zod from 'zod';
import * as client from '@modelcontextprotocol/sdk/client/index.js';
import * as server from '@modelcontextprotocol/sdk/server/index.js';
import * as transport from '@modelcontextprotocol/sdk/inMemory.js';
import * as types from '@modelcontextprotocol/sdk/types.js';
import { loadRoute } from './helpers/route-harness.mjs';

async function loadMcp({ authorize, query, fetch, providers, proposal } = {}) {
  return loadRoute('lib/admin-chat/mcp.js', {
    ai,
    './supervisor-reports.mjs':supervisorReports, './supervisor-exceptions.mjs':supervisorExceptions,
    './incident-reports.mjs':incidentTools,
    './workspace-tools.mjs':workspaceTools,
    './workspaces.mjs':workspaces,
    './queue-reports.mjs':reports, './artifacts.mjs':artifacts, './images.mjs':images,
    './read-commands.mjs':{readCommands}, './tool-scope.mjs':toolScopes, './operations.mjs':{}, './change-adapters.mjs':{changes},
    './control-store.mjs':{...controls,controlRules:async()=>[],checkControl:async()=>{}},
    zod,
    fetch,
    '@modelcontextprotocol/sdk/client/index.js': client,
    '@modelcontextprotocol/sdk/server/index.js': server,
    '@modelcontextprotocol/sdk/inMemory.js': transport,
    '@modelcontextprotocol/sdk/types.js': types,
    '@/lib/authz/guard': { requirePermission: key=>key==='administration_chat:use'?{user:{id:'alice'},can:()=>true}:authorize(key) },
    '@/lib/admin-chat/provider-directories.mjs': { listProviderDirectory: providers },
    '@/lib/admin-chat/queue-proposal.mjs': { proposeQueueDescription: proposal },
    '@/lib/postgres.mjs': { getPostgresPool: () => ({ query }) },
    '@/lib/telnyx': { buildTelnyxV2Url: (path) => 'https://example.invalid' + path },
    '@/lib/help/help-registry': {
      HELP_TOPICS: { 'admin.teams.screen': { title: 'Teams', articleHref: '/help/administration/teams' } },
    },
  });
}

async function openTools({ canRead, authorize, query, searchQuery, fetch, grants, providers, proposal }) {
  const { connectAdminTools } = await loadMcp({ authorize, query, fetch, providers, proposal });
  return connectAdminTools({
    authz: { user: { id: 'alice' }, can: (key) => (grants ? grants.includes(key) : canRead) },
    searchQuery,
    signal: new AbortController().signal,
  });
}

test('MCP initialization advertises the Telnyx PNG at the installation origin', async (t) => {
  const {createAdminMcpServer} = await loadMcp();
  const publicOrigin = 'https://cc.customer.example:8443';
  const service = createAdminMcpServer({publicOrigin, authz: {user: {id:'alice'}, can: () => false}});
  const connector = new client.Client({name:'branding-test', version:'1'});
  const [left, right] = transport.InMemoryTransport.createLinkedPair();
  t.after(() => Promise.all([connector.close(), service.close()]));
  await service.connect(right);
  await connector.connect(left);

  const info = connector.getServerVersion();
  assert.equal(info.name, 'contact-center-admin');
  assert.equal(info.title, 'Telnyx Contact Center');
  const icon = info.icons[0];
  assert.equal(icon.src, publicOrigin + '/telnyx-mark.png');
  const asset = new URL('../public' + new URL(icon.src).pathname, import.meta.url);
  const {format, width, height} = await sharp(fileURLToPath(asset)).metadata();
  assert.equal(format, 'png');
  assert.equal(icon.mimeType, 'image/png');
  assert.deepEqual(icon.sizes, [width + 'x' + height]);
});

test('discovery and guide execution work without a queue or web-search grant', async (t) => {
  const { tools, close } = await openTools({ canRead: false });
  t.after(close);
  assert.deepEqual(Object.keys(tools), ['configuration_guide','contact_center_help','my_copilot_access']);
  const guide = await tools.configuration_guide.execute({ topic: 'teams' });
  assert.equal(guide.articleHref, '/help/administration/teams');
  await assert.rejects(tools.configuration_guide.execute({ topic: 'unknown' }));
});

test('queue execution resolves current scope and refuses a revoked or changed principal', async (t) => {
  let actor = 'alice';
  let reads = 0;
  const { tools, close } = await openTools({
    canRead: true,
    authorize: async (permission) => {
      assert.equal(permission, 'queues:read');
      if (!actor) throw Error('revoked');
      return { user: { id: actor }, scope: { restricted: true, queueIds: ['sales'] } };
    },
    query: async (sql, params) => {
      reads++;
      assert.match(sql, /WHERE.*ANY/i);
      assert.deepEqual(params, [['sales'], 'Support', 0]);
      return { rows: [{ name: 'Support' }] };
    },
  });
  t.after(close);
  assert.deepEqual((await tools.list_queues.execute({ name: 'Support' })).queues, [{ name: 'Support' }]);
  for (const id of ['other', null]) {
    actor = id;
    await assert.rejects(tools.list_queues.execute({}), /Permission denied/);
  }
  assert.equal(reads, 1);
});

test('search uses the opted-in question and rejects model-supplied query text', async (t) => {
  let requests = 0;
  const { tools, close } = await openTools({
    canRead: false,
    searchQuery: 'public question',
    fetch: async (_url, init) => {
      requests++;
      assert.deepEqual(JSON.parse(init.body), { query: 'public question', count: 4 });
      return Response.json({ data: { results: { web: [{ title: 'Guide', url: 'https://example.invalid/guide' }] } } });
    },
  });
  t.after(close);
  await assert.rejects(tools.web_search.execute({ query: 'attachment contents' }));
  const { sources } = await tools.web_search.execute({});
  assert.equal(sources[0].title, 'Guide');
  assert.equal(requests, 1);
});

test('queue proposals require read and update scopes for the same queue', async (t) => {
  const grants = ['queues:read', 'queues:update'];
  let target;
  const { tools, close } = await openTools({
    grants,
    authorize: async (key) => ({
      user: { id: 'alice' },
      scope: { restricted: true, queueIds: key === 'queues:read' ? ['sales', 'support'] : ['sales'] },
    }),
    proposal: async (_db, user, id, description) => {
      target = { user, id, description };
      return { id: 'review-id' };
    },
  });
  t.after(close);
  await assert.rejects(tools.propose_queue_description.execute({ queueId: 'support', description: 'new' }));
  assert.equal(target, undefined);
  assert.deepEqual(await tools.propose_queue_description.execute({ queueId: 'sales', description: 'new' }), {
    id: 'review-id',
  });
  assert.deepEqual(target, { user: 'alice', id: 'sales', description: 'new' });
});

test('provider directory permissions are separate and checked again at execution', async (t) => {
  const checks = [];
  const { tools, close } = await openTools({
    grants: ['messaging_admin:read'],
    authorize: async (permission) => {
      checks.push(permission);
      return { user: { id: 'alice' }, scope: {} };
    },
    providers: async (kind, page, size) => ({ kind, page, size }),
  });
  t.after(close);
  assert.equal(tools.list_voice_applications, undefined);
  assert.equal(tools.list_ai_assistants, undefined);
  assert.equal(tools.propose_queue_description, undefined);
  assert.deepEqual(await tools.list_messaging_profiles.execute({ page: 2 }), { kind: 'sms', page: 2, size: 25 });
  assert.deepEqual(checks, ['messaging_admin:read']);
});

test('report tools require all reporting grants and recheck current authorization before reading data', async t => {
  const permissions = ['reports:read','reports:ai','screen:supervisor.ai-reporting'];
  for (const omitted of permissions) {
    const {tools,close} = await openTools({grants: permissions.filter(key=>key!==omitted)});
    t.after(close);
    assert.equal(tools.list_reporting_queues,undefined);
    assert.equal(tools.generate_queue_report,undefined);
  }
  let checks = 0;
  const {tools,close} = await openTools({grants:permissions,authorize:async key=>{
    assert.equal(key,'reports:ai');
    checks++;
    throw Error('revoked');
  },query:()=>assert.fail('Unauthorized report query')});
  t.after(close);
  await assert.rejects(tools.list_reporting_queues.execute({}));
  await assert.rejects(tools.generate_queue_report.execute({template:'visit-outcomes',queues:['Desk'],period:'today',chart:'pie'}));
  assert.equal(checks,2);
});

test('model discovery includes external chat and multimodal models while excluding audio, images-only and embeddings', async () => {
  const { isConversationModel } = await import('../lib/admin-chat/model-directory.mjs');
  for(const [owner,id,task] of [['openai','openai/gpt-5.6-sol','text generation'],['google','google/gemini','text-generation'],['telnyx','x/vision','image-text-to-text'],['new-provider','x/m','visual-question-answering']]) {
    assert.equal(isConversationModel({owned_by:owner,id,task}),true);
  }
  for(const task of ['speech-to-speech','text-to-image','text-to-speech','embedding','rerank']) assert.equal(isConversationModel({id:'models/x',task,is_vision_supported:true}),false);
  assert.equal(isConversationModel({id:'v',architecture:{output_modalities:['text','image']}}),true);
  assert.equal(isConversationModel({id:'v',architecture:{output_modalities:['image']}}),false);
});

test('Telnyx streaming adapter preserves SSE framing and supplies stable per-call indices across byte boundaries', async () => {
  const { inferenceFetch } = await import('../lib/admin-chat/inference-stream.mjs');
  const chunks = [[{id:'one',index:null},{id:'two',index:null}],[{id:'two',index:null}],[{id:'one',index:0}]];
  const wire=chunks.map(c=>'data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:c}}]})+'\r\n\r\n').join('')+'data: [DONE]\n\n';
  const fetcher=inferenceFetch('authorized-ref',async(_url,init)=>{
    assert.equal(JSON.parse(init.body).api_key_ref,'authorized-ref');
    const stream=new ReadableStream({start(c){for(const char of wire)c.enqueue(new TextEncoder().encode(char));c.close();}});
    return new Response(stream,{headers:{'content-type':'text/event-stream'}});
  });
  const result=await (await fetcher('https://example.invalid',{body:'{}'})).text();
  const data=result.split(/\r?\n/).filter(s=>s.startsWith('data: {')).map(s=>JSON.parse(s.slice(5)).choices[0].delta.tool_calls.map(c=>c.index));
  assert.deepEqual(data,[[0,1],[1],[0]]);assert.ok(result.endsWith('data: [DONE]\n\n'));
});

test('assistant directory filters account rows before returning pages or totals', async (t) => {
  const { listProviderDirectory } = await import('../lib/admin-chat/provider-directories.mjs');
  const pages = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const page = Number(new URL(url).searchParams.get('page[number]'));
    pages.push(page);
    const ids = page === 1 ? ['other', 'visible-a'] : ['visible-b', 'another'];
    return Response.json({data:ids.map(id=>({id,name:id,model:'text'})),meta:{total_pages:2,total_results:4}});
  });
  const result = await listProviderDirectory('assistants', 2, 1, undefined, ['visible-a','visible-b','stale']);
  assert.deepEqual(result, {items:[{id:'visible-b',name:'visible-b',model:'text'}],total:2});
  assert.deepEqual(await listProviderDirectory('assistants',1,25,undefined,[]), {items:[],total:0});
  assert.deepEqual(pages,[1,2]);
});
