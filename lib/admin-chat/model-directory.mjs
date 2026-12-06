import {imageProvider} from '../ai-operations/image-model.mjs';
import { buildTelnyxV2Url } from '../telnyx.js';

export function isConversationModel(model) {
  if (!model || typeof model.id !== 'string' || !model.id.trim()) return false;
  const task = String(model.task || '')
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, '-');
  if (/embedding|rerank|speech-to-speech|text-to-speech|speech-to-text|text-to-image/.test(task))
    return false;
  const output = model.architecture?.output_modalities || model.output_modalities;
  if (Array.isArray(output)) return output.includes('text');
  return [
    'text-generation',
    'text-to-text',
    'image-text-to-text',
    'image-to-text',
    'visual-question-answering',
    'chat',
    'conversational',
    'vision-language',
  ].includes(task);
}

function providerOptions(owner, secrets) {
  const aliases =
    owner === 'google' ? ['google', 'gemini'] : owner === 'anthropic' ? ['claude', 'anthropic'] : [owner];
  return secrets
    .filter(
      (secret) =>
        secret.type === 'bearer' &&
        typeof secret.identifier === 'string' &&
        secret.identifier
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .some((word) => aliases.includes(word)),
    )
    .map((s) => s.identifier);
}

async function telnyxJson(path, signal) {
  const r = await fetch(buildTelnyxV2Url(path), {
    headers: { Authorization: 'Bearer ' + process.env.TELNYX_API_KEY },
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  if (!r.ok) throw Error('Telnyx catalog unavailable');
  return r.json();
}

async function integrationKeys(signal) {
  const keys = [];
  for (let page = 1; ; page++) {
    const data = await telnyxJson('/integration_secrets?page[size]=250&page[number]=' + page, signal);
    keys.push(...data.data);
    if (data.data.length < 250 || page >= data.meta?.total_pages) return keys;
  }
}

// Only server-configured bindings, or provider-specific bearer references visible to
// this administrator, may be forwarded to the fixed Telnyx inference endpoint.
export async function chatDirectory(authz, signal) {
  const [catalog, keys] = await Promise.all([
    telnyxJson('/ai/openai/models', signal),
    authz.can('secrets:read') ? integrationKeys(signal).catch(() => []) : [],
  ]);
  if (!Array.isArray(catalog.data)) throw Error('Invalid model catalog');
  const models=catalog.data.filter(isConversationModel);
  const images=authz.workspace!=='agent'&&authz.workspace!=='supervisor'&&authz.can('administration_chat:use');
  const googleImage='google/gemini-2.5-flash-image';
  if(images && imageProvider(googleImage) && !models.some(raw=>raw.id===googleImage)){
    models.push({id:googleImage,name:'Gemini 2.5 Flash Image',owned_by:'google',imageOnly:true});
  }
  return models.map((raw) => {
    const provider = String(raw.owned_by || '')
      .trim()
      .toLowerCase();
    const external = provider !== 'telnyx';
    const providerKey = provider.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const configured =
      external && providerKey ? process.env['TELNYX_' + providerKey + '_API_REF']?.trim() : undefined;
    const choices = external ? [...new Set(providerOptions(provider, keys))].sort() : [];
    return {
      model: {
        id: raw.id,
        name: raw.name || raw.id,
        raw,
        is_vision_supported: raw.is_vision_supported === true,
        external,
        imageProvider:images?imageProvider(raw.id):null,
        imageOnly:raw.imageOnly===true,
        credentialOptions: choices,
        configuredCredential: Boolean(configured),
        credentialAvailable: !external || Boolean(configured) || choices.length > 0,
      },
      configured,
    };
  });
}
