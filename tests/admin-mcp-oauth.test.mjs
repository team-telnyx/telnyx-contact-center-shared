import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { mcpResourceConfig, verifyMcpAccessToken } from '../lib/admin-chat/oauth-resource.mjs';
import { loadRoute } from './helpers/route-harness.mjs';

test('MCP uses the installation issuer by default and requires a complete external override', () => {
  const origin = 'https://cc.example';
  const nativeIssuer = origin + '/api/mcp-identity';
  const config = mcpResourceConfig({ APP_BASE_URL: origin, NEXTAUTH_URL: 'https://other.example' });
  assert.equal(config.native, true);
  assert.equal(config.issuer, nativeIssuer);
  assert.equal(config.jwks.href, nativeIssuer + '/jwks');
  assert.equal(config.resource, origin + '/api/mcp');
  assert.equal(config.metadata, origin + '/.well-known/oauth-protected-resource/api/mcp');
  assert.deepEqual(mcpResourceConfig({ NEXTAUTH_URL: origin }), config);
  assert.equal(mcpResourceConfig({}), null);

  const issuer = 'https://id.example';
  const jwks = issuer + '/keys';
  assert.equal(mcpResourceConfig({ APP_BASE_URL: origin, MCP_OAUTH_ISSUER: issuer }), null);
  assert.equal(mcpResourceConfig({ APP_BASE_URL: origin, MCP_OAUTH_JWKS_URL: jwks }), null);
  const external = mcpResourceConfig({ APP_BASE_URL: origin, MCP_OAUTH_ISSUER: issuer, MCP_OAUTH_JWKS_URL: jwks });
  assert.ok(!external.native);
  assert.equal(external.issuer, issuer);
  assert.equal(external.jwks.href, jwks);
  assert.equal(external.resource, config.resource);
});

test('both public issuer discovery URLs reach the built-in provider after a Next.js rewrite', async () => {
  const service = mcpResourceConfig({ APP_BASE_URL: 'https://cc.example' });
  const paths = [];
  const { default: handler } = await loadRoute('pages/api/mcp-identity/[[...path]].js', {
    '@/lib/admin-chat/oauth-resource.mjs': { mcpResourceConfig: () => service },
    '@/lib/postgres.mjs': { getPostgresPool: () => ({}) },
    '@/lib/admin-chat/issuer.mjs': {
      createInstallationIssuer: async () => ({ callback: () => req => paths.push(req.url) }),
    },
  });
  for (const kind of ['oauth-authorization-server', 'openid-configuration']) {
    await handler({ url: '/.well-known/' + kind + '/api/mcp-identity', headers: { host: 'cc.example' } }, { setHeader() {} });
  }
  assert.deepEqual(paths, ['/.well-known/openid-configuration', '/.well-known/openid-configuration']);
});

test('external MCP authenticates signed access tokens bound to its exact resource', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'ES256', use: 'sig' };
  const host = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise((resolve, reject) => host.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        host.close(resolve);
        host.closeAllConnections();
      }),
  );
  const config = {
    issuer: 'https://issuer.example',
    resource: 'https://cc.example/api/mcp',
    jwks: new URL('http://127.0.0.1:' + host.address().port + '/keys'),
  };
  async function mint({ issuer = config.issuer, aud = config.resource, typ = 'at+jwt', expires = '2m' } = {}) {
    return new SignJWT({ client_id: 'console', scope: 'cc.admin.read' })
      .setProtectedHeader({ alg: 'ES256', typ, kid: 'test-key' })
      .setSubject('local-subject')
      .setIssuer(issuer)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime(expires)
      .sign(privateKey);
  }
  const grant = await verifyMcpAccessToken(await mint(), config);
  assert.equal(grant.subject, 'local-subject');
  assert.deepEqual([...grant.scopes], ['cc.admin.read']);
  for (const claims of [
    { issuer: 'https://other.example' },
    { aud: 'https://cc.example/' },
    { typ: 'JWT' },
    { expires: '-1m' },
  ]) {
    const token = await mint(claims);
    await assert.rejects(verifyMcpAccessToken(token, config));
  }
});
