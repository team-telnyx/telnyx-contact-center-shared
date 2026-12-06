import { z } from 'zod';
import { getSharedToolId } from '../ai/assistant-conversation-workflow.mjs';
import { getTeam } from '../teams/store.mjs';
import { flowKindSql } from '../pgdb-voice-flows.js';
import { readUtilization } from '../acd/utilization.mjs';
import { effectiveSlaPolicy, loadGlobalSla } from '../acd/sla.mjs';
import { createScheduleStore } from '../schedules/store.mjs';
import { testSchedule } from '../schedules/runtime.mjs';
import { accessible, visibleIds, channelObjectConditions, queueConfigConditions } from './tool-scope.mjs';
import { voiceRequest } from './voice-changes.mjs';
import { workflowAssistantApiKey } from '../ai/workflow-assistant-account.mjs';

export const configId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const exact = z.strictObject({ id: configId });
const paging = z.strictObject({
  search: z.string().trim().max(120).default(''),
  offset: z.int().nonnegative().default(0),
});
const unavailable = () => Object.assign(Error('Configuration unavailable'), { status: 404 });

export function configurationView(value) {
  if (Array.isArray(value)) return value.map(configurationView);
  if (typeof value === 'string') {
    if (/^\s*[[{]/.test(value)) {
      try {
        const parsed = JSON.parse(value);
        const clean = configurationView(parsed);
        if (JSON.stringify(parsed) !== JSON.stringify(clean)) return JSON.stringify(clean);
      } catch {
        /* Flow expressions and Markdown snippets can start with a bracket. */
      }
    }
    return value
      .replace(/\b(?:https?|wss?):\/\/[^\s<>"']+/gi, (match) => {
        try {
          const u = new URL(match);
          if (
            u.username ||
            u.password ||
            u.hash ||
            Array.from(u.searchParams.keys()).some((key) =>
              /key|token|secret|pass|sign|auth|code|pin|session|credential/i.test(key),
            )
          )
            return u.origin + u.pathname;
          return match;
        } catch {
          return '[URL]';
        }
      })
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[redacted]')
      .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [redacted]');
  }
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  const secret =
    /password|credential|secret|api.?key|authorization|cookie|headers?|access.?token|refresh.?token|private.?key|client.?state|signed.?url|(?:^|_)pin$|^token$|auth.?token|session.?token/i;
  const namedSecret = secret.test(value.name || '') || secret.test(value.key || '');
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      (secret.test(key) && !/(?:_ref|_identifier)$/.test(key)) ||
      (namedSecret && /^(?:value|default|defaultValue|default_value)$/i.test(key))
        ? '[redacted]'
        : configurationView(item),
    ]),
  );
}

