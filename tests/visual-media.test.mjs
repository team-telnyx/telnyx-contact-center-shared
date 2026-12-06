import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConversationContent, mergeVisualConversation, conversationImageURL } from '../lib/ai/conversation-content.mjs';
import { handleVisualMedia } from '../lib/ai/visual-media.mjs';
import { verifyVisualMedia } from '../lib/ai/visual-media-auth.mjs';
const call = 'v3:controlled-test-call', key = 'controlled-test-key', photo = '11111111-1111-4111-8111-111111111111';
const authz = { user: { id: 'agent' }, scope: { restricted: false }, elevated: false };
const req = query => new Request('https://cc.test/api/contact-center/visual-media?' + new URLSearchParams({ callControlId: call, ...query }));

test('voice/vision text handles strings, typed arrays, encoded arrays and nested text values', () => {
  const parts = [{ type: 'text', text: 'Check my car.' }, { type: 'text', text: { value: 'Analyze the photo.' } }];
  for (const text of [parts, JSON.stringify(parts), JSON.stringify(JSON.stringify(parts))]) {
    const m = normalizeConversationContent({ role: 'user', text });
    assert.equal(m.text, 'Check my car.\n\nAnalyze the photo.'); assert.ok(m.rawContent);
  }
  assert.equal(normalizeConversationContent({ role: 'assistant', text: 'Hello' }).text, 'Hello');
});
test('ordinary JSON, unknown content, malformed data and tool results stay intact', () => {
  for (const text of ['{"type":"customer-data","text":"legitimate JSON"}', '[broken', 'null', '123', '[{"type":"unsupported","data":42}]']) {
    assert.equal(normalizeConversationContent({ role: 'user', text }).text, text);
  }
  const tool = { role: 'tool', text: '[{"type":"text","text":"result"}]' };
  assert.equal(normalizeConversationContent(tool), tool);
});
test('empty text falls back to multimodal content without hiding supplied text', () => {
  const content = [{ type: 'text', text: 'Check this photo.' }, { type: 'image_url', image_url: { url: 'https://media.example/photo.jpg' } }];
  for (const text of ['', '  ', null, undefined]) {
    const m = normalizeConversationContent({ role: 'user', text, content });
    assert.equal(m.text, 'Check this photo.'); assert.equal(m.images.length, 1);
  }
  assert.equal(normalizeConversationContent({ role: 'user', text: 'Explicit text', content }).text, 'Explicit text');
});
test('explicit image-only content renders; tool URLs and unsafe protocols are not images', () => {
  const m = normalizeConversationContent({ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://media.example/photo.jpg' } }] });
  assert.equal(m.text, ''); assert.equal(m.images.length, 1);
  for (const url of ['http://media.test/a', 'javascript:alert(1)', 'https://user:pass@media.test', '/api/private', 'data:text/html;base64,YQ==']) assert.equal(conversationImageURL(url), null);
  assert.equal(normalizeConversationContent({ role: 'user', text: 'https://media.example/photo.jpg' }).images.length, 0);
});
test('timeline includes only the bound conversation photos once, ordered with messages', () => {
  const messages = [{ role: 'assistant', text: 'I see damage.', sent_at: '2026-11-10T11:00:02Z' }, { role: 'user', text: 'Look', sent_at: '2026-11-10T11:00:00Z' }];
  const image = { id: photo, conversationId: 'current', capturedAt: '2026-11-10T11:00:01Z' };
  const media = { conversationId: 'current', images: [image, image, { ...image, id: 'old', conversationId: 'earlier' }] };
  const merged = mergeVisualConversation(messages, media, 'current', call);
  assert.equal(merged.length, 3); assert.ok(merged[1].visualPhoto); assert.equal(merged[1].images.length, 1);
  assert.equal(new URL(merged[1].images[0].previewUrl, 'https://cc.test').searchParams.get('variant'), 'original');
  assert.equal(mergeVisualConversation(messages, media, 'another', call).length, 2);
});
test('image proxy authorizes an agent as self; supervisor retains narrowed scope', async () => {
  for (const elevated of [false, true]) {
    const scope = { restricted: true, queueIds: ['queue'] };
    const response = await handleVisualMedia(req(), { ...authz, elevated, scope }, {
      key, authorize: async (id, s) => { assert.equal(id, call); if (elevated) assert.equal(s, scope); else { assert.equal(s.selfId, 'agent'); assert.deepEqual(s.queueIds, []); } return true; },
      fetcher: async (url, options) => {
        assert.equal(url, 'https://www.example.com/api/ai/visual/contact-center/media');
        assert.equal(options.redirect, 'error'); assert.ok(verifyVisualMedia(options.body, new Headers(options.headers), key));
        assert.deepEqual(JSON.parse(options.body), { callControlId: call }); return Response.json({ ok: true, images: [] });
      },
    });
    assert.equal(response.status, 200); assert.match(response.headers.get('cache-control'), /no-store/);
  }
});
test('denied interactions cannot reach the Portal, including direct thumbnail URLs', async () => {
  let fetched = false;
  const response = await handleVisualMedia(req({ attachmentId: photo, variant: 'thumbnail' }), authz, { key, authorize: async () => false, fetcher: async () => { fetched = true; } });
  assert.equal(response.status, 403); assert.equal(fetched, false);
});
test('invalid IDs, invalid variants, upstream HTML, redirects and oversized photos fail closed', async () => {
  const deps = { key, authorize: async () => true, fetcher: async () => new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }) };
  assert.equal((await handleVisualMedia(req({ attachmentId: '../../secret' }), authz, deps)).status, 400);
  assert.equal((await handleVisualMedia(req({ variant: 'thumbnail' }), authz, deps)).status, 400);
  assert.equal((await handleVisualMedia(req(), authz, deps)).status, 502);
  assert.equal((await handleVisualMedia(req({ attachmentId: photo }), authz, { ...deps, fetcher: async () => new Response(new Uint8Array(700001), { headers: { 'content-type': 'image/jpeg' } }) })).status, 502);
  assert.equal((await handleVisualMedia(req(), authz, { ...deps, fetcher: async () => { throw Error('redirect'); } })).status, 502);
});

test('HTTP route requires a logged-in Contact Center user with read permission', async () => {
  const { loadRoute } = await import('./helpers/route-harness.mjs');
  let calls = 0;
  const dependencies = user => ({
    env: { AUTHZ_MODE: 'enforce' },
    authzRoles: [{ key: 'visual-denied', name: 'No media access', permissions: [] }],
    '@/lib/auth-server': { getAuthenticatedUser: async () => user },
    '@/lib/postgres.mjs': { getPostgresPool: () => null },
    '@/lib/role-utils': { isAdmin: () => false, isSupervisorOrAdmin: () => false },
    '@/lib/ai/visual-media.mjs': { handleVisualMedia: async () => { calls++; return Response.json({ ok: true }); } },
  });
  for (const user of [null, { id: 'no-access', roles: ['visual-denied'] }]) {
    const route = await loadRoute('app/api/contact-center/visual-media/route.js', dependencies(user));
    const response = await route.GET(req());
    assert.ok([401,403].includes(response.status));
  }
  assert.equal(calls, 0);
});
