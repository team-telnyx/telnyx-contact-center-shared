import {scopeLabels} from '@/lib/i18n/mcp-scopes.mjs';
import {sendMcpAuthorization} from '@/components/auth/McpAuthorization';
import {randomUUID} from 'node:crypto';
import {getToken} from 'next-auth/jwt';
import {getPostgresPool} from '@/lib/postgres.mjs';
import {mcpResourceConfig} from '@/lib/admin-chat/oauth-resource.mjs';
import {createInstallationIssuer,consoleAccount,consoleScopes} from '@/lib/admin-chat/issuer.mjs';

export const config={api:{bodyParser:false,externalResolver:true}};
let instance;
async function interact(provider,db,service,req,res,id) {
  const interaction=await provider.interactionDetails(req,res);
  if(interaction.uid!==id || !['login','consent'].includes(interaction.prompt.name))return res.status(403).end();
  if(req.headers.authorization || !['GET','POST'].includes(req.method))return res.status(403).end();
  const client=interaction.params.client_id;
  const registration=await provider.Client.find(client);
  if (!registration || !registration.redirectUriAllowed(interaction.params.redirect_uri)) return res.status(403).end();
  const token=await getToken({req,secret:process.env.NEXTAUTH_SECRET,secureCookie:service.origin.startsWith('https:')});
  if(!token?.id)return res.redirect(303,'/signin?mcp='+encodeURIComponent(id));
  const active=token.authTrackingSessionId && (await db.query('SELECT 1 FROM cc_user_sessions WHERE user_id=$1 AND session_token=$2 AND logout_at IS NULL',[token.id,token.authTrackingSessionId])).rowCount;
  const account=active && await consoleAccount(db,String(token.id));
  if(!account || (interaction.prompt.name==='consent' && interaction.session?.accountId!==account.id))return res.status(403).send('Sign in to Contact Center with the account authorizing this console.');
  const requested=String(interaction.params.scope||'').split(' ').filter(k=>Object.hasOwn(scopeLabels,k)&&(!k.startsWith('cc.')||account.scopes.has(k)));
  const screen = { db, origin: service.origin, account, client: new URL(interaction.params.redirect_uri).host, requested,
    login: interaction.prompt.name === 'login', redirectUri: interaction.params.redirect_uri };
  if (req.method === 'GET') return sendMcpAuthorization(res, screen);
  if(req.headers.origin!==service.origin || (req.headers['content-type']||'').split(';')[0]!=='application/x-www-form-urlencoded')return res.status(403).end();
  let body=''; for await(const part of req){body+=part;if(body.length>2048)return res.status(413).end();}
  const form=new URLSearchParams(body);
  if(form.get('decision')!=='allow')return provider.interactionFinished(req,res,{error:'access_denied'},{mergeWithLastSubmission:false});
  if(interaction.prompt.name==='login')return provider.interactionFinished(req,res,{login:{accountId:account.id}},{mergeWithLastSubmission:false});
  const selected=new Set(form.getAll('scope'));
  const scopes=requested.filter(s=>consoleScopes.includes(s)&&selected.has(s));
  if(scopes.includes('cc.diagnostics.read') && !scopes.includes('cc.config.read'))return sendMcpAuthorization(res, {...screen, selected, error:'Select configuration read access to enable diagnostics.'});
  if(!scopes.some(s=>s.endsWith('.read')))return sendMcpAuthorization(res, {...screen, selected, error:'Select at least one read permission.'});
  const grant=new provider.Grant({accountId:account.id,clientId:client});
  grant.addOIDCScope([...requested.filter(s=>!consoleScopes.includes(s)),...scopes].join(' '));
  grant.addResourceScope(service.resource,scopes.join(' '));
  const denied=String(interaction.params.scope||'').split(' ').filter(k=>consoleScopes.includes(k)&&!scopes.includes(k));
  if(denied.length){grant.rejectResourceScope(service.resource,denied.join(' '));grant.rejectOIDCScope(denied.join(' '));}
  const grantId=await grant.save();
  const tx=await db.connect();
  try{
    await tx.query('BEGIN');
    const saved = await tx.query(`UPDATE cc_mcp_oidc SET expires_at='infinity'
      WHERE model='Client' AND id=$1 AND expires_at>now()`, [client]);
    if (!saved.rowCount) throw Error('Client registration expired');
    const linked=await tx.query(`INSERT INTO cc_mcp_subjects(issuer,subject,user_id) VALUES($1,$2,$2) ON CONFLICT(issuer,subject) DO UPDATE SET subject=excluded.subject WHERE cc_mcp_subjects.user_id=excluded.user_id RETURNING user_id`,[service.issuer,account.id]);
    if(!linked.rowCount)throw Error('Identity link conflict');
    await tx.query(`INSERT INTO cc_mcp_client_grants(id,issuer,subject,client_id,user_id,scopes,native_grant) VALUES($1,$2,$3,$4,$3,$5,$6)`,[randomUUID(),service.issuer,account.id,client,scopes,grantId]);
    await tx.query('COMMIT');
  }catch(e){await tx.query('ROLLBACK');await grant.destroy();throw e;}finally{tx.release();}
  return provider.interactionFinished(req,res,{consent:{grantId}},{mergeWithLastSubmission:true});
}

export default async function handler(req,res) {
  const service=mcpResourceConfig();
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('X-Frame-Options','DENY');
  if(!service?.native)return res.status(404).end();
  const issuer=new URL(service.issuer);
  if(req.headers.host!==issuer.host)return res.status(400).end();
  const path=new URL(req.url,service.origin);
  // Next.js preserves the requested well-known URL when rewriting to this Pages API route.
  if (path.pathname === '/.well-known/oauth-authorization-server' + issuer.pathname ||
      path.pathname === '/.well-known/openid-configuration' + issuer.pathname) {
    path.pathname = issuer.pathname + '/.well-known/openid-configuration';
  }
  if(!path.pathname.startsWith(issuer.pathname+'/'))return res.status(404).end();
  const db=getPostgresPool();
  instance ||= createInstallationIssuer(db,service).catch(e=>{instance=null;throw e;});
  try{
    const provider=await instance;
    // The proxy preserves Host. Derive Koa's public scheme and host only from the configured canonical URL.
    provider.proxy=true;
    req.headers['x-forwarded-host']=issuer.host;
    req.headers['x-forwarded-proto']=issuer.protocol.slice(0,-1);
    req.baseUrl=issuer.pathname;
    req.originalUrl=path.pathname+path.search;
    req.url=path.pathname.slice(issuer.pathname.length)+path.search;
    const match=/^\/interaction\/([a-zA-Z0-9_-]+)$/.exec(path.pathname.slice(issuer.pathname.length));
    if(match){await interact(provider,db,service,req,res,match[1]);return;}
    await provider.callback()(req,res);
  }catch(e){
    if(!res.headersSent)res.status(e.statusCode===400||e.status===400?400:503).send('Contact Center authorization is unavailable or the request has expired.');
  }
}
