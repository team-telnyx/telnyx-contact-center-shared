import { createRemoteJWKSet, jwtVerify } from 'jose';

export const readScope = 'cc.admin.read';
export const proposeScope = 'cc.admin.propose';
export const configRead = 'cc.config.read';
export const configPropose = 'cc.config.propose';
export const providerManage = 'cc.provider.manage';
const metadataPath = '/.well-known/oauth-protected-resource/api/mcp';
let keysUrl, keys;

function configuredUrl(value) {
  const url = new URL(value);
  const loopback = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('Invalid MCP service URL');
  return url;
}

export function mcpResourceConfig(env = process.env) {
  const base = env.APP_BASE_URL || env.NEXTAUTH_URL;
  const issuer = env.MCP_OAUTH_ISSUER;
  const jwksUrl = env.MCP_OAUTH_JWKS_URL;
  if (!base || Boolean(issuer) !== Boolean(jwksUrl)) return null;

  const origin = configuredUrl(base).origin;
  const service = { origin, resource: origin + '/api/mcp', metadata: origin + metadataPath };
  if (issuer) {
    configuredUrl(issuer);
    return { ...service, issuer, jwks: configuredUrl(jwksUrl) };
  }
  const nativeIssuer = origin + '/api/mcp-identity';
  return { ...service, native: true, issuer: nativeIssuer, jwks: new URL(nativeIssuer + '/jwks') };
}

export async function verifyMcpAccessToken(token, config) {
  if (keysUrl !== config.jwks.href) {
    keys = createRemoteJWKSet(config.jwks, { timeoutDuration: 4000 });
    keysUrl = config.jwks.href;
  }
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ['RS256', 'ES256', 'PS256'],
    issuer: config.issuer,
    audience: config.resource,
    typ: 'at+jwt',
    requiredClaims: ['sub', 'iat', 'exp', 'client_id'],
    clockTolerance: 5,
  });
  if (typeof payload.sub !== 'string' || !payload.sub || typeof payload.client_id !== 'string' || !payload.client_id) {
    throw Error('Invalid access token');
  }
  return {
    issuer: config.issuer,
    subject: payload.sub,
    clientId: payload.client_id,
    native: Boolean(config.native),
    nativeGrant: config.native ? payload.cc_grant : null,
    expiresAt: payload.exp,
    scopes: new Set(String(payload.scope || '').split(' ')),
  };
}
