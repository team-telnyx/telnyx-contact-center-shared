import {Secret,TOTP} from 'otpauth';
import {encryptSecret,decryptSecret} from '../secrets.js';
import {mcpResourceConfig} from './oauth-resource.mjs';
const denied=()=>Object.assign(Error('Identity verification failed'),{status:403});

export function useLocalFactor() {
  return !process.env.MCP_STEPUP_CLIENT_ID || (!process.env.MCP_STEPUP_ISSUER && mcpResourceConfig()?.native === true);
}
export async function factorStatus(db,actor){
  const row=(await db.query('SELECT enrolled FROM cc_mcp_authenticators WHERE actor=$1',[actor])).rows[0];
  return {mode:'authenticator',enrolled:row?.enrolled===true};
}
export async function verifyLocalFactor(db,user,id,digest,input,checkPassword) {
  const tx=await db.connect();
  let finished=false;
  try {
    await tx.query('BEGIN');
    const op=(await tx.query("SELECT digest FROM cc_mcp_operations WHERE id=$1 AND actor=$2 AND status='pending' AND expires_at>now() FOR UPDATE",[id,user.id])).rows[0];
    if(!op || op.digest!==digest)throw denied();
    await tx.query('INSERT INTO cc_mcp_authenticators(actor) VALUES($1) ON CONFLICT DO NOTHING',[user.id]);
    // Count failed attempts across every replica and every proposal, including setup.
    const row=(await tx.query(`UPDATE cc_mcp_authenticators SET
      attempts=CASE WHEN attempt_window<now()-interval '5 minutes' THEN 1 ELSE attempts+1 END,
      attempt_window=CASE WHEN attempt_window<now()-interval '5 minutes' THEN now() ELSE attempt_window END
      WHERE actor=$1 RETURNING *`,[user.id])).rows[0];
    async function fail(status=403){await tx.query('COMMIT');finished=true;throw Object.assign(denied(),{status});}
    if(row.attempts>6)await fail(429);
    if(input.action==='enroll'){
      if(row.enrolled || !await checkPassword(user,input.password))await fail();
      const secret=new Secret({size:20});
      await tx.query("UPDATE cc_mcp_authenticators SET secret=$2,setup_expires=now()+interval '10 minutes' WHERE actor=$1",[user.id,encryptSecret(secret.base32)]);
      await tx.query('COMMIT');finished=true;return {setupKey:secret.base32};
    }
    if(!row.secret || (!row.enrolled && new Date(row.setup_expires)<=new Date()))await fail();
    const totp=new TOTP({secret:Secret.fromBase32(decryptSecret(row.secret)),digits:6,period:30,algorithm:'SHA1'});
    const timestamp=Date.now(),delta=totp.validate({token:input.code,timestamp,window:1}),counter=Math.floor(timestamp/30000)+delta;
    if(delta===null || (row.last_counter!==null && counter<=Number(row.last_counter)))await fail();
    await tx.query('UPDATE cc_mcp_authenticators SET enrolled=true,setup_expires=NULL,last_counter=$2,attempts=0 WHERE actor=$1',[user.id,counter]);
    await tx.query('UPDATE cc_mcp_operations SET mfa_at=now() WHERE id=$1 AND digest=$2',[id,digest]);
    await tx.query('COMMIT');finished=true;return {verified:true};
  }finally{if(!finished)await tx.query('ROLLBACK');tx.release();}
}
