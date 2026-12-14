import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionGuide } from '../lib/admin-chat/connection-guide.mjs';
import { scopeLabels } from '../lib/i18n/mcp-scopes.mjs';

const origin = 'https://cc.example.com';
const agent = {
  workspace: 'agent',
  can: (key) => ['screen:agent.ai-copilot', 'copilot:use', 'agent:self'].includes(key),
};

test('one connection guide shows only installation settings and personal permissions', () => {
  const guide = connectionGuide(agent, {
    APP_BASE_URL: origin,
    MCP_CHATGPT_CLIENT_SECRET: 's'.repeat(48),
    MCP_CHATGPT_REDIRECT_URI: 'https://chatgpt.com/connector/oauth/test',
  });
  assert.deepEqual(guide, {
    enabled: true,
    resource: origin + '/api/mcp',
    issuer: origin + '/api/mcp-identity',
    registrationEndpoint: origin + '/api/mcp-identity/register',
    scopes: ['cc.help.read', 'cc.self.read'],
    workspace: 'agent',
    documentation: '/help/connect-mcp',
  });
  for (const workspace of ['agent', 'supervisor', 'admin']) {
    const { scopes } = connectionGuide({ workspace, can: () => true }, { NEXTAUTH_URL: origin });
    assert.ok(scopes.length);
    for (const scope of scopes) assert.ok(scopeLabels[scope], scope);
  }
});

test('external issuers do not advertise built-in registration or app-specific settings', () => {
  const guide = connectionGuide(agent, {
    APP_BASE_URL: origin,
    MCP_OAUTH_ISSUER: 'https://id.example.com',
    MCP_OAUTH_JWKS_URL: 'https://id.example.com/keys',
    MCP_CLAUDE_CLIENT_ID: 'legacy',
  });
  assert.equal(guide.resource, origin + '/api/mcp');
  assert.equal(guide.issuer, 'https://id.example.com');
  assert.equal(guide.registrationEndpoint, null);
  assert.ok(!('clients' in guide));
});

test('incomplete installations do not offer a connection URL or registration', () => {
  for (const env of [{}, { APP_BASE_URL: origin, MCP_OAUTH_ISSUER: 'https://id.example.com' }]) {
    const guide = connectionGuide(agent, env);
    assert.equal(guide.enabled, false);
    assert.equal(guide.resource, null);
    assert.equal(guide.registrationEndpoint, null);
  }
});
