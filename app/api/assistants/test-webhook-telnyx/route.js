import { withPermission } from "@/lib/authz/guard";
import { workflowAssistantApiKey } from "@/lib/ai/workflow-assistant-account.mjs";
import { widgetAiRequest } from "@/lib/widgets/ai-provider";

async function testWebhook(request) {
  const body = await request.json().catch(() => null);
  if (!body?.assistantId || !body.toolId) {
    return Response.json({error: "Save the assistant and tool before testing"}, {status: 400});
  }
  const {assistantId, toolId} = body;
  try {
    const result = await widgetAiRequest(
      `/ai/assistants/${encodeURIComponent(assistantId)}/tools/${encodeURIComponent(toolId)}/test`,
      {
        method: "POST",
        apiKey: await workflowAssistantApiKey(assistantId),
        body: {arguments: body.arguments || {}, dynamic_variables: body.dynamicVariables || {}},
      },
    );
    return Response.json({success: true, response: result.data ?? result});
  } catch (error) {
    return Response.json({error: error.message}, {status: error.status || 502});
  }
}

export const POST = withPermission("ai_tools:test", testWebhook, {route: "/api/assistants/test-webhook-telnyx"});
