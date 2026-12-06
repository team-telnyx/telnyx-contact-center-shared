import { withPermission } from "@/lib/authz/guard";
import { interactionCopilotHandler } from "@/lib/contact-center/interaction-copilot-handler";
import { historySnapshot } from "@/lib/contact-center/history-copilot.mjs";

const options = { route: "/api/contact-center/interactions/history/copilot", webSessionOnly: true };
const handler = interactionCopilotHandler({
  permission: "interactions_history:read",
  options,
  sections: ["history"],
  snapshotFor: historySnapshot,
  closed: true,
});
export const POST = withPermission("interactions_history:read", handler, options);
