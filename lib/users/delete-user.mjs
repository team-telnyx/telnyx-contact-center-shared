import { removeAgentRuntimeState } from "../acd/agent-state.mjs";
import { stationTransaction } from "../telephony/stations.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });

export async function deleteUser(pool, id) {
  return stationTransaction(pool, async () => [id], db => deleteUserInTransaction(db,id));
}

export async function deleteUserInTransaction(db,id) {
    const target = (await db.query("SELECT roles FROM users WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!target) throw fail(404, "Not found");
    if (target.roles?.some(role => role.toLowerCase() === "owner")) {
      throw fail(400, "Owner accounts cannot be deleted");
    }

    // Keep personal credentials available for the worker to revoke after commit.
    // A station's SIP identity can also have been copied onto the user's row.
    const queued = await db.query(`INSERT INTO cc_user_credential_releases (credential_id)
      SELECT DISTINCT credential_id FROM (
        SELECT credential_id FROM cc_voice_endpoints WHERE agent_id=$1 AND credential_owned
        UNION SELECT credential_id FROM cc_webrtc_takeovers WHERE agent_id=$1 AND committed_at IS NULL
        UNION SELECT telephony_credentials_id FROM users WHERE id=$1
      ) owned
      WHERE credential_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM cc_voice_endpoints e WHERE e.credential_id=owned.credential_id
          AND (e.agent_id<>$1 OR NOT e.credential_owned))
        AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id<>$1 AND u.telephony_credentials_id=owned.credential_id)
        AND NOT EXISTS (SELECT 1 FROM cc_phone_stations s WHERE s.connection_id=owned.credential_id)
        AND NOT EXISTS (SELECT 1 FROM hp_phones p WHERE owned.credential_id IN (p.telnyx_connection_id,p.telnyx_credential_id))
      ON CONFLICT DO NOTHING RETURNING credential_id`, [id]);

    await db.query("DELETE FROM cc_agent_voice_preferences WHERE agent_id=$1", [id]);
    await db.query("DELETE FROM cc_voice_endpoints WHERE agent_id=$1", [id]);
    await db.query("DELETE FROM cc_station_leases WHERE agent_id=$1", [id]);
    await db.query("DELETE FROM cc_phone_stations WHERE owner_id=$1 AND kind='webrtc'", [id]);
    await db.query("DELETE FROM cc_mobile_devices WHERE user_id=$1", [id]);
    await removeAgentRuntimeState(db, id);
    await db.query("DELETE FROM cc_email_drafts WHERE agent_id=$1", [id]);
    await db.query("DELETE FROM cc_email_compose_requests WHERE agent_id=$1", [id]);
    await db.query("UPDATE secrets SET created_by=NULL WHERE created_by=$1", [id]);
    await db.query("DELETE FROM users WHERE id=$1", [id]);
    return queued.rows;
}

// Multiple workers may sweep concurrently. A confirmed provider 404 is also success.
export async function releaseDeletedUserCredentials(pool, release, queued) {
  const pending = queued ?? (await pool.query(`SELECT credential_id FROM cc_user_credential_releases
    WHERE retry_at<=now() ORDER BY retry_at LIMIT 50`)).rows;
  for (const { credential_id } of pending) {
    const claimed = await pool.query(`UPDATE cc_user_credential_releases SET retry_at=now()+interval '5 minutes'
      WHERE credential_id=$1 AND retry_at<=now()`, [credential_id]);
    if (claimed.rowCount && await release(credential_id)) {
      await pool.query("DELETE FROM cc_user_credential_releases WHERE credential_id=$1", [credential_id]);
    }
  }
}
