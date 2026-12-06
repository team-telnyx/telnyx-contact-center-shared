import { WfmError, object } from './domain.mjs';
import { adminRuntimeLogger } from '../runtime-logging.mjs';
export const API_VERSION = 1;
export async function wfmBody(request) {
  const limit = 9 * 1024 * 1024;
  if (Number(request.headers.get('content-length')) > limit) throw new WfmError('Request exceeds 9 MiB.', 'payload_too_large', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new WfmError('Provide a JSON object.', 'invalid_json');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {
        value,
        done
      } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new WfmError('Request exceeds 9 MiB.', 'payload_too_large', 413);
      }
      chunks.push(Buffer.from(value));
    }
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new WfmError('Provide valid JSON.', 'invalid_json');
    }
    return object(value);
  } finally {
    reader.releaseLock();
  }
}
export async function wfmResponse(run, status = 200) {
  try {
    const result = await run();
    if (result instanceof Response) return result;
    return Response.json({
      apiVersion: API_VERSION,
      ...result
    }, {
      status,
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  } catch (error) {
    if (error instanceof WfmError) return Response.json({
      apiVersion: API_VERSION,
      error: error.message,
      code: error.code,
      details: error.details
    }, {
      status: error.status,
      headers: {
        'Cache-Control': 'no-store'
      }
    });
    adminRuntimeLogger.error('wfm_request_failed', {
      error: error.message
    });
    return Response.json({
      apiVersion: API_VERSION,
      error: 'Workforce is temporarily unavailable.',
      code: 'service_unavailable'
    }, {
      status: 503,
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  }
}
