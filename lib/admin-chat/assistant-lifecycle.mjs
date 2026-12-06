import { z } from 'zod';
import { digest } from '../ai-reporting/hash.mjs';
import { workflowAssistantApiKey } from '../ai/workflow-assistant-account.mjs';
import { assistantWriteDifferences } from '../ai/assistant-verification.mjs';
import { readManagedAssistant } from './assistant-changes.mjs';
import { configurationView } from './configuration-reads.mjs';
import { accessible, visibleIds } from './tool-scope.mjs';
import { voiceRequest } from './voice-changes.mjs';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const base = z.strictObject({ assistantId: id });
const name = z.string().trim().min(1).max(200);
const path = (a) => '/ai/assistants/' + a.assistantId;
const data = (result) => result.data ?? result;
const conflict = () => Object.assign(Error('Assistant configuration changed'), { status: 409 });
const unavailable = () => Object.assign(Error('Assistant unavailable'), { status: 404 });
const observed = async (request, url) => {
  try {
    return data(await request(url));
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
};
const managed = {
  family: 'assistants',
  provider: true,
  usesRawScope: true,
  target: (a) => 'assistant/' + a.assistantId,
  authorize(_db, a, scopes, { keys }) {
    for (const [i, key] of keys.entries()) {
      if (
        key === 'ai_insights:create' ||
        key === 'ai_assistants:create' ||
        (key === 'ai_assistants:read' && !a.assistantId)
      ) {
        if (visibleIds(scopes[i]) !== null)
          throw Object.assign(Error('Account inventory permission required'), { status: 403 });
      } else accessible(scopes[i], a.assistantId);
    }
  },
};
function identity(record, expected) {
  if (!id.safeParse(record?.id).success || (expected && record.id !== expected)) throw unavailable();
  return record.id;
}
function createChange(clone) {
  return {
    ...managed,
    creates: true,
    requiresReceipt: true,
    permissions: ['ai_assistants:read', clone ? 'ai_assistants:clone' : 'ai_assistants:create'],
    description: clone
      ? 'Preview cloning an assistant on this account. Verify the new assistant by its returned ID.'
      : 'Preview creation of a Telnyx assistant. Configure additional settings with the reviewed assistant settings tool.',
    schema: clone
      ? base
      : z.strictObject({
          name,
          model: name,
          instructions: z.string().min(1).max(32000),
          greeting: z.string().max(4000).optional(),
        }),
    target: (a) => (clone ? 'assistant/' + a.assistantId : 'new-assistant/' + a.name),
    async snapshot(db, a, { voice = voiceRequest } = {}, row) {
      let source;
      if (clone) source = await readManagedAssistant(voice, a);
      const after = clone
        ? {
            name: 'Assigned by Telnyx on clone',
            sourceAssistantId: a.assistantId,
            sourceVersion: source.version_id,
          }
        : a;
      const impact = { operation: clone ? 'clone' : 'create', account: 'Contact Center' };
      const newId = row?.receipt?.assistantId;
      let matches = false;
      if (newId) {
        const created = await readManagedAssistant(voice, { assistantId: newId });
        const expected = clone
          ? { model: source.model, instructions: source.instructions, greeting: source.greeting }
          : a;
        matches =
          identity(created, newId) !== a.assistantId &&
          assistantWriteDifferences(expected, created).length === 0 &&
          Boolean(created.name);
      }
      return { before: null, after, impact, revision: source?.version_id ?? null, matches };
    },
    async dispatch(db, a, s, { voice = voiceRequest } = {}) {
      const result = data(
        await voice(clone ? path(a) + '/clone' : '/ai/assistants', { method: 'POST', body: clone ? {} : a }),
      );
      const newId = identity(result);
      if (newId === a.assistantId) throw conflict();
      return { assistantId: newId };
    },
  };
}

export async function assistantDistribution(request, a) {
  const item = data(await request(path(a)));
  identity(item, a.assistantId);
  const result = await observed(request, path(a) + '/canary-deploys');
  if (result && !Array.isArray(result.versions)) throw conflict();
  return {
    mainVersion: item.version_id,
    versions: sortVersions(result?.versions || []),
    exists: result !== null,
  };
}
function sortVersions(list) {
  return list
    .map(({ version_id, percentage }) => ({ version_id, percentage: Number(percentage) }))
    .sort((a, b) => a.version_id.localeCompare(b.version_id));
}
export async function assistantTags(request, a) {
  const assistant = data(await request(path(a)));
  identity(assistant, a.assistantId);
  const reply = await observed(request, path(a) + '/tags');
  const list = reply?.tags ?? reply ?? assistant.tags ?? [];
  if (!Array.isArray(list)) throw conflict();
  const tags = list.map((v) => (typeof v === 'string' ? v : v.tag));
  if (tags.some((tag) => typeof tag !== 'string')) throw conflict();
  return [...new Set(tags)].sort();
}
export const assistantLifecycle = {
  propose_create_ai_assistant: createChange(false),
  propose_clone_ai_assistant: createChange(true),
  propose_ai_assistant_tag: {
    ...managed,
    permissions: ['ai_assistants:read', 'ai_assistants:update'],
    description: 'Preview adding or removing a tag on a live assistant.',
    schema: base.extend({
      tag: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .refine((v) => !['.', '..'].includes(v)),
      action: z.enum(['add', 'remove']),
    }),
    async snapshot(db, a, { voice = voiceRequest } = {}) {
      const before = await assistantTags(voice, a);
      const after =
        a.action === 'add' ? [...new Set([...before, a.tag])].sort() : before.filter((tag) => tag !== a.tag);
      return {
        before,
        after,
        impact: { assistantId: a.assistantId },
        revision: digest(before),
        matches: digest(before) === digest(after),
      };
    },
    async dispatch(db, a, s, { voice = voiceRequest } = {}) {
      if (a.action === 'add') await voice(path(a) + '/tags', { method: 'POST', body: { tag: a.tag } });
      else await voice(path(a) + '/tags/' + encodeURIComponent(a.tag), { method: 'DELETE' });
    },
  },
  propose_ai_assistant_traffic: {
    ...managed,
    permissions: ['ai_assistants:read', 'ai_assistants:update'],
    description:
      'Preview traffic percentages by assistant version. An empty list returns all traffic to main.',
    schema: base.extend({
      versions: z
        .array(z.strictObject({ version_id: id, percentage: z.number().int().min(1).max(100) }))
        .max(100)
        .refine(
          (rows) =>
            new Set(rows.map((r) => r.version_id)).size === rows.length &&
            rows.reduce((sum, r) => sum + r.percentage, 0) <= 100,
        ),
    }),
    async snapshot(db, a, { voice = voiceRequest } = {}) {
      const current = await assistantDistribution(voice, a);
      for (const { version_id } of a.versions) {
        if (version_id === current.mainVersion) throw conflict();
        const version = data(await voice(path(a) + '/versions/' + version_id));
        if (version.id !== a.assistantId || version.version_id !== version_id) throw unavailable();
      }
      const after = sortVersions(a.versions);
      return {
        before: current.versions,
        after,
        impact: {
          assistantId: a.assistantId,
          mainVersion: current.mainVersion,
          mainPercentage: 100 - after.reduce((sum, r) => sum + r.percentage, 0),
        },
        revision: digest(current),
        matches: digest(current.versions) === digest(after) && current.exists === Boolean(after.length),
        exists: current.exists,
      };
    },
    async dispatch(db, a, s, { voice = voiceRequest } = {}) {
      await voice(
        path(a) + '/canary-deploys',
        a.versions.length
          ? { method: s.exists ? 'PUT' : 'POST', body: { versions: s.after } }
          : { method: 'DELETE' },
      );
    },
  },
  propose_test_ai_assistant_chat: {
    ...managed,
    requiresReceipt: true,
    permissions: ['ai_assistants:read', 'ai_assistants:chat', 'ai_insights:create'],
    description:
      'Preview sending one test message to the selected assistant in a new web chat. The running assistant can invoke its configured tools. Read the verified reply in the operation receipt.',
    schema: base.extend({ message: z.string().trim().min(1).max(4000) }),
    async snapshot(db, a, { voice = voiceRequest } = {}, row) {
      const assistant = data(await voice(path(a)));
      identity(assistant, a.assistantId);
      const after = { assistantId: a.assistantId, message: a.message };
      const impact = {
        version: assistant.version_id,
        model: assistant.model,
        toolTypes: (assistant.tools || []).map((t) => t.type),
        toolIds: assistant.tool_ids || [],
        action: 'Start a test conversation. The assistant may invoke its configured tools.',
      };
      let matches = false;
      if (row?.receipt) {
        const conversation = data(await voice('/ai/conversations/' + row.receipt.conversationId));
        matches =
          conversation.id === row.receipt.conversationId &&
          conversation.metadata?.assistant_id === a.assistantId &&
          Boolean(row.receipt.reply);
      }
      return {
        before: null,
        after,
        impact,
        revision: digest([assistant.version_id, assistant.tools]),
        matches,
      };
    },
    async dispatch(db, a, s, { voice = voiceRequest } = {}) {
      const thread = data(
        await voice('/ai/conversations', {
          method: 'POST',
          body: {
            name: 'Contact Center Copilot test',
            metadata: { assistant_id: a.assistantId, channel: 'web_chat' },
          },
        }),
      );
      const conversationId = identity(thread);
      const result = data(
        await voice(path(a) + '/chat', {
          method: 'POST',
          body: { conversation_id: conversationId, content: a.message },
        }),
      );
      const reply = result.content || result.response;
      if (typeof reply !== 'string' || !reply.trim()) throw conflict();
      return { conversationId, reply: configurationView(reply.slice(0, 8000)) };
    },
  },
  propose_delete_ai_assistant: {
    ...managed,
    requiresReceipt: true,
    permissions: ['ai_assistants:read', 'ai_assistants:delete'],
    description:
      'Preview deletion of an assistant. Check its active configuration and version before confirming.',
    schema: base,
    async snapshot(db, a, { voice } = {}, row) {
      const apiKey = voice ? null : await workflowAssistantApiKey(a.assistantId, { db });
      // After deletion an account lookup may no longer find the workflow assistant.
      // Verify disappearance with the same credential that identified it before approval.
      const credential = row?.receipt
        ? [process.env.TELNYX_API_KEY, process.env.TELNYX_DEMO_PORTAL_API_KEY].find(
            (key) => key && digest(key) === row.preview.localVersion,
          )
        : apiKey;
      if (!voice && !credential) throw unavailable();
      const request = voice || ((url, opts) => voiceRequest(url, { ...opts, apiKey: credential }));
      const item = await observed(request, path(a));
      if (!item && !row?.receipt) throw unavailable();
      if (item) identity(item, a.assistantId);
      return {
        before: item
          ? configurationView({
              id: item.id,
              name: item.name,
              model: item.model,
              version: item.version_id,
              telephony: item.telephony_settings,
              messaging: item.messaging_settings,
            })
          : null,
        after: null,
        impact: { assistantId: a.assistantId, action: 'Delete assistant' },
        revision: item ? digest(item) : null,
        localVersion: voice ? null : digest(credential),
        matches: !item,
        request,
      };
    },
    async dispatch(db, a, s) {
      await s.request(path(a), { method: 'DELETE' });
      return { assistantId: a.assistantId };
    },
  },
};
