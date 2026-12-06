import { z } from 'zod';
import { digest } from '../ai-reporting/hash.mjs';
import { getSharedToolId, validateConversationFlow } from '../ai/assistant-conversation-workflow.mjs';
import { assistantRequester, configurationView } from './configuration-reads.mjs';
import { validateAssistantDraftChanges } from '../ai/assistant-contract.mjs';
import { ASSISTANT_WRITABLE_FIELDS } from '../ai/assistant-draft.mjs';
import { normalizeAssistantPayload, assistantUpdateWirePayload } from '../ai/assistant-payload.mjs';
import { assistantWriteDifferences } from '../ai/assistant-verification.mjs';
import { hasVoiceAudioConflict } from '../ai/assistant-audio-ui.mjs';
import { validateAssistantVisionTools } from '../ai/vision-validation.mjs';
import { accessible } from './tool-scope.mjs';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const baseArgs = z.strictObject({ assistantId: id });
const versionArgs = baseArgs.extend({ versionId: id });
const testArgs = versionArgs.extend({ testId: id });
const absent = () => Object.assign(Error('Assistant or test unavailable on this account'), { status: 404 });
const conflict = () => Object.assign(Error('Assistant version or test results changed'), { status: 409 });
const pathFor = (a) => '/ai/assistants/' + a.assistantId;
const testPath = (a) => '/ai/assistants/tests/' + a.testId;
const data = async (request, path, options) => {
  const result = await request(path, options);
  return result.data ?? result;
};

export async function readManagedAssistant(request, args, versionId) {
  const path = pathFor(args) + (versionId ? '/versions/' + versionId : '');
  const item = await data(request, path);
  if (
    item.id !== args.assistantId ||
    !id.safeParse(item.version_id).success ||
    (versionId && item.version_id !== versionId)
  )
    throw absent();
  const flow = item.conversation_flow;
  if (flow?.nodes?.length) {
    const attached = new Set(item.tool_ids || []);
    for (const tool of item.tools || []) {
      const sharedId = getSharedToolId(tool);
      if (!sharedId) throw conflict();
      attached.add(sharedId);
    }
    if (validateConversationFlow(flow, { allowInheritedInstructions: true, sharedToolIds: attached }).length)
      throw conflict();
    if (flow.nodes.some((node) => node.type === 'tool' && !attached.has(node.shared_tool_id)))
      throw conflict();
    for (const toolId of attached) {
      if (!id.safeParse(toolId).success) throw conflict();
      if ((await data(request, '/ai/tools/' + toolId)).id !== toolId) throw conflict();
    }
  }
  return item;
}

async function testDefinition(request, a) {
  const definition = await data(request, testPath(a));
  if (
    definition.test_id !== a.testId ||
    definition.telnyx_conversation_channel !== 'web_chat' ||
    definition.destination !== a.assistantId
  )
    throw absent();
  return digest([
    definition.destination,
    definition.instructions,
    definition.rubric,
    definition.telnyx_conversation_channel,
  ]);
}

const managed = {
  family: 'assistants',
  provider: true,
  target: (a) => 'assistant/' + a.assistantId,
  usesRawScope: true,
  authorize(_db, args, scopes, { keys }) {
    keys.forEach((key, index) => {
      if (key === 'ai_tools:read') {
        for (const toolId of referencedTools(args)) accessible(scopes[index], toolId);
      } else {
        accessible(scopes[index], args.assistantId);
      }
    });
  },
};

function referencedTools({ settings }) {
  const toolIds = settings?.tool_ids;
  const nodes = settings?.conversation_flow?.nodes;
  return [
    ...(Array.isArray(toolIds) ? toolIds : []),
    ...(Array.isArray(nodes) ? nodes.map(node => node?.shared_tool_id).filter(Boolean) : []),
  ];
}

// Only changed roots are sent. Nested patches preserve settings the admin did not edit.
function mergeSetting(original, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  return Object.fromEntries([
    ...Object.entries(original && typeof original === 'object' && !Array.isArray(original) ? original : {}),
    ...Object.entries(patch).map(([key, value]) => [key, mergeSetting(original?.[key], value)]),
  ]);
}
function allowedPatch(value) {
  if (typeof value === 'string') return configurationView(value) === value;
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(
    ([key, v]) =>
      !['__proto__', 'constructor', 'prototype'].includes(key) &&
      (!/password|authorization|cookie|secret|api.?key|headers?|access.?token|private.?key/i.test(key) ||
        /(_ref|_identifier|_id)$/.test(key)) &&
      allowedPatch(v),
  );
}
const settings = z
  .record(z.string(), z.unknown())
  .refine(
    (patch) =>
      Object.keys(patch).length > 0 &&
      Object.keys(patch).every((k) => ASSISTANT_WRITABLE_FIELDS.includes(k) && k !== 'tools') &&
      allowedPatch(patch),
    'Use writable settings and shared tool_ids. Credentials are referenced by ID.',
  );
