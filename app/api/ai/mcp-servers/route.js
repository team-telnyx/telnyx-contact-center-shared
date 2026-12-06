import { withPermission } from "@/lib/authz/guard";
import { widgetAiRequest } from "@/lib/widgets/ai-provider";

async function listAssistantServers() {
  try {
    const result = await widgetAiRequest("/ai/mcp_servers");
    const servers = result.data ?? result.mcp_servers ?? result;
    if (!Array.isArray(servers)) throw new Error("Invalid MCP server list");
    const rows = servers.map(({id, name, type, url, allowed_tools}) => ({id, name, type, url, allowed_tools}));
    return Response.json({ok: true, rows}, {headers: {"Cache-Control": "no-store"}});
  } catch {
    return Response.json({error: "Could not load MCP servers"}, {status: 502});
  }
}

export const GET = withPermission("ai_assistants:read", listAssistantServers, {route: "/api/ai/mcp-servers"});
