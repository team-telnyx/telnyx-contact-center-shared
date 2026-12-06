// Each exact ID returned a decodable image in the catalog acceptance test.
const openaiModels = new Set([
  'openai/gpt-4.1', 'openai/gpt-4o', 'openai/gpt-4o-mini', 'openai/gpt-5.2',
  'openai/gpt-5.4', 'openai/gpt-5.4-mini', 'openai/gpt-5.6-luna',
  'openai/gpt-5.6-sol', 'openai/gpt-6-luna',
]);
export function imageProvider(model, env = process.env) {
  if (openaiModels.has(model) && env.OPENAI_API_KEY) return 'OpenAI';
  if (model === 'google/gemini-2.5-flash-image' && env.GEMINI_API_KEY) return 'Google';
  return null;
}

export const defaultImageModel = 'openai/gpt-5.6-luna';

export function availableImageModels(env = process.env) {
  return [...openaiModels, 'google/gemini-2.5-flash-image'].filter(id => imageProvider(id, env))
    .map(id => ({id, name:id.split('/')[1], raw:{owned_by:imageProvider(id, env).toLowerCase()}}));
}

export function configuredImageModel(settings, env = process.env) {
  const model = settings?.ai_operations?.['image-generation']?.model || defaultImageModel;
  return {model, provider:imageProvider(model, env)};
}
