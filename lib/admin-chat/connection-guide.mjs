import { mcpResourceConfig } from './oauth-resource.mjs';
import { workspaceScopes } from './delegated-scopes.mjs';

export const guidePath = '/help/connect-mcp';
export const claudeDesktopClient = {
  client_id: 'cc-claude-desktop',
  client_name: 'Claude Desktop',
  application_type: 'web',
  redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  token_endpoint_auth_method: 'none',
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
};

export function chatgptClient(env = process.env) {
  const uri = env.MCP_CHATGPT_REDIRECT_URI?.trim(),
    secret = env.MCP_CHATGPT_CLIENT_SECRET;
  const method = env.MCP_CHATGPT_TOKEN_AUTH_METHOD || 'client_secret_post';
  if (!uri || !secret || secret.length < 32 || !['client_secret_post', 'client_secret_basic'].includes(method))
    return null;
  if (uri.endsWith('/.') || uri.endsWith('/..')) return null;
  if (!/^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9._~-]+)$/.test(uri))
    return null;
  return {
    client_id: 'cc-chatgpt',
    client_name: 'ChatGPT',
    application_type: 'web',
    redirect_uris: [uri],
    client_secret: secret,
    token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

export function connectionGuide(authz) {
  const service = mcpResourceConfig();
  const base = process.env.APP_BASE_URL || process.env.NEXTAUTH_URL;
  const resource = service?.resource || (base ? new URL('/api/mcp', base).href : null);
  const externalId = (key) => {
    const value = process.env[key]?.trim();
    return /^[a-zA-Z0-9._-]+$/.test(value || '') ? value : null;
  };
  return {
    enabled: Boolean(service),
    resource,
    issuer: service?.issuer || null,
    native: service?.native === true,
    claudeDesktopRedirectUri: claudeDesktopClient.redirect_uris[0],
    clients: {
      codex: service?.native ? 'cc-codex' : externalId('MCP_CODEX_CLIENT_ID'),
      claude: service?.native ? 'cc-claude' : externalId('MCP_CLAUDE_CLIENT_ID'),
      claudeDesktop: service?.native ? claudeDesktopClient.client_id : externalId('MCP_CLAUDE_DESKTOP_CLIENT_ID'),
      chatgpt: service?.native ? (chatgptClient() ? 'cc-chatgpt' : null) : externalId('MCP_CHATGPT_CLIENT_ID'),
    },
    scopes: workspaceScopes(authz.can, authz.workspace),
    workspace: authz.workspace,
    documentation: guidePath,
  };
}
