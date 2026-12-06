import { randomBytes, createHash } from 'node:crypto';
import { withPermission } from '@/lib/authz/guard';
import { getPostgresPool } from '@/lib/postgres.mjs';
import { profileSpeechSettings, speechCatalog, validateSpeechSettings } from '@/lib/speech/profile.mjs';
import { telnyxAvatarSocketUrl } from '@/lib/ai/telnyx-avatar-socket-url.mjs';
import { readConferenceBody } from '@/lib/video/request-body.mjs';
import { z } from 'zod';

const input = z.strictObject({
  mode: z.enum(['stt', 'tts']),
  preview: z
    .strictObject({
      stt_model: z.string().max(160),
      stt_language: z.string().max(48),
      tts_voice: z.string().max(300),
      tts_language: z.string().max(48),
      autoplay: z.boolean(),
    })
    .optional(),
});

export const POST = withPermission(
  'authenticated',
  async (request, _ctx, { user }) => {
    const origin = request.headers.get('origin');
    const validOrigins = [request.url, process.env.APP_BASE_URL, process.env.NEXTAUTH_URL]
      .filter(Boolean)
      .map((url) => new URL(url).origin);
    if (!validOrigins.includes(origin)) return Response.json({ error: 'Invalid origin' }, { status: 403 });
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return new Response(null, { status: 415 });
    const body = input.safeParse(await readConferenceBody(request));
    if (!body.success) return Response.json({ error: 'Invalid speech session' }, { status: 400 });
    const db = getPostgresPool();
    const { rows } = await db.query('SELECT voice_settings,ui_locale FROM users WHERE id=$1', [user.id]);
    const settings = validateSpeechSettings(
      body.data.preview || profileSpeechSettings(rows[0].voice_settings, rows[0].ui_locale),
      await speechCatalog(),
      body.data.mode
    );
    const token = randomBytes(32).toString('base64url');
    await db.query('DELETE FROM cc_speech_tickets WHERE expires_at <= now()');
    await db.query(
      'INSERT INTO cc_speech_tickets(digest,user_id,origin,mode,settings,session_id) VALUES($1,$2,$3,$4,$5,$6)',
      [
        createHash('sha256').update(token).digest('hex'),
        user.id,
        origin,
        body.data.mode,
        JSON.stringify(settings),
        user.authSessionId || null,
      ]
    );
    const url = telnyxAvatarSocketUrl(request.url, process.env, { pageOrigin: origin }).replace(
      /\/widget-avatar$/,
      '/streaming/profile-speech'
    );
    return Response.json(
      { token, url, language: settings.stt_language },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  },
  { webSessionOnly: true }
);
