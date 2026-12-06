import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { prepareAcdTestPool, seedAgent } from "./helpers/acd-test-db.mjs";
import { ensureStationSchema } from "../lib/telephony/stations-schema.mjs";
import { deleteUser, releaseDeletedUserCredentials } from "../lib/users/delete-user.mjs";

let db;
before(async () => {
  db = await prepareAcdTestPool("cc_admin_user_delete_test");
  await db.query(`DROP TABLE IF EXISTS cc_webrtc_takeovers, cc_station_leases, cc_voice_login_choices,
    cc_extension_assignments, cc_phone_stations, hp_phones, secrets CASCADE;
    CREATE TABLE hp_phones (id UUID PRIMARY KEY, telnyx_connection_id TEXT, telnyx_credential_id TEXT);
    CREATE TABLE secrets (created_by TEXT REFERENCES users(id));
    TRUNCATE cc_user_credential_releases`);
  await ensureStationSchema(db);
});
after(() => db?.end());

test("delete removes registered devices, preserves secrets and retries only personal credentials", async () => {
  const id = randomUUID();
  await seedAgent(db, id, { credentialsId: "shared-station" });
  const endpoint = randomUUID();
  await db.query(`INSERT INTO cc_voice_endpoints(id,agent_id,auth_session_id,device_id,kind,label,secret_hash,credential_id)
    VALUES ($1,$2,'login','device','web','Browser','hash','personal')`, [endpoint,id]);
  await db.query("INSERT INTO cc_agent_voice_preferences(agent_id,endpoint_id) VALUES ($1,$2)", [id,endpoint]);
  await db.query("INSERT INTO cc_phone_stations(name,kind,shared,connection_id) VALUES ('Shared station','sip',true,'shared-station')");
  await db.query("INSERT INTO secrets(created_by) VALUES ($1)", [id]);

  const queued = await deleteUser(db, id);
  assert.deepEqual(queued, [{ credential_id: "personal" }]);
  assert.equal((await db.query("SELECT id FROM users WHERE id=$1", [id])).rowCount, 0);
  assert.equal((await db.query("SELECT id FROM cc_voice_endpoints WHERE id=$1", [endpoint])).rowCount, 0);
  assert.equal((await db.query("SELECT created_by FROM secrets")).rows[0].created_by, null);
  assert.equal((await db.query("SELECT 1 FROM cc_phone_stations WHERE connection_id='shared-station'")).rowCount, 1);
  await releaseDeletedUserCredentials(db, async () => false, queued);
  assert.equal((await db.query("SELECT 1 FROM cc_user_credential_releases")).rowCount, 1);
  await db.query("UPDATE cc_user_credential_releases SET retry_at=now()");
  const released = [];
  await Promise.all([1,2].map(() => releaseDeletedUserCredentials(db, async credential => {
    released.push(credential);
    return true;
  })));
  assert.deepEqual(released, ["personal"]);
  assert.equal((await db.query("SELECT 1 FROM cc_user_credential_releases")).rowCount, 0);
});

test("protected and missing accounts roll back without queuing a credential", async () => {
  const owner = randomUUID();
  await seedAgent(db, owner);
  await db.query("UPDATE users SET roles=ARRAY['owner','admin'] WHERE id=$1", [owner]);
  await assert.rejects(deleteUser(db, owner), { status: 400 });
  await assert.rejects(deleteUser(db, randomUUID()), { status: 404 });
  assert.equal((await db.query("SELECT id FROM users WHERE id=$1", [owner])).rowCount, 1);
  assert.equal((await db.query("SELECT 1 FROM cc_user_credential_releases")).rowCount, 0);
});
