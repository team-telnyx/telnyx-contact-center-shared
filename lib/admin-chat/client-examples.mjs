export function clientExamples({ resource, clients, scopes }) {
  if (!resource) return {};
  const scopeList = [...scopes, 'offline_access'];
  return {
    claude: `claude mcp add --transport http --client-id ${clients.claude || '<CLIENT_ID>'} contact-center ${resource}\nclaude mcp login contact-center`,
    codex: `[mcp_servers.contact-center]\nurl = ${JSON.stringify(resource)}\n\n[mcp_servers.contact-center.oauth]\nclient_id = ${JSON.stringify(clients.codex || '<CLIENT_ID>')}\ncallback_url = "http://127.0.0.1:3507/callback"\ncallback_port = 3507`,
    login: 'codex mcp login contact-center --scopes ' + scopeList.join(','),
  };
}
