import { canReadConversationCall } from './conversation-call-access.mjs';
import { selfOnlyScope } from '../authz/scope.mjs';
import { signVisualMedia } from './visual-media-auth.mjs';

const portalURL = 'https://www.example.com/api/ai/visual/contact-center/media';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });

export async function handleVisualMedia(request, authz, {
  authorize = canReadConversationCall, fetcher = fetch, key = process.env.TELNYX_DEMO_PORTAL_API_KEY,
} = {}) {
  try {
    const params = new URL(request.url).searchParams;
    const callControlId = params.get('callControlId'), attachmentId = params.get('attachmentId'), variant = params.get('variant');
    if (!/^v3:[A-Za-z0-9_-]{10,500}$/.test(callControlId || '') ||
        (attachmentId !== null && !uuid.test(attachmentId)) ||
        (variant !== null && (!attachmentId || !['thumbnail', 'original'].includes(variant)))) throw fail(400, 'Invalid photo request');
    const scope = authz.elevated ? authz.scope : selfOnlyScope(authz.user);
    if (!await authorize(callControlId, scope)) throw fail(403, 'This interaction is not available');
    if (!key) throw fail(503, 'Photo archive connection is unavailable');
    const body = JSON.stringify({ callControlId, ...(attachmentId ? { attachmentId, variant: variant || 'original' } : {}) });
    const response = await fetcher(portalURL, { method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...signVisualMedia(body, key) }, body,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw fail(response.status === 404 ? 404 : 502, response.status === 404 ? 'No photos are available for this call' : 'Photo archive is temporarily unavailable');
    }
    const contentType = response.headers.get('content-type') || '';
    if (attachmentId ? !contentType.startsWith('image/jpeg') : !contentType.startsWith('application/json')) {
      await response.body?.cancel(); throw fail(502, 'Photo archive returned an invalid response');
    }
    // A fixed service URL, bounded bytes and no redirects: never proxy a URL
    // supplied in a transcript, tool result, workflow slot or browser request.
    const reader = response.body.getReader(); const parts = []; let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.length;
        if (size > (attachmentId ? 700000 : 150000)) { await reader.cancel(); throw fail(502, 'Photo archive response is too large'); }
        parts.push(value);
      }
    } finally { reader.releaseLock(); }
    return new Response(Buffer.concat(parts), { headers: { ...headers, 'Content-Type': attachmentId ? 'image/jpeg' : 'application/json',
      ...(attachmentId ? { 'Content-Disposition': 'inline; filename="visual-evidence.jpg"' } : {}),
    } });
  } catch (error) {
    return Response.json({ ok: false, error: error.status ? error.message : 'Photo archive is temporarily unavailable' }, { status: error.status || 502, headers });
  }
}
