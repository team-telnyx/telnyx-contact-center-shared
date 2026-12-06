const textTypes = new Set(['text', 'input_text', 'output_text']);
const imageTypes = new Set(['image_url', 'input_image', 'image']);

export function conversationImageURL(value) {
  if (typeof value !== 'string' || value.length > 1000000) return null;
  if (/^data:image\/(jpeg|png|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(value)) return value;
  try { const u = new URL(value); if (u.protocol === 'https:' && !u.username && !u.password) return u.href; } catch {}
  return null;
}

// Only decode typed content. A customer's ordinary JSON or a tool's result
// must remain intact; neither is evidence of an image or an application action.
export function normalizeConversationContent(message) {
  if (!message || !['user', 'assistant'].includes(message.role)) return message;
  const emptyText = message.text == null || (typeof message.text === 'string' && !message.text.trim());
  const raw = (emptyText ? message.content ?? message.text : message.text) ?? '';
  let parts = raw;
  for (let depth = 0; depth < 2 && typeof parts === 'string' && parts.length <= 2000000; depth++) {
    try { parts = JSON.parse(parts); } catch { break; }
  }
  if (!Array.isArray(parts) && parts && typeof parts === 'object') parts = [parts];
  const recognized = Array.isArray(parts) && parts.length > 0 && parts.every(p => p && typeof p === 'object' &&
    (textTypes.has(p.type) && (typeof p.text === 'string' || typeof p.text?.value === 'string') || imageTypes.has(p.type)));
  if (!recognized) return { ...message, text: typeof raw === 'string' ? raw : JSON.stringify(raw), images: [] };
  const images = [];
  for (const p of parts) if (imageTypes.has(p.type)) {
    const url = conversationImageURL(p.image_url?.url || p.image_url || p.url || p.source?.url);
    if (url && !images.some(i => i.url === url)) images.push({ id: `provider-${images.length}`, url, origin: 'provider' });
  }
  return { ...message, text: parts.filter(p => textTypes.has(p.type)).map(p => typeof p.text === 'string' ? p.text : p.text.value).join('\n\n'),
    images, rawContent: typeof raw === 'string' ? raw : JSON.stringify(raw) };
}

export function visualPhotoURL(callControlId, id, variant = 'thumbnail') {
  return '/api/contact-center/visual-media?' + new URLSearchParams({ callControlId, attachmentId: id, variant });
}

export function mergeVisualConversation(messages, media, conversationId, callControlId) {
  const normalized = messages.map(normalizeConversationContent);
  if (!media || media.conversationId !== conversationId || !callControlId) return normalized;
  const seen = new Set();
  for (const image of media.images || []) {
    if (image.conversationId !== conversationId || seen.has(image.id)) continue;
    seen.add(image.id);
    normalized.push({ id: `visual-photo-${image.id}`, role: 'user', text: '', tool_calls: null,
      sent_at: image.capturedAt, created_at: image.capturedAt, visualPhoto: true,
      images: [{ ...image, url: visualPhotoURL(callControlId, image.id), previewUrl: visualPhotoURL(callControlId, image.id, 'original'), origin: 'portal' }] });
  }
  // Provider history is newest first; the view reverses it for chat chronology.
  return normalized.map((message, index) => ({ message, index })).sort((a, b) =>
    (Date.parse(b.message.sent_at || b.message.created_at) || 0) - (Date.parse(a.message.sent_at || a.message.created_at) || 0) || a.index - b.index
  ).map(entry => entry.message);
}
