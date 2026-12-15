import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { registerClient } from '@modelcontextprotocol/sdk/client/auth.js';
import { loadRoute } from './helpers/route-harness.mjs';
import { readDotEnvPostgres } from './helpers/acd-test-db.mjs';
import { mcpResourceConfig, verifyMcpAccessToken } from '../lib/admin-chat/oauth-resource.mjs';
import { clientRegistration } from '../lib/admin-chat/client-registration.mjs';
import { scopeLabels } from '../lib/i18n/mcp-scopes.mjs';

const exampleCallback = 'https://api.client.example/api/mcp/callback';
const claude = 'https://claude.ai/api/mcp/auth_callback';
const chatgpt = 'https://chatgpt.com/connector/oauth/test';
const callback = 'https://tools.example/callback?app=cc';

test('registration restricts callbacks and discards untrusted client metadata', () => {
  const { idFactory } = clientRegistration();
  const context = (uri, extra) => ({ oidc: { body: { redirect_uris: [uri], ...extra } } });
  for (const uri of [
    null,
    'http://127.1/cb',
    'https://client.example/\u202ecb',
    'http://tools.example/cb',
    'http://localhost.example/',
    'https://*.example/cb',
    'https://tools.example/#',
    'https://user@tools.example/',
    'myapp://cb',
    'https://tools.example/\ncb',
  ]) {
    assert.throws(() => idFactory(context(uri)), { error: 'invalid_redirect_uri' });
  }
  for (const extra of [
    { grant_types: ['client_credentials'] },
    { response_types: ['token'] },
    { token_endpoint_auth_method: 'private_key_jwt' },
  ]) {
    assert.throws(() => idFactory(context(callback, extra)), { error: 'invalid_client_metadata' });
  }
  for (const uri of ['http://127.0.0.1:333/cb', 'http://[::1]:333/cb', 'http://localhost:333/cb']) {
    const ctx = context(uri, { client_id: 'cc-example', client_name: 'Example client', jwks_uri: callback });
    assert.match(idFactory(ctx), /^cc-mcp-/);
    assert.equal(ctx.oidc.body.application_type, 'native');
    for (const field of ['client_id', 'client_name', 'jwks_uri']) assert.equal(ctx.oidc.body[field], undefined);
  }
});

test('anonymous registration has a per-issuer write limit', () => {
  const { idFactory } = clientRegistration();
  const ctx = {
    oidc: { body: { redirect_uris: [callback] } },
    set(name, value) {
      assert.equal(name, 'Retry-After');
      assert.ok(Number(value) > 0);
    },
  };
  for (let count = 0; count < 60; count++) idFactory(ctx);
  assert.throws(() => idFactory(ctx), { status: 429 });
});

