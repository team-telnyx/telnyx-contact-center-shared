// Session-local PostgreSQL tables shadow application inventory. No persistent
// phone, station, event or extension row is changed by this fixture.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { readPostgresSslConfig } from '../../lib/postgres-ssl.mjs';
import { loadRoute } from './route-harness.mjs';
import * as credentials from '../../lib/hardphones/credentials.mjs';
import { telephonyTransaction } from '../../lib/telephony/extensions.mjs';
import { withStationMaintenance } from '../../lib/telephony/stations.mjs';

export function deletionTestEnvironment() {
  const read = file => fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  return { ...read('.env'), ...read('.env.local'), ...process.env };
}
export async function createPhoneDeletionFixture() {
  const env = deletionTestEnvironment();
  const client = new pg.Client({ host: env.POSTGRES_HOST, port: Number(env.POSTGRES_PORT || 5432),
    database: env.POSTGRES_DB, user: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD,
    ssl: readPostgresSslConfig(env), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query(`
      CREATE TEMP TABLE hp_phones(id UUID PRIMARY KEY, mac TEXT, telnyx_connection_id TEXT, telnyx_credential_id TEXT, settings JSONB);
      CREATE TEMP TABLE hp_provisioning_events(id UUID PRIMARY KEY, phone_id UUID REFERENCES pg_temp.hp_phones(id), detail JSONB);
      CREATE TEMP TABLE cc_phone_stations(id UUID PRIMARY KEY, phone_id UUID REFERENCES pg_temp.hp_phones(id) ON DELETE CASCADE);
      CREATE TEMP TABLE cc_extension_assignments(number TEXT PRIMARY KEY, station_id UUID REFERENCES pg_temp.cc_phone_stations(id) ON DELETE CASCADE);
      CREATE TEMP TABLE cc_station_leases(station_id UUID REFERENCES pg_temp.cc_phone_stations(id));
    `);
    const pool = { query: client.query.bind(client), connect: async () => ({ query: client.query.bind(client), release() {} }) };
    const route = await loadRoute('app/api/admin/phones-provisioning/phones/[id]/route.js', {
      'next/server': { NextResponse: Response },
      '@/lib/postgres.mjs': { getPostgresPool: () => pool },
      '@/lib/hardphones/credentials.mjs': credentials,
      '@/lib/telephony/extensions.mjs': { telephonyTransaction },
      '@/lib/telephony/stations.mjs': { withStationMaintenance },
      '@/lib/runtime-logging.mjs': { adminRuntimeLogger: { error() {} }, runtimePayload: value => value },
      '@/lib/authz/guard': { withPermission: (_permission, handler) => async (request, context) => {
        try { return await handler(request, context, { user: { id: 'deletion-test', experimental_features: true } }); }
        catch (error) { return Response.json({ error: error.message }, { status: error.status || 500 }); }
      } },
    });
    return {
      client,
      async seed({ connectionId = 'test-connection', legacyId = null } = {}) {
        const id = randomUUID(), station = randomUUID();
        await client.query('INSERT INTO pg_temp.hp_phones VALUES ($1,$2,$3,$4,$5)', [id, '020000000001', connectionId, legacyId, { retained: true }]);
        await client.query('INSERT INTO pg_temp.hp_provisioning_events VALUES ($1,$2,$3)', [randomUUID(), id, { retained: 'event' }]);
        await client.query('INSERT INTO pg_temp.cc_phone_stations VALUES ($1,$2)', [station, id]);
        await client.query('INSERT INTO pg_temp.cc_extension_assignments VALUES ($1,$2)', [id, station]);
        return id;
      },
      async snapshot(id) {
        const queries = [
          ['phone', 'SELECT * FROM pg_temp.hp_phones WHERE id=$1'],
          ['events', 'SELECT * FROM pg_temp.hp_provisioning_events WHERE phone_id=$1'],
          ['stations', 'SELECT * FROM pg_temp.cc_phone_stations WHERE phone_id=$1'],
          ['extensions', 'SELECT a.* FROM pg_temp.cc_extension_assignments a JOIN pg_temp.cc_phone_stations s ON s.id=a.station_id WHERE s.phone_id=$1'],
        ];
        const result = {};
        for (const [key, sql] of queries) result[key] = (await client.query(sql, [id])).rows;
        return result;
      },
      remove: id => route.DELETE(new Request('http://localhost/api/phones/' + id, { method: 'DELETE' }), { params: Promise.resolve({ id }) }),
      async rejectLocalDeletion(enabled) {
        if (enabled) await client.query(`CREATE OR REPLACE FUNCTION pg_temp.reject_phone_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled local deletion failure'; END $$;
          CREATE TRIGGER reject_delete BEFORE DELETE ON pg_temp.hp_phones FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_phone_delete()`);
        else await client.query('DROP TRIGGER IF EXISTS reject_delete ON pg_temp.hp_phones');
      },
      close: () => client.end(),
    };
  } catch (error) { await client.end(); throw error; }
}