export const assistantChanges = {
  propose_ai_assistant_settings: {
    ...managed,
    requiresReceipt: true,
    permissions: ['ai_assistants:read', 'ai_assistants:update'],
    extraPermissions: args => referencedTools(args).length ? ['ai_tools:read'] : [],
    reviewPermissions: ({before}) => referencedTools({settings:before}).length ? ['ai_tools:read'] : [],
    authorizePreview({before,after},scopes) {
      if (!scopes['ai_tools:read']) return;
      for (const settings of [before,after]) {
        for (const id of referencedTools({settings})) accessible(scopes['ai_tools:read'],id);
      }
    },
    description:
      'Prepare a reviewed Telnyx assistant version changing selected configuration properties, including TTS voice_settings, STT transcription, model, instructions, greeting and shared tool_ids. Nested objects are merged and arrays replaced. Test and promote the returned version to activate it.',
    schema: baseArgs.extend({ settings }),
    async snapshot(db, a, { voice } = {}, operation) {
      voice ||= await assistantRequester(db, a.assistantId);
      const main = await readManagedAssistant(voice, a);
      if (operation?.preview && main.version_id !== operation.preview.revision) throw conflict();
      const patch = normalizeAssistantPayload(
        Object.fromEntries(
          Object.entries(a.settings).map(([key, value]) => [key, mergeSetting(main[key], value)]),
        ),
      );
      const errors = validateAssistantDraftChanges(patch, main);
      if (errors.length || hasVoiceAudioConflict(patch.voice_settings || {}))
        throw Object.assign(Error(errors[0] || 'Conflicting voice settings'), { status: 422 });
      const tools =
        patch.tool_ids || main.tool_ids || (main.tools || []).map(getSharedToolId).filter(Boolean);
      if (patch.conversation_flow?.nodes?.length && (main.tools || []).some((tool) => !getSharedToolId(tool)))
        throw conflict();
      const flow = Object.hasOwn(patch, 'conversation_flow')
        ? patch.conversation_flow
        : main.conversation_flow;
      if (
        flow?.nodes?.length &&
        (flow.nodes.some(
          (n) => n.tools?.length || (n.type === 'tool' && !tools.includes(n.shared_tool_id)),
        ) ||
          validateConversationFlow(flow, { allowInheritedInstructions: true, sharedToolIds: new Set(tools) })
            .length)
      )
        throw conflict();
      for (const toolId of patch.tool_ids || []) {
        if (!id.safeParse(toolId).success || (await data(voice, '/ai/tools/' + toolId)).id !== toolId)
          throw absent();
      }
      await validateAssistantVisionTools({ ...main, ...patch }, { request: voice });
      let matches = false;
      if (operation?.receipt) {
        const draft = await readManagedAssistant(voice, a, operation.receipt.versionId);
        matches =
          draft.version_id !== main.version_id && !assistantWriteDifferences(patch, draft, '', main).length;
      }
      const before = Object.fromEntries(
        Object.keys(patch).map((k) => [
          k,
          k === 'tool_ids'
            ? main.tool_ids || (main.tools || []).map(getSharedToolId).filter(Boolean)
            : (main[k] ?? null),
        ]),
      );
      return {
        before: configurationView(before),
        after: configurationView(patch),
        revision: main.version_id,
        impact: { assistantId: a.assistantId, mainVersion: main.version_id },
        patch,
        matches,
      };
    },
    async dispatch(db, a, s, { voice } = {}) {
      voice ||= await assistantRequester(db, a.assistantId);
      const saved = await data(voice, pathFor(a), {
        method: 'POST',
        body: assistantUpdateWirePayload({ ...s.patch, promote_to_main: false }),
      });
      if (saved.id !== a.assistantId || saved.version_id === s.revision) throw conflict();
      return { versionId: id.parse(saved.version_id) };
    },
  },
  propose_assistant_draft: {
    ...managed,
    requiresReceipt: true,
    permissions: ['ai_assistants:read', 'ai_assistants:update'],
    description:
      'Create a separate assistant version with a reviewed description. Keep the main version active.',
    schema: baseArgs.extend({ description: z.string().trim().min(1).max(1000) }),
    async snapshot(_db, a, { voice } = {}, operation) {
      voice ||= await assistantRequester(_db, a.assistantId);
      const main = await readManagedAssistant(voice, a);
      const baseline = operation?.preview?.revision ?? main.version_id;
      if (main.version_id !== baseline) throw conflict();
      let matches = false;
      if (operation?.receipt) {
        const draft = await readManagedAssistant(voice, a, operation.receipt.versionId);
        matches = draft.version_id !== main.version_id && draft.description === a.description;
      }
      return {
        before: { description: main.description || '' },
        after: { description: a.description },
        revision: baseline,
        impact: { assistantId: a.assistantId, mainVersion: baseline },
        matches,
      };
    },
    async dispatch(_db, a, _state, { voice } = {}) {
      voice ||= await assistantRequester(_db, a.assistantId);
      const draft = await data(voice, pathFor(a), {
        method: 'POST',
        body: { description: a.description, promote_to_main: false },
      });
      return { versionId: id.parse(draft.version_id) };
    },
  },
  propose_assistant_version_test: {
    ...managed,
    requiresReceipt: true,
    permissions: ['ai_assistants:read', 'ai_assistants:test'],
    schema: testArgs,
    description:
      'Start a registered web-chat evaluation pinned to an exact assistant version. Return the provider run ID.',
    async snapshot(_db, a, { voice } = {}, operation) {
      voice ||= await assistantRequester(_db, a.assistantId);
      await readManagedAssistant(voice, a, a.versionId);
      const revision = await testDefinition(voice, a);
      if (operation?.preview && revision !== operation.preview.revision) throw conflict();
      let matches = false;
      if (operation?.receipt) {
        const run = await data(voice, testPath(a) + '/runs/' + operation.receipt.runId);
        matches = run.test_id === a.testId && run.run_id === operation.receipt.runId;
      }
      return {
        before: null,
        after: { versionId: a.versionId, testId: a.testId },
        impact: { assistantId: a.assistantId, channel: 'web_chat' },
        revision,
        matches,
      };
    },
    async dispatch(_db, a, _s, { voice } = {}) {
      voice ||= await assistantRequester(_db, a.assistantId);
      const run = await data(voice, testPath(a) + '/runs', {
        method: 'POST',
        body: { destination_version_id: a.versionId },
      });
      return { runId: id.parse(run.run_id) };
    },
  },
  propose_assistant_promotion: {
    ...managed,
    permissions: ['ai_assistants:read', 'ai_assistants:promote'],
    schema: testArgs.extend({ runId: id }),
    description:
      'Promote a validated version after an independent passing Telnyx test for this assistant, version and registered web-chat scenario.',
    async snapshot(db, a, { voice } = {}) {
      voice ||= await assistantRequester(db, a.assistantId);
      const proof = await db.query(
        `SELECT preview->>'revision' AS definition FROM cc_mcp_operations
        WHERE tool='propose_assistant_version_test' AND status='verified'
        AND args->>'assistantId'=$1 AND args->>'versionId'=$2 AND args->>'testId'=$3 AND receipt->>'runId'=$4 LIMIT 1`,
        [a.assistantId, a.versionId, a.testId, a.runId],
      );
      if (!proof.rowCount || proof.rows[0].definition !== (await testDefinition(voice, a))) throw conflict();
      const run = await data(voice, testPath(a) + '/runs/' + a.runId);
      if (run.test_id !== a.testId || run.run_id !== a.runId || run.status !== 'passed') throw conflict();
      const draft = await readManagedAssistant(voice, a, a.versionId);
      const main = await readManagedAssistant(voice, a);
      return {
        before: { versionId: main.version_id },
        after: { versionId: draft.version_id },
        impact: { assistantId: a.assistantId, testId: a.testId, passedRun: a.runId },
        revision: main.version_id,
        matches: main.version_id === draft.version_id,
      };
    },
    async dispatch(_db, a, _s, { voice } = {}) {
      voice ||= await assistantRequester(_db, a.assistantId);
      await voice(pathFor(a) + '/versions/' + a.versionId + '/promote', { method: 'POST' });
    },
  },
};