// All writes are confined to temporary tables in a single PostgreSQL session.
async function database(t) {
  const db = new pg.Pool({
    ...readDotEnvPostgres(),
    options: '-c search_path=pg_temp',
    max: 1,
    connectionTimeoutMillis: 2500,
  });
  t.after(() => db.end());
  await db.query(`
    CREATE TEMP TABLE users(id text PRIMARY KEY, username text, roles text[], agent_groups text[], ui_locale text, active boolean);
    INSERT INTO users VALUES ('u','user','{agent}','{}','en-US',true);
    CREATE TEMP TABLE cc_user_sessions (user_id text,session_token text,logout_at timestamptz);
    INSERT INTO cc_user_sessions VALUES ('u','session',NULL);
    CREATE TEMP TABLE cc_roles (id text,name text,description text,is_system boolean,origin text,permissions text[],scopes jsonb,updated_at timestamptz);
    INSERT INTO cc_roles(id, permissions) VALUES ('agent','{screen:agent.ai-copilot,copilot:use,agent:self}');`);
  const schema = await readFile(new URL('../lib/postgres-schema.mjs', import.meta.url), 'utf8');
  for (const table of ['cc_mcp_subjects', 'cc_mcp_client_grants', 'cc_mcp_issuer_keys', 'cc_mcp_oidc']) {
    const start = schema.indexOf('CREATE TABLE IF NOT EXISTS ' + table + ' (');
    assert.ok(start >= 0);
    const end = schema.slice(start).search(/\)(?:;|`)/);
    await db.query(schema.slice(start, start + end + 1).replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE'));
  }
  await db.query('ALTER TABLE cc_mcp_client_grants ADD COLUMN native_grant text');
  return db;
}

test('all MCP clients use dynamic registration, consent and PKCE', async (t) => {
  process.env.AUTHZ_BUS = 'off';
  process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  const issuer = await import('../lib/admin-chat/issuer.mjs');
  const db = await database(t).catch((error) => {
    if (process.env.ACD_TEST_ALLOW_DB_SKIP === 'true' && ['ECONNREFUSED', 'ENOENT'].includes(error.code)) return null;
    throw error;
  });
  if (!db) return t.skip('PostgreSQL unavailable');
  const service = mcpResourceConfig({ APP_BASE_URL: 'https://cc.example' });
  const { default: handler } = await loadRoute('pages/api/mcp-identity/[[...path]].js', {
    '@/lib/admin-chat/oauth-resource.mjs': { mcpResourceConfig: () => service },
    '@/lib/postgres.mjs': { getPostgresPool: () => db },
    '@/lib/admin-chat/issuer.mjs': issuer,
    'node:crypto': { randomUUID },
    'next-auth/jwt': { getToken: async () => ({ id: 'u', authTrackingSessionId: 'session' }) },
    '@/lib/i18n/mcp-scopes.mjs': { scopeLabels },
    '@/components/auth/McpAuthorization': {
      sendMcpAuthorization: (res, { client, requested }) => res.end(JSON.stringify({ client, requested })),
    },
  });
  const server = createServer((req, res) => {
    req.headers.host = 'cc.example';
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.send = res.end;
    handler(req, res);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const cookies = new Map();
  async function request(url, body, json = false) {
    assert.ok(url.startsWith(service.origin + '/'));
    const res = await fetch(url.replace(service.origin, 'http://127.0.0.1:' + server.address().port), {
      redirect: 'manual',
      method: body ? 'POST' : 'GET',
      headers: {
        cookie: Array.from(cookies, ([k, v]) => k + '=' + v).join('; '),
        ...(url.includes('/interaction/') && { origin: service.origin }),
        ...(body && { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' }),
      },
      body: body && (json ? JSON.stringify(body) : new URLSearchParams(body)),
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [key, value] = cookie.split(';')[0].split('=');
      if (value) cookies.set(key, value);
      else cookies.delete(key);
    }
    return res;
  }
  const metadata = await (
    await request(service.origin + '/.well-known/oauth-authorization-server/api/mcp-identity')
  ).json();
  assert.equal(metadata.registration_endpoint, service.issuer + '/register');
  const register = (uri, method = 'none') =>
    request(
      metadata.registration_endpoint,
      {
        client_name: 'Claude Desktop',
        client_id: 'cc-claude-desktop',
        redirect_uris: [uri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: method,
      },
      true,
    );
  assert.equal((await register('http://tools.example/callback')).status, 400);
  const client = await registerClient(service.issuer, {
    metadata,
    clientMetadata: {
      client_name: 'Claude Desktop',
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
      response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
    },
    fetchFn: (url, init) => request(String(url), JSON.parse(init.body), true),
  });
  assert.match(client.client_id, /^cc-mcp-/);
  assert.equal(client.client_name, undefined);
  assert.equal(client.client_secret, undefined);
  assert.equal(client.registration_access_token, undefined);
  const exampleClient = await (await register(exampleCallback)).json();
  const claudeClient = await (await register(claude)).json();
  const confidential = await (await register(chatgpt, 'client_secret_post')).json();
  const ids = [client, exampleClient, claudeClient, confidential].map((c) => c.client_id);
  for (const id of ids) assert.match(id, /^cc-mcp-/);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(confidential.client_secret);
  const saved = await db.query("SELECT data,expires_at FROM cc_mcp_oidc WHERE model='Client' AND id=$1", [
    confidential.client_id,
  ]);
  assert.ok(saved.rows[0].expires_at instanceof Date);
  assert.ok(!JSON.stringify(saved.rows[0]).includes(confidential.client_secret));
  const verifier = randomBytes(32).toString('base64url');
  function auth(id, uri, extra) {
    return request(
      metadata.authorization_endpoint +
        '?' +
        new URLSearchParams({
          response_type: 'code',
          client_id: id,
          redirect_uri: uri,
          state: 'example',
          scope: 'openid offline_access ' + issuer.consoleScopes.join(' '),
          resource: service.resource,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
          ...extra,
        }),
    );
  }
  for (const [id, uri] of [
    [claudeClient.client_id, exampleCallback],
    [exampleClient.client_id, callback],
    [client.client_id, callback + '2'],
  ]) {
    const result = await auth(id, uri);
    assert.equal(result.status, 400);
    assert.equal(result.headers.get('location'), null);
    assert.equal((await result.json()).error, 'invalid_redirect_uri');
  }
  for (const [id, uri] of [
    ['cc-claude-desktop', claude],
    ['cc-example', exampleCallback],
    ['cc-chatgpt', chatgpt],
    ['cc-claude', 'http://localhost:3000/callback'],
    ['cc-codex', 'http://127.0.0.1:3507/callback'],
  ]) {
    const rejected = await auth(id, uri);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers.get('location'), null);
    assert.equal((await rejected.json()).error, 'invalid_client');
  }
  const local = await (await register('http://127.0.0.1:3000/result')).json();
  assert.equal((await auth(local.client_id, 'http://127.0.0.1:5555/result')).status, 303);
  assert.equal((await auth(local.client_id, 'http://127.0.0.1:5555/other')).status, 400);
  const noPkce = await auth(client.client_id, callback, { code_challenge: '', code_challenge_method: '' });
  assert.match(noPkce.headers.get('location') || (await noPkce.text()), /invalid_request/);
  for (const [entry, uri] of [
    [exampleClient, exampleCallback],
    [claudeClient, claude],
    [client, callback],
    [confidential, chatgpt],
    [local, 'http://127.0.0.1:5555/result'],
  ]) {
    cookies.clear();
    const id = entry.client_id;
    let response = await auth(
      id,
      uri,
      entry === client ? { scope: 'cc.help.read cc.self.read' } : entry === confidential ? { prompt: 'consent' } : {},
    );
    for (let step = 0; step < 2; step++) {
      const interaction = response.headers.get('location');
      assert.ok(interaction?.startsWith(service.issuer + '/interaction/'), await response.text());
      const screen = await (await request(interaction)).json();
      assert.equal(screen.client, new URL(uri).host);
      assert.ok(!screen.requested.includes('cc.admin.read'));
      const finish = await request(interaction, { decision: 'allow', scope: 'cc.help.read' });
      response = await request(finish.headers.get('location'));
    }
    const redirect = new URL(response.headers.get('location'));
    assert.equal(redirect.origin, new URL(uri).origin);
    assert.equal(redirect.searchParams.get('state'), 'example');
    const code = redirect.searchParams.get('code');
    assert.ok(code, redirect.searchParams.get('error'));
    const result = await request(metadata.token_endpoint, {
      client_id: id,
      code,
      redirect_uri: uri,
      code_verifier: verifier,
      resource: service.resource,
      grant_type: 'authorization_code',
      ...(entry.client_secret && { client_secret: entry.client_secret }),
    });
    const tokens = await result.json();
    assert.equal(result.status, 200, tokens.error_description);
    const grant = await verifyMcpAccessToken(tokens.access_token, {
      ...service,
      jwks: new URL('/api/mcp-identity/jwks', 'http://127.0.0.1:' + server.address().port),
    });
    assert.equal(grant.clientId, id);
    assert.deepEqual([...grant.scopes], ['cc.help.read']);
    assert.ok(grant.nativeGrant);
    if (entry === confidential) {
      assert.ok(tokens.refresh_token);
      const refreshed = await request(metadata.token_endpoint, {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: id,
        client_secret: entry.client_secret,
        resource: service.resource,
      });
      assert.equal(refreshed.status, 200);
    }
    const active = await db.query("SELECT expires_at FROM cc_mcp_oidc WHERE model='Client' AND id=$1", [id]);
    assert.equal(active.rows[0].expires_at, Infinity);
  }
});
