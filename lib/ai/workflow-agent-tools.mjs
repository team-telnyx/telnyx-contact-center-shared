import { getAssistantToolId, getLibraryToolDefinition } from "./tool-library.js";

async function request(url, init) {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || "Unable to load the transfer destination or shared tools.");
  return data;
}

export async function loadTransferUri(flowId, signal) {
  const { uri } = await request(`/api/voice/flows/${encodeURIComponent(flowId)}?destination=transfer`, { signal });
  if (!uri) throw new Error("The selected call flow has no SIP address.");
  return uri;
}

function matchesTool(tool, spec) {
  if (tool.type !== spec.type || !getAssistantToolId(tool)) return false;
  const definition = getLibraryToolDefinition(tool);
  if (spec.type === "hangup") return definition.description === spec.hangup.description;
  const [target] = definition.targets || [];
  const [header] = definition.custom_headers || [];
  return definition.from === spec.transfer.from && definition.targets?.length === 1 &&
    target?.name === "contact_center" && target.to === spec.transfer.targets[0].to &&
    definition.custom_headers?.length === 1 && header?.name === "X-AI-Call-ID" &&
    header.value === "{{call_control_id}}" && !definition.warm_transfer_instructions;
}

// Shared tools may be attached to other assistants. Never edit one in place.
export async function workflowAgentTools(uri) {
  const specs = [{
    display_name: "CC workflow hangup", type: "hangup", timeout_ms: 5000,
    hangup: { description: "To be used whenever the conversation has ended and it would be appropriate to hangup the call." },
  }];
  if (uri) specs.push({
    display_name: `CC workflow transfer ${uri.split("@")[1].split(".")[0]}`,
    type: "transfer", timeout_ms: 5000,
    transfer: {
      from: "{{telnyx_end_user_target}}",
      targets: [{ name: "contact_center", to: uri }],
      custom_headers: [{ name: "X-AI-Call-ID", value: "{{call_control_id}}" }],
    },
  });
  const { items } = await request("/api/ai/tools?all=true");
  const attachments = [];
  for (const spec of specs) {
    let tool = items.find(item => item.display_name === spec.display_name && matchesTool(item, spec));
    if (!tool) {
      const created = await request("/api/ai/tools", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(spec),
      });
      tool = created.tool;
    }
    if (!tool || !matchesTool(tool, spec)) throw new Error("Could not verify the shared workflow tool.");
    attachments.push({ id: getAssistantToolId(tool), spec });
  }
  return attachments;
}

export function verifyWorkflowTools(assistant, attachments) {
  const tools = assistant?.tools || [];
  if (tools.length !== attachments.length || !attachments.every(({ id, spec }) =>
    tools.some(tool => tool.shared === true && getAssistantToolId(tool) === id && matchesTool(tool, spec)))) {
    throw new Error("Check the shared tools on the created assistant before linking it to the workflow.");
  }
}
