import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyHandoffSignature(body, headers, key, now = Date.now()) {
  const timestamp = headers.get('x-ai-handoff-timestamp') || '';
  const signature = headers.get('x-ai-handoff-signature') || '';
  if (!key || !/^\d{10,12}$/.test(timestamp) || !/^v1=[a-f0-9]{64}$/.test(signature)) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > 300000) return false;
  const expected = createHmac('sha256', key).update(`telnyx-agent-assist/pre-transfer:v1\n${timestamp}\n${body}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'));
}
