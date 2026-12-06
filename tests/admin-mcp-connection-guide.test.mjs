import assert from 'node:assert/strict';
import test from 'node:test';
import { chatgptClient, claudeDesktopClient, connectionGuide } from '../lib/admin-chat/connection-guide.mjs';
import { clientExamples } from '../lib/admin-chat/client-examples.mjs';

test('a confidential ChatGPT client requires an exact callback and server-side secret', () => {
  const secret = 'a'.repeat(48);
  for (const uri of [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/ab-1',
  ]) {
    const env = { MCP_CHATGPT_REDIRECT_URI: uri, MCP_CHATGPT_CLIENT_SECRET: secret };
    assert.deepEqual(chatgptClient(env).redirect_uris, [uri]);
    assert.equal(
      chatgptClient({ ...env, MCP_CHATGPT_TOKEN_AUTH_METHOD: 'client_secret_basic' }).token_endpoint_auth_method,
      'client_secret_basic',
    );
    assert.equal(chatgptClient({ ...env, MCP_CHATGPT_CLIENT_SECRET: 'short' }), null);
    assert.equal(chatgptClient({ ...env, MCP_CHATGPT_TOKEN_AUTH_METHOD: 'none' }), null);
  }
  for (const uri of [
    'https://chatgpt.com.example/connector/oauth/one',
    'http://chatgpt.com/connector/oauth/one',
    'https://chatgpt.com/connector/oauth/..',
    'https://chatgpt.com/connector/oauth/%2f',
    'https://chatgpt.com/connector/oauth/id?extra=1',
  ]) {
    assert.equal(chatgptClient({ MCP_CHATGPT_REDIRECT_URI: uri, MCP_CHATGPT_CLIENT_SECRET: secret }), null);
  }
});

test('connection guidance shows the installation URL and personal permissions but cannot disclose client secrets', (t) => {
  const env = {
    MCP_OAUTH_ISSUER: '',
    MCP_OAUTH_JWKS_URL: '',
    APP_BASE_URL: 'https://cc.example.com',
    MCP_CHATGPT_CLIENT_SECRET: 'x'.repeat(48),
    MCP_CHATGPT_REDIRECT_URI: 'https://chatgpt.com/connector/oauth/test',
  };
  for (const [k, v] of Object.entries(env)) {
    const prev = process.env[k];
    process.env[k] = v;
    t.after(() => {
      if (prev === undefined) delete process.env[k];
      else process.env[k] = prev;
    });
  }
  const permissions = new Set(['screen:agent.ai-copilot', 'copilot:use', 'agent:self']);
  const guide = connectionGuide({ workspace: 'agent', can: (p) => permissions.has(p) });
  assert.equal(guide.resource, 'https://cc.example.com/api/mcp');
  assert.equal(guide.clients.claudeDesktop, 'cc-claude-desktop');
  assert.equal(guide.clients.claude, 'cc-claude');
  assert.equal(guide.claudeDesktopRedirectUri, 'https://claude.ai/api/mcp/auth_callback');
  assert.deepEqual(claudeDesktopClient.redirect_uris, [guide.claudeDesktopRedirectUri]);
  assert.equal(claudeDesktopClient.token_endpoint_auth_method, 'none');
  assert.equal(guide.clients.chatgpt, 'cc-chatgpt');
  assert.deepEqual(guide.scopes, ['cc.help.read', 'cc.self.read']);
  assert(!JSON.stringify(guide).includes(env.MCP_CHATGPT_CLIENT_SECRET));
  const examples = clientExamples(guide);
  assert.match(examples.codex, /client_id = "cc-codex"/);
  assert.match(examples.claude, /--client-id cc-claude/);
  assert.equal(examples.login, 'codex mcp login contact-center --scopes cc.help.read,cc.self.read,offline_access');
});

test('external issuers can advertise distinct Claude Desktop and Claude Code registrations', (t) => {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = {
    ...previous, APP_BASE_URL: 'https://cc.example.com',
    MCP_OAUTH_ISSUER: 'https://id.example.com', MCP_OAUTH_JWKS_URL: 'https://id.example.com/keys',
    MCP_CLAUDE_CLIENT_ID: 'terminal-client', MCP_CLAUDE_DESKTOP_CLIENT_ID: '',
  };
  const user = { workspace: 'agent', can: () => false };
  assert.equal(connectionGuide(user).clients.claudeDesktop, null);
  process.env.MCP_CLAUDE_DESKTOP_CLIENT_ID = 'desktop-client';
  const guide = connectionGuide(user);
  assert.equal(guide.clients.claudeDesktop, 'desktop-client');
  assert.equal(guide.clients.claude, 'terminal-client');
  assert.equal(guide.native, false);
});
