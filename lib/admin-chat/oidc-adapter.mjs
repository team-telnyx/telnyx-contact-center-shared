import { encryptSecret, decryptSecret } from '../secrets.js';
import { errors } from 'oidc-provider';

export function postgresOidcAdapter(db) {
  return class OidcRecord {
    constructor(model) { this.model = model; }

    async upsert(id, data, expiresIn) {
      if (this.model === 'Client') {
        // Only a completed user consent makes the registration persistent.
        expiresIn = 86400;
        if (data.client_secret) data = {...data, client_secret: encryptSecret(data.client_secret)};
      }
      await db.query(`INSERT INTO cc_mcp_oidc(model,id,data,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 second')
        ON CONFLICT(model,id) DO UPDATE SET data=excluded.data,expires_at=excluded.expires_at`,
        [this.model,id,data,expiresIn]);
    }

    async lookup(column, value) {
      const row = (await db.query(`SELECT data,extract(epoch FROM consumed_at)::bigint AS consumed
        FROM cc_mcp_oidc WHERE model=$1 AND ${column}=$2 AND expires_at>now() LIMIT 1`, [this.model,value])).rows[0];
      if (this.model === 'Client' && row?.data.client_secret)
        return {...row.data, client_secret: decryptSecret(row.data.client_secret)};
      if (row) return row.consumed ? {...row.data, consumed:Number(row.consumed)} : row.data;
    }

    find(id) { return this.lookup('id',id); }
    findByUid(uid) { return this.lookup("data->>'uid'",uid); }
    findByUserCode(code) { return this.lookup("data->>'userCode'",code); }

    async consume(id) {
      const result = await db.query('UPDATE cc_mcp_oidc SET consumed_at=now() WHERE model=$1 AND id=$2 AND consumed_at IS NULL AND expires_at>now()', [this.model,id]);
      if (!result.rowCount) throw new errors.InvalidGrant('grant already consumed or expired');
    }

    async destroy(id) {
      await db.query('DELETE FROM cc_mcp_oidc WHERE model=$1 AND id=$2',[this.model,id]);
    }

    async revokeByGrantId(id) {
      await db.query(`WITH revoked AS (
        UPDATE cc_mcp_client_grants SET revoked_at=COALESCE(revoked_at,now()) WHERE native_grant=$1
      ) DELETE FROM cc_mcp_oidc WHERE data->>'grantId'=$1 OR (model='Grant' AND id=$1)`,[id]);
    }
  };
}