const one = async (db, sql, id) => {
  const row = (await db.query(sql, [id])).rows[0];
  if (!row) throw unavailable();
  return row;
};
const kindCondition = flowKindSql + " IN ('call','app')";
function graph(row) {
  const nodes = row.nodes.map(({ id, data, type }) => ({
    id,
    type: data?.nodeType || type,
    label: data?.label,
    description: data?.description,
    configuration: data?.config || {},
  }));
  const edges = row.edges.map(({ source, target, sourceHandle, targetHandle, label }) => ({
    source,
    target,
    sourceHandle,
    targetHandle,
    label,
  }));
  const countByType = Object.create(null);
  for (const node of nodes) countByType[node.type] = (countByType[node.type] || 0) + 1;
  const sources = new Set(edges.map((edge) => edge.source)),
    targets = new Set(edges.map((edge) => edge.target));
  return configurationView({
    id: row.id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    applicationId: row.telnyx_voice_app_id,
    entryNodeIds: nodes.filter((node) => !targets.has(node.id)).map((node) => node.id),
    terminalNodeIds: nodes.filter((node) => !sources.has(node.id)).map((node) => node.id),
    updatedAt: row.updated_at,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    countByType,
    variableNames: Object.keys(row.variables || {}),
    nodes,
    edges,
  });
}
export function configurationReads(authz, scopeFor, db, services = {}) {
  const tools = {};
  function detail(name, family, permission, description, read, axis, schema = exact) {
    if (!authz.can(permission)) return;
    tools[name] = {
      family,
      description,
      schema,
      async run(args) {
        accessible(await scopeFor(permission), args.id, axis);
        return read(args);
      },
    };
  }
  function directory(name, family, permission, description, query) {
    if (!authz.can(permission)) return;
    tools[name] = {
      family,
      description,
      schema: paging,
      async run({ search = '', offset = 0 }) {
        const ids = visibleIds(await scopeFor(permission));
        const from =
          ' FROM (' +
          query +
          ') directory WHERE ($1::text[] IS NULL OR id::text=ANY($1)) AND strpos(lower(name),lower($2))>0';
        const { rows } = await db.query(
          'SELECT *,count(*) OVER() AS total' + from + ' ORDER BY name,id LIMIT 26 OFFSET $3',
          [ids, search, offset],
        );
        const total = rows.length
          ? Number(rows[0].total)
          : offset === 0
            ? 0
            : Number((await db.query('SELECT count(*) AS total' + from, [ids, search])).rows[0].total);
        return {
          items: rows.slice(0, 25).map(({ total, ...item }) => item),
          total,
          nextOffset: rows.length > 25 ? offset + 25 : null,
        };
      },
    };
  }
  directory(
    'list_call_app_flows',
    'voice',
    'call_flows:read',
    'Find saved Call & App Flows by name with exact total, kind and node count.',
    'SELECT id,name,' +
      flowKindSql +
      ' AS kind,jsonb_array_length(nodes) AS node_count FROM voice_flows WHERE ' +
      kindCondition,
  );
  detail(
    'inspect_call_app_flow',
    'voice',
    'call_flows:read',
    'Explain the saved Call or App Flow. Returns configured nodes, counts by type, branches and linked IDs. Edges show configured paths, not a call execution.',
    async ({ id }) =>
      graph(
        await one(
          db,
          'SELECT id,name,description,telnyx_voice_app_id,variables,nodes,edges,updated_at,' +
            flowKindSql +
            ' AS kind FROM voice_flows WHERE id=$1 AND ' +
            kindCondition,
          id,
        ),
      ),
  );
  directory(
    'list_workflows',
    'workflows',
    'workflows:read',
    'Find all visible Agent Assist workflows including active workflows.',
    'SELECT id,name,is_active,category,ai_assistant_id FROM aa_workflows',
  );
  detail(
    'inspect_workflow',
    'workflows',
    'workflows:read',
    'Explain an Agent Assist workflow, its model settings, linked assistant, ordered stages, items, captured slots and instructions.',
    async ({ id }) => {
      const row = await one(
        db,
        `SELECT w.*, COALESCE((SELECT jsonb_agg(to_jsonb(s) || jsonb_build_object('items',COALESCE(
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.order_index,i.id) FROM aa_workflow_items i WHERE i.stage_id=s.id),'[]'::jsonb)) ORDER BY s.order_index,s.id)
      FROM aa_workflow_stages s WHERE s.workflow_id=w.id),'[]'::jsonb) AS stages FROM aa_workflows w WHERE w.id::text=$1`,
        id,
      );
      return configurationView(row);
    },
  );
  directory(
    'list_statuses',
    'statuses',
    'statuses:read',
    'List agent presence statuses and their routing type and selectability.',
    'SELECT id,name,type,user_selectable,is_active FROM cc_user_statuses',
  );
  for (const [name, family, permission, table] of [
    ['get_skill', 'skills', 'skills:read', 'skills'],
    ['get_status', 'statuses', 'statuses:read', 'cc_user_statuses'],
    ['get_wrapup_code', 'wrapup', 'wrapup_codes:read', 'cc_wrapup_codes'],
  ])
    detail(
      name,
      family,
      permission,
      'Read all configured fields of the selected ' + name.slice(4).replaceAll('_', ' ') + '.',
      ({ id }) => one(db, 'SELECT * FROM ' + table + ' WHERE id=$1', id),
    );
  detail(
    'get_team',
    'teams',
    'teams:read',
    'Read team configuration and its membership.',
    async ({ id }) => (await getTeam(db, id)) || Promise.reject(unavailable()),
    'teamIds',
  );
  detail(
    'get_queue_configuration',
    'queues',
    'queues:read',
    'Read routing, overflow, skills, channel policies, assignments, wrap-up codes and effective service-level targets.',
    async ({ id }) => {
      const queue = await one(
        db,
        'SELECT q.*,(SELECT number FROM cc_extension_assignments WHERE queue_id=q.id) AS extension FROM cc_queues q WHERE q.id=$1',
        id,
      );
      const [assignments, wrapup, utilization] = await Promise.all([
        db.query(
          'SELECT user_id,priority,enabled,activated_at,deactivated_at FROM cc_queue_user_assignments WHERE queue_id=$1 ORDER BY priority DESC,user_id',
          [id],
        ),
        db.query(
          'SELECT wrapup_code_id FROM cc_queue_wrapup_codes WHERE queue_id=$1 ORDER BY wrapup_code_id',
          [id],
        ),
        readUtilization(db, 'queue', id),
      ]);
      const result = {
        ...queue,
        assignments: assignments.rows,
        wrapupCodes: wrapup.rows,
        channels: utilization.policies,
      };
      const slaScope = authz.can('sla:read') ? visibleIds(await scopeFor('sla:read'), 'queueIds') : [];
      if (!slaScope || slaScope.includes(id)) {
        const global = await loadGlobalSla(db);
        result.effectiveSla = Object.fromEntries(
          utilization.policies.map(({ channel }) => [channel, effectiveSlaPolicy(channel, global, queue)]),
        );
      } else for (const key of Object.keys(result)) if (key.startsWith('sla_')) delete result[key];
      return configurationView(result);
    },
    'queueIds',
  );
  detail(
    'get_schedule_configuration',
    'schedules',
    'schedules:read',
    'Read a business-hours schedule or holiday calendar, showing the editable draft and its currently published rules.',
    ({ id }) =>
      one(
        db,
        'SELECT r.id,r.kind,r.draft,r.edit_version,r.published_revision,v.document AS published FROM cc_schedule_resources r LEFT JOIN cc_schedule_revisions v ON v.resource_id=r.id AND v.revision=r.published_revision WHERE r.id=$1 AND r.archived_at IS NULL',
        id,
      ),
  );
  if (authz.can('schedules:test'))
    detail(
      'evaluate_opening_hours',
      'schedules',
      'schedules:read',
      'Check published opening hours for a given instant using the selected holiday calendars in priority order.',
      async ({ id, instant, calendarIds = [] }) => {
        for (const key of ['schedules:read', 'schedules:test']) {
          const scope = await scopeFor(key);
          for (const resource of [id, ...calendarIds]) accessible(scope, resource);
        }
        return testSchedule(
          {
            config: {
              source: 'shared',
              scheduleId: id,
              useExceptions: calendarIds.length > 0,
              calendarIds,
              timeSource: 'node_entry',
              errorBranch: 'false',
            },
            instant,
          },
          createScheduleStore(db),
        );
      },
      undefined,
      exact.extend({
        instant: z.iso.datetime({ offset: true }),
        calendarIds: z.array(configId).max(20).default([]),
      }),
    );
  directory(
    'list_web_widgets',
    'widgets',
    'widgets:read',
    'List web widgets with enabled and publication status.',
    'SELECT id,name,enabled,published_revision_id FROM cc_widgets',
  );
  detail(
    'get_web_widget',
    'widgets',
    'widgets:read',
    'Inspect a web widget including its separate draft and published configuration, channels and routing.',
    async ({ id }) =>
      configurationView(
        await one(
          db,
          `SELECT w.id,w.name,w.enabled,w.public_id,COALESCE((SELECT jsonb_agg(jsonb_build_object('state',state,'version',version,'config',config) ORDER BY version)
    FROM cc_widget_revisions WHERE widget_id=w.id AND (state='draft' OR id=w.published_revision_id)),'[]'::jsonb) AS revisions FROM cc_widgets w WHERE id::text=$1`,
          id,
        ),
      ),
  );
  for (const [name, channel, permission, table, fields] of [
    [
      'get_email_mailbox',
      'email',
      'email_admin:read',
      'cc_email_mailboxes',
      'address,domain_id,provider_inbox_id,sync_enabled,last_synced_at',
    ],
    [
      'get_sms_number',
      'sms',
      'sms_admin:read',
      'cc_sms_numbers',
      'phone_number,provider_number_id,messaging_profile_id,country_code,number_type',
    ],
    [
      'get_whatsapp_number',
      'whatsapp',
      'whatsapp_admin:read',
      'cc_whatsapp_numbers',
      'phone_number,phone_number_id,waba_id,display_name,messaging_profile_id,quality_rating,provider_status',
    ],
  ]) {
    if (!authz.can(permission) || !authz.can('queues:read')) continue;
    tools[name] = {
      family: channel,
      description: 'Inspect ' + channel + ' channel identity, configuration and linked Contact Center queue.',
      schema: exact,
      async run({ id }) {
        const params = [id],
          qs = await scopeFor('queues:read'),
          ps = await scopeFor(permission);
        const conditions = [
          ...queueConfigConditions(qs, 'queue_id', params),
          ...channelObjectConditions(ps, channel, params),
        ];
        const { rows } = await db.query(
          'SELECT id,name,queue_id,(SELECT q.name FROM cc_queues q WHERE q.id=queue_id) AS queue_name,routing_enabled,sending_enabled,version,' +
            fields +
            ' FROM ' +
            table +
            ' WHERE id::text=$1 AND ' +
            conditions.join(' AND '),
          params,
        );
        if (!rows.length) throw unavailable();
        return rows[0];
      },
    };
  }
  const provider = services.voice || voiceRequest;
  if (authz.can('ai_tools:read'))
    detail(
      'get_assistant_shared_tool',
      'assistants',
      'ai_assistants:read',
      'Read the definition of a Tools Library entry attached to the selected assistant, including its type and parameters.',
      async ({ id, toolId, versionId }) => {
        accessible(await scopeFor('ai_tools:read'), toolId);
        const request = services.voice || (await assistantRequester(db, id));
        const result = await request('/ai/assistants/' + id + (versionId ? '/versions/' + versionId : '')),
          assistant = result.data ?? result;
        if (
          assistant.id !== id ||
          (versionId && assistant.version_id !== versionId) ||
          ![...(assistant.tool_ids || []), ...(assistant.tools || []).map(getSharedToolId)].includes(toolId)
        )
          throw unavailable();
        const reply = await request('/ai/tools/' + toolId),
          item = reply.data ?? reply;
        if (item.id !== toolId) throw unavailable();
        return configurationView(item);
      },
      undefined,
      exact.extend({ toolId: configId, versionId: configId.optional() }),
    );
  detail(
    'get_messaging_profile',
    'sms',
    'messaging_admin:read',
    'Read the current Telnyx messaging profile configuration, features and webhook destinations.',
    async ({ id }) => {
      const { data } = await provider('/messaging_profiles/' + id);
      if (data?.id !== id) throw unavailable();
      return configurationView(data);
    },
  );
  const providerPage = z.strictObject({
    page: z.int().min(1).max(10000).default(1),
    country:z.string().regex(/^[A-Z]{2}$/).optional(),
    status:z.string().regex(/^[a-z_-]{1,48}$/i).optional(),
    numberType:z.string().regex(/^[a-z_-]{1,48}$/i).optional(),
    number: z
      .string()
      .regex(/^[+0-9]{1,20}$/)
      .optional(),
  });
  if (authz.can('numbers:read'))
    tools.list_phone_numbers = {
      family: 'voice',
      description: 'Browse Telnyx phone number inventory with application bindings and pagination.',
      schema: providerPage,
      async run({ page = 1, number, country, status, numberType }) {
        const ids = visibleIds(await scopeFor('numbers:read'));
        if (ids) {
          const selected = ids.slice((page - 1) * 25, page * 25);
          const items = await Promise.all(
            selected.map(async (id) => {
              if (!configId.safeParse(id).success) throw unavailable();
              let data;
              try {
                ({ data } = await provider('/phone_numbers/' + id));
              } catch (error) {
                if (error.status === 404) return null;
                throw error;
              }
              if (data?.id !== id) throw unavailable();
              return configurationView(data);
            }),
          );
          return {
            items: items.filter((n) => n && (!number || n.phone_number?.includes(number)) && (!country || n.country_iso_alpha2===country) && (!status || n.status===status) && (!numberType || n.phone_number_type===numberType)),
            nextPage: page * 25 < ids.length ? page + 1 : null,
          };
        }
        const query = new URLSearchParams({ 'page[size]': '25', 'page[number]': String(page) });
        if(country)query.set('filter[country_iso_alpha2]',country);
        if(status)query.set('filter[status]',status);
        if(numberType)query.set('filter[number_type][eq]',numberType);
        if (number) query.set('filter[phone_number]', number);
        const { data, meta } = await provider('/phone_numbers?' + query);
        return {
          items: data.map(configurationView),
          nextPage:
            meta?.total_pages != null
              ? page < meta.total_pages
                ? page + 1
                : null
              : data.length === 25
                ? page + 1
                : null,
        };
      },
    };
  detail(
    'get_phone_number',
    'voice',
    'numbers:read',
    'Read Telnyx settings and assigned connection of a phone number by provider ID.',
    async ({ id }) => {
      const { data } = await provider('/phone_numbers/' + id);
      if (data?.id !== id) throw unavailable();
      const [voice, messaging] = await Promise.all(
        ['voice', 'messaging'].map(async (section) => {
          try {
            const result = await provider('/phone_numbers/' + id + '/' + section);
            if (String(result.data?.id) === id) return configurationView(result.data);
          } catch {
            /* Return availability separately for partial provider responses. */
          }
          return null;
        }),
      );
      return {
        ...configurationView(data),
        voice,
        messaging,
        voiceAvailable: voice !== null,
        messagingAvailable: messaging !== null,
      };
    },
  );
  detail(
    'get_ai_assistant_configuration',
    'assistants',
    'ai_assistants:read',
    'Read current or versioned Telnyx assistant properties: instructions, greeting, model, tools, workflow, voice, transcription, messaging and telephony. Use section for a single top-level property.',
    async ({ id, versionId, section }) => {
      const request = services.voice || (await assistantRequester(db, id));
      const reply = await request('/ai/assistants/' + id + (versionId ? '/versions/' + versionId : ''));
      const record = reply.data ?? reply;
      if (record.id !== id || (versionId && record.version_id !== versionId)) throw unavailable();
      const view = configurationView(record);
      const result = Object.hasOwn(view, section) ? view[section] : null;
      return {
        id,
        versionId: record.version_id,
        properties: Object.keys(record),
        configuration: section ? result : view,
      };
    },
    undefined,
    exact.extend({
      versionId: configId.optional(),
      section: z
        .string()
        .regex(/^[a-z][a-z0-9_]*$/)
        .optional(),
    }),
  );
  if (authz.can('numbers:read'))
    detail(
      'list_assistant_phone_numbers',
      'assistants',
      'ai_assistants:read',
      'Find numbers bound to this assistant through its voice application or messaging profile. Follow nextPage.',
      async ({ id, channel, page = 1 }) => {
        const ids = visibleIds(await scopeFor('numbers:read'));
        const request = services.voice || (await assistantRequester(db, id));
        const reply = await request('/ai/assistants/' + id),
          a = reply.data ?? reply;
        if (a.id !== id) throw unavailable();
        const voice = channel === 'voice',
          binding = voice
            ? a.telephony_settings?.default_texml_app_id
            : a.messaging_settings?.default_messaging_profile_id;
        if (!binding) return { items: [], nextPage: null };
        if (!configId.safeParse(String(binding)).success) throw unavailable();
        const query = new URLSearchParams({ 'page[size]': '25', 'page[number]': String(page) });
        if (voice) query.set('filter[connection_id]', binding);
        const path = voice ? '/phone_numbers' : '/messaging_profiles/' + binding + '/phone_numbers';
        const { data, meta } = await request(path + '?' + query);
        const items = data
          .filter(
            (n) => (!ids || ids.includes(n.id)) && (!voice || String(n.connection_id) === String(binding)),
          )
          .map((n) => ({ id: n.id, number: n.phone_number }));
        return {
          channel,
          binding,
          items,
          nextPage: (meta?.total_pages != null ? page < meta.total_pages : data.length === 25)
            ? page + 1
            : null,
        };
      },
      undefined,
      exact.extend({ channel: z.enum(['voice', 'messaging']), page: z.int().min(1).default(1) }),
    );
  return tools;
}

export async function assistantRequester(db, id) {
  const apiKey = await workflowAssistantApiKey(id, { db });
  if (!apiKey) throw unavailable();
  return (path, options = {}) => voiceRequest(path, { ...options, apiKey });
}
