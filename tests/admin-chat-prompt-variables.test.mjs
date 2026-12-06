import test from 'node:test';
import assert from 'node:assert/strict';
import {
  editDraft,
  emptyDraft,
  promptVariables,
  selectPromptObject,
} from '../lib/admin-chat/prompt-variables.mjs';

test('object markers use the template domain and leave free-form parameters editable', () => {
  assert.deepEqual(
    promptVariables('<NAME> <TEAM_B> <DESCRIPTION>', 'teams').map((v) => v.kind),
    ['team', 'team'],
  );
  assert.deepEqual(
    promptVariables('<APPLICATION_NAME> <APPLICATION> <NUMBER>', 'voice').map((v) => v.kind),
    ['texml', 'application', 'number'],
  );
  assert.deepEqual(
    promptVariables('<NAME> <SECONDS> <Q_NAME> <QUEUE_ID>').map((v) => [v.kind, v.useId]),
    [
      ['queue', false],
      ['queue', true],
    ],
  );
});

test('two objects with identical names retain distinct IDs across edits and repeated placeholders', () => {
  let draft = { ...emptyDraft, text: '<QUEUE> or <QUEUE>' };
  const select = (id) => {
    draft = selectPromptObject(draft, promptVariables(draft.text)[0], { id, name: 'Desk' });
  };
  select('first');
  select('second');
  assert.equal(draft.text, 'Desk or Desk');
  assert.deepEqual(
    draft.references.map((r) => [r.id, r.start]),
    [
      ['first', 0],
      ['second', 8],
    ],
  );
  const shifted = editDraft(draft, 'Compare Desk or Desk', 8);
  assert.deepEqual(
    shifted.references.map((r) => r.start),
    [8, 16],
  );
  const edited = editDraft(shifted, 'Compare Support or Desk', 15);
  assert.deepEqual(
    edited.references.map((r) => [r.id, r.start]),
    [['second', 19]],
  );
  const deleted = editDraft(draft, 'Desk', 0);
  assert.deepEqual(
    deleted.references.map((r) => r.id),
    ['second'],
  );
  assert.deepEqual(
    editDraft(draft, 'Desk or Desk2', 13).references.map((r) => r.id),
    ['first'],
  );
});

test('ID markers insert IDs and stale offsets cannot overwrite an unrelated draft', () => {
  const draft = { ...emptyDraft, text: 'Read <QUEUE_ID>.' };
  const marker = promptVariables(draft.text)[0];
  const item = { id: 'id-2', name: 'Sales' };
  assert.equal(selectPromptObject(draft, marker, item).text, 'Read id-2.');
  const changed = editDraft(draft, 'Read it.');
  assert.equal(selectPromptObject(changed, marker, item), changed);
});

test('object pickers only expose granted read tools, with scoped pagination and a minimal response', async () => {
  const { loadRoute } = await import('./helpers/route-harness.mjs');
  const grants = new Set(['screen:admin.administration-chat','administration_chat:use', 'ai_models:read']);
  const offsets = [];
  let closes = 0;
  const { GET } = await loadRoute('app/api/admin/administration-chat/objects/route.js', {
    '@/lib/admin-chat/workspaces.mjs': await import('../lib/admin-chat/workspaces.mjs'),
    '@/lib/authz/guard': {
      withPermission: (key, handler, options) => {
        assert.deepEqual(key, ['screen:admin.administration-chat','screen:supervisor.ai-copilot','screen:agent.ai-copilot']);
        assert.equal(options.webSessionOnly, true);
        return (request) => handler(request, {}, { can: (permission) => grants.has(permission) });
      },
    },
    '@/lib/admin-chat/mcp': {
      connectAdminTools: async () => ({
        tools: {
          list_queues: {
            execute: async ({ offset }) => {
              offsets.push(offset);
              return {
                queues: [{ id: 'q-1', display_name: 'Desk', description: 'other data' }],
                nextOffset: 50,
              };
            },
          },
        },
        close: () => {
          closes++;
        },
      }),
    },
    '@/lib/admin-chat/provider-directories.mjs': {
      listProviderDirectory: () => assert.fail('Unexpected provider read'),
    },
  });
  const read = (query) =>
    GET(new Request('https://example.test/api/admin/administration-chat/objects?' + query));
  const ok = await read('kind=queue&page=2');
  assert.deepEqual(await ok.json(), { items: [{ id: 'q-1', name: 'Desk' }], next: 3 });
  assert.deepEqual(offsets, [25]);
  assert.match(ok.headers.get('cache-control'), /no-store/);
  assert.equal((await read('kind=team')).status, 403);
  assert.equal((await read('kind=number')).status, 403);
  assert.equal((await read('kind=propose_queue_description')).status, 400);
  assert.equal((await read('kind=queue&page=-1')).status, 400);
  grants.delete('administration_chat:use');
  assert.equal((await read('kind=queue')).status, 403);
  assert.equal(closes, 2);
});

test('queue reports keep selected IDs distinct when labels match, keep hand edits, and validate inclusive local dates', async () => {
  const { queueReportTemplates, reportPeriod } = await import('../lib/admin-chat/report-templates.mjs');
  const { parseSpec } = await import('../lib/ai-reporting/spec.mjs');
  const { visualizationReason } = await import('../lib/ai-reporting/visualizations.mjs');
  assert.ok(new Set(queueReportTemplates.map(t => t.prompt)).size >= 10);
  for (const template of queueReportTemplates) {
    const variables = promptVariables(template.prompt,'reporting');
    assert.deepEqual(variables.map(v=>v.kind),['reportQueue','period','chart']);
    const draft = { ...emptyDraft,text:template.prompt,group:'reporting' };
    const filled = selectPromptObject(draft,variables[0],[{id:'one',name:'Desk'},{id:'two',name:'Desk'}]);
    assert.deepEqual(filled.references.map(r=>[r.id,filled.text.slice(r.start,r.start+r.label.length)]),[['one','Desk'],['two','Desk']]);
    const manual = editDraft(filled,filled.text.replace('Desk, Desk','Other, Desk'),variables[0].start+5);
    assert.deepEqual(manual.references.map(r=>r.id),['two']);
    const {dataset,groupBy,metrics,title} = template;
    assert.doesNotThrow(()=>parseSpec({dataset,groupBy,metrics,title,timezone:'Europe/Warsaw',schemaVersion:2,queueIds:['one','two'],charts:['table'],...reportPeriod('2026-03-29/2026-03-29')}));
    assert.equal(!visualizationReason(template,'calendar'), groupBy === 'day');
  }
  assert.deepEqual(reportPeriod('2026-03-29/2026-03-29'),{period:'custom',fromDate:'2026-03-29',toDateExclusive:'2026-03-30'});
  for(const period of ['2026-02-31/2026-03-04','2025-01-01/2026-12-01','tomorrow','2026-03-30/2026-03-29']) assert.equal(reportPeriod(period),null);
});
