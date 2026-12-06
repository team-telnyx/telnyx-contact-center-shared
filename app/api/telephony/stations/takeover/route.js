import { NextResponse } from 'next/server';
import { withPermission } from '@/lib/authz/guard';
import { getPostgresPool } from '@/lib/postgres.mjs';
import { createTelephonyCredential, createTelephonyAccessToken, deleteTelephonyCredential } from '@/lib/telnyx-credentials';
import { prepareWebRtcTakeover, commitWebRtcTakeover, cancelWebRtcTakeover } from '@/lib/telephony/webrtc-takeover.mjs';

const options = { route: '/api/telephony/stations/takeover' };
const permissions = ['agent:self','calls:supervise.listen','calls:supervise.whisper','calls:supervise.barge'];
const json = body => NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
const release = id => deleteTelephonyCredential(process.env.TELNYX_API_KEY, id);
export const POST = withPermission(permissions, async (request, _context, { user }) => {
  if (!process.env.TELNYX_API_KEY || !process.env.TELNYX_SIP_CONNECTION_ID)
    return NextResponse.json({ error: 'Voice provisioning is not configured' }, { status: 503 });
  const result = await prepareWebRtcTakeover(getPostgresPool(), user, await request.json(), {
    release, provision: id => createTelephonyCredential(process.env.TELNYX_API_KEY, {
      connectionId: process.env.TELNYX_SIP_CONNECTION_ID, name: `CC ${user.id} takeover ${id}`,
    }),
  });
  try {
    const loginToken = await createTelephonyAccessToken(process.env.TELNYX_API_KEY, result.credentialId);
    return json({ registration: result.registration, loginToken });
  } catch (error) {
    await cancelWebRtcTakeover(getPostgresPool(), user, result.registration.token, { release });
    throw error;
  }
}, options);
export const PUT = withPermission(permissions, async (request, _context, { user }) =>
  json(await commitWebRtcTakeover(getPostgresPool(), user, request.headers.get('x-cc-endpoint-token'), await request.json())), options);
export const DELETE = withPermission('authenticated', async (request, _context, { user }) =>
  json(await cancelWebRtcTakeover(getPostgresPool(), user, request.headers.get('x-cc-endpoint-token'), { release })), options);
