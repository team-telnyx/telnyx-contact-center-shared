import { createHmac, timingSafeEqual } from 'node:crypto';

// Separate domain from pre-transfer signatures. Existing service keys stay server-side.
const domain = 'demo-portal/contact-center/visual-media:POST:v1';
export function signVisualMedia(body, key, now = Date.now()) {
  if (!key) throw new Error('Visual media signing key unavailable');
  const timestamp = String(Math.floor(now / 1000));
  const signature = createHmac('sha256', key).update(`${domain}\n${timestamp}\n${body}`).digest('hex');
  return { 'x-visual-media-timestamp': timestamp, 'x-visual-media-signature': `v1=${signature}` };
}
export function verifyVisualMedia(body, headers, key, now = Date.now()) {
  const timestamp = headers.get('x-visual-media-timestamp') || '';
  const signature = headers.get('x-visual-media-signature') || '';
  if (!key || !/^\d{10,12}$/.test(timestamp) || !/^v1=[a-f0-9]{64}$/.test(signature)) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > 60000) return false;
  // Use the signed timestamp, not the verifier's current second.
  const digest = createHmac('sha256', key).update(`${domain}\n${timestamp}\n${body}`).digest();
  return timingSafeEqual(digest, Buffer.from(signature.slice(3), 'hex'));
}
