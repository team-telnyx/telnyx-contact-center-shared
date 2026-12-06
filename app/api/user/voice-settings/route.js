import { withPermission } from '@/lib/authz/guard';
import { getPostgresPool } from '@/lib/postgres.mjs';
import { speechCatalog, profileSpeechSettings, validateSpeechSettings } from '@/lib/speech/profile.mjs';
import { readConferenceBody } from '@/lib/video/request-body.mjs';
import { z } from 'zod';

const schema = z.strictObject({
  stt_model: z.string().min(1).max(160),
  stt_language: z.string().max(48),
  tts_voice: z.string().min(1).max(300),
  tts_language: z.string().max(48),
  autoplay: z.boolean().optional(),
});
const reply = (data) => Response.json(data, { headers: { 'Cache-Control': 'private, no-store' } });

export const GET = withPermission('authenticated', async (request, _ctx, { user }) => {
  const { rows } = await getPostgresPool().query('SELECT voice_settings,ui_locale FROM users WHERE id=$1', [user.id]);
  const data = profileSpeechSettings(rows[0].voice_settings, rows[0].ui_locale);
  return reply({
    ok: true,
    data,
    ...(new URL(request.url).searchParams.has('catalog') && { catalog: await speechCatalog() }),
  });
});

export const PUT = withPermission('authenticated', async (request, _ctx, { user }) => {
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null, { status: 415 });
  const body = await readConferenceBody(request);
  // A chat autoplay toggle should preserve a concurrently edited voice or model.
  const toggle = z.strictObject({ autoplay: z.boolean() }).safeParse(body);
  const parsed = toggle.success ? toggle : schema.safeParse(body);
  if (!parsed.success) return Response.json({ error: 'Invalid voice settings' }, { status: 400 });
  if (!toggle.success) validateSpeechSettings({ autoplay: false, ...parsed.data }, await speechCatalog());
  const { rows } = await getPostgresPool().query(
    "UPDATE users SET voice_settings=COALESCE(voice_settings,'{}'::jsonb) || $2::jsonb WHERE id=$1 RETURNING voice_settings,ui_locale",
    [user.id, JSON.stringify(parsed.data)]
  );
  return reply({ ok: true, data: profileSpeechSettings(rows[0].voice_settings, rows[0].ui_locale) });
});
