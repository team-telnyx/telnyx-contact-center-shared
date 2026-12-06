import { mcpResourceConfig, proposeScope, readScope, configRead, configPropose, providerManage } from '@/lib/admin-chat/oauth-resource.mjs';

export const dynamic = 'force-dynamic';
export function GET() {
  const config = mcpResourceConfig();
  if (!config) return new Response(null, { status: 404 });
  return Response.json(
    {
      resource: config.resource,
      resource_documentation: new URL('/help/connect-mcp',config.origin).href,
      authorization_servers: [config.issuer],
      scopes_supported: ['cc.help.read','cc.self.read','cc.supervisor.read',configRead,configPropose,providerManage,'cc.diagnostics.read','cc.assistant.analytics.read','cc.reports.read','cc.reports.export','cc.images.generate',readScope,proposeScope],
      bearer_methods_supported: ['header'],
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
