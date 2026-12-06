import { buildTelnyxV2Url } from '../telnyx.js';
import { providerResponseStatus } from '../provider-http-status.mjs';

const paths = {
  numbers: 'phone_numbers',
  credential:'credential_connections',ip:'ip_connections',fqdn:'fqdn_connections',
  texml: 'texml_applications',
  'voice-api': 'call_control_applications',
  sms: 'messaging_profiles',
  assistants: 'ai/assistants',
};
async function directoryPage(kind, page, size, signal) {
  const query = new URLSearchParams({ 'page[size]': String(size), 'page[number]': String(page) });
  const res = await fetch(buildTelnyxV2Url('/' + paths[kind] + '?' + query), {
    headers: { Authorization: 'Bearer ' + process.env.TELNYX_API_KEY },
    cache: 'no-store',
    signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]),
  });
  if (!res.ok)
    throw Object.assign(Error('Telnyx directory unavailable'), { status: providerResponseStatus(res.status) });
  return res.json();
}

export async function listProviderDirectory(kind, page, size, signal, ids = null) {
  if (!Object.hasOwn(paths, kind)) throw Error('Unsupported directory');
  let data, total;
  if (ids === null) {
    const result = await directoryPage(kind, page, size, signal);
    data = result.data;
    total = result.meta?.total_results ?? data.length;
  } else {
    const remaining = new Set(ids);
    const visible = [];
    for (let current = 1; remaining.size; current++) {
      const result = await directoryPage(kind, current, 100, signal);
      for (const row of result.data) {
        if (remaining.delete(String(row.id))) visible.push(row);
      }
      if (current >= (result.meta?.total_pages ?? 1)) break;
    }
    data = visible.slice((page - 1) * size, page * size);
    total = visible.length;
  }
  return {
    items: data.map((row) => ({
      id: row.id,
      name: row.phone_number || row.connection_name || row.application_name || row.friendly_name || row.name || row.id,
      ...(kind === 'assistants' && { model: row.model }),
    })),
    total,
  };
}
