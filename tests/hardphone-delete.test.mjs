import { before, after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createPhoneDeletionFixture } from './helpers/phone-deletion-fixture.mjs';
import { deletePhoneSipConnection, deleteLegacyPhoneCredential } from '../lib/hardphones/credentials.mjs';
let fixture;
const originalFetch = globalThis.fetch, originalKey = process.env.TELNYX_API_KEY;
before(async () => { fixture = await createPhoneDeletionFixture(); });
afterEach(() => { globalThis.fetch = originalFetch; if (originalKey === undefined) delete process.env.TELNYX_API_KEY; else process.env.TELNYX_API_KEY = originalKey; });
after(async () => { await fixture?.close(); });
function respond(status, data = {}) {
  process.env.TELNYX_API_KEY = 'test-key';
  globalThis.fetch = async (_url, options) => { assert.equal(options.method, 'DELETE'); assert.ok(options.signal); return Response.json(data, { status }); };
}
for (const status of [401, 403, 429, 500]) test(`Telnyx ${status} preserves the phone, history, station and extension`, async () => {
  const id = await fixture.seed(), before = await fixture.snapshot(id);
  respond(status, { errors: [{ detail: 'provider-private-value' }] });
  const response = await fixture.remove(id), body = await response.json();
  assert.equal(response.status, 502); assert.match(body.error, /phone was kept/i);
  assert.ok(!body.error.includes('provider-private-value'));
  if ([401, 403].includes(status)) assert.match(body.error, /permission/);
  if (status === 429) assert.match(body.error, /too many requests/);
  assert.deepEqual(await fixture.snapshot(id), before);
});
for (const name of ['TypeError', 'TimeoutError']) test(`${name} preserves the phone and returns a retryable error`, async () => {
  const id = await fixture.seed(), before = await fixture.snapshot(id);
  process.env.TELNYX_API_KEY = 'test-key';
  globalThis.fetch = async () => { throw Object.assign(new Error('private network detail'), { name }); };
  const response = await fixture.remove(id);
  assert.equal(response.status, 504); assert.match((await response.json()).error, /Could not confirm deletion in Telnyx/);
  assert.deepEqual(await fixture.snapshot(id), before);
});
test('missing API key or credential reference never removes inventory', async () => {
  let calls = 0; globalThis.fetch = async () => { calls++; throw Error('unexpected I/O'); };
  for (const missingKey of [true, false]) {
    const id = await fixture.seed({ connectionId: missingKey ? 'test-connection' : null }), before = await fixture.snapshot(id);
    if (missingKey) delete process.env.TELNYX_API_KEY; else process.env.TELNYX_API_KEY = 'test-key';
    const response = await fixture.remove(id);
    assert.equal(response.status, missingKey ? 503 : 409);
    assert.match((await response.json()).error, /phone was kept/i);
    assert.deepEqual(await fixture.snapshot(id), before);
  }
  assert.equal(calls, 0);
});
test('an unrecognized HTML 404 does not establish that the SIP connection is gone', async () => {
  const id = await fixture.seed(), before = await fixture.snapshot(id);
  process.env.TELNYX_API_KEY = 'test-key'; globalThis.fetch = async () => new Response('<h1>Not found</h1>', { status: 404 });
  assert.equal((await fixture.remove(id)).status, 502); assert.deepEqual(await fixture.snapshot(id), before);
});
for (const legacy of [false, true]) for (const status of [200, 404]) test(`${legacy ? 'legacy credential' : 'SIP connection'}: ${status} permits complete local cleanup`, async () => {
  const id = await fixture.seed({ connectionId: legacy ? null : 'test-connection', legacyId: legacy ? 'legacy-credential' : null });
  respond(status, status === 404 ? { errors: [legacy ? { detail: 'Not Found' } : { code: '10005' }] } : {});
  const fetch = globalThis.fetch;
  globalThis.fetch = (url, options) => { assert.ok(url.includes(legacy ? '/telephony_credentials/legacy-credential' : '/credential_connections/test-connection')); return fetch(url, options); };
  const response = await fixture.remove(id);
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ok: true, credentialDeleted: true });
  assert.ok(Object.values(await fixture.snapshot(id)).every(rows => rows.length === 0));
});
test('local failure rolls history back; retry completes after the remote connection is already absent', async () => {
  const id = await fixture.seed(), before = await fixture.snapshot(id);
  await fixture.rejectLocalDeletion(true); respond(200);
  try { assert.equal((await fixture.remove(id)).status, 500); assert.deepEqual(await fixture.snapshot(id), before); }
  finally { await fixture.rejectLocalDeletion(false); }
  respond(404, { errors: [{ code: '10005' }] });
  assert.equal((await fixture.remove(id)).status, 200);
  assert.ok(Object.values(await fixture.snapshot(id)).every(rows => rows.length === 0));
});
test('an occupied station blocks deletion before contacting Telnyx', async () => {
  const id = await fixture.seed(), before = await fixture.snapshot(id);
  await fixture.client.query('INSERT INTO pg_temp.cc_station_leases SELECT id FROM pg_temp.cc_phone_stations WHERE phone_id=$1', [id]);
  globalThis.fetch = () => { throw Error('must not contact Telnyx'); };
  const response = await fixture.remove(id); assert.equal(response.status, 409);
  assert.deepEqual(await fixture.snapshot(id), before);
});
test('best-effort cleanup callers retain the boolean failure contract', async () => {
  respond(500); assert.equal(await deletePhoneSipConnection('test'), false); assert.equal(await deleteLegacyPhoneCredential('test'), false);
});
test('the actual page delete handler retains its selection and renders the server error before allowing a successful retry', async () => {
  const source = await fs.readFile(new URL('../app/(portal)/admin/phones-provisioning/page.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  async function performDeletePhone(item) {');
  const end = source.indexOf('\n  async function ', start + 1);
  const functionSource = source.slice(start, end);
  const notifications = [], item = { id: 'selected-phone' };
  let phones = [item], selection = item.id;
  const run = new Function('fetch', 'API', 'notify', 'setPhones', 'selectedPhoneId', 'setSelectedPhoneId', `${functionSource}; return performDeletePhone;`);
  const execute = response => run(async () => response, '/api/phones', value => notifications.push(value), fn => { phones = fn(phones); }, selection, value => { selection = value; })(item);
  await execute(Response.json({ error: 'Telnyx denied permission to delete the credentials. The phone was kept. Contact your administrator.' }, { status: 502 }));
  assert.equal(phones.length, 1); assert.equal(selection, item.id);
  assert.equal(notifications.at(-1).variant, 'error'); assert.match(notifications.at(-1).description, /Telnyx denied permission/);
  await execute(Response.json({ ok: true, credentialDeleted: false }));
  assert.equal(phones.length, 1); assert.equal(selection, item.id); assert.equal(notifications.at(-1).variant, 'error');
  await execute(new Response('<html>proxy failure</html>', { status: 502 })); assert.equal(phones.length, 1);
  await execute(Response.json({ ok: true, credentialDeleted: true }));
  assert.equal(phones.length, 0); assert.equal(selection, null); assert.equal(notifications.at(-1).variant, 'success');
});
