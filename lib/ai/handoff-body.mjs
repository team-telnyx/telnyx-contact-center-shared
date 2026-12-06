const LIMIT = 48000;
const tooLarge = () => Object.assign(new Error('Payload too large'), {status:413});

/** Enforce the limit while reading, including chunked bodies without a length. */
export async function readHandoffBody(request) {
  if (Number(request.headers.get('content-length')) > LIMIT) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return '';
  const parts = [];
  let bytes = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > LIMIT) {
        await reader.cancel();
        throw tooLarge();
      }
      parts.push(value);
    }
    return Buffer.concat(parts, bytes).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}
