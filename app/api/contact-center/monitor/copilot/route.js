import { withPermission } from "@/lib/authz/guard";
import { interactionCopilotHandler } from "@/lib/contact-center/interaction-copilot-handler";
import { liveSnapshot, sections } from "@/lib/contact-center/live-copilot.mjs";

const options = { route: "/api/contact-center/monitor/copilot", webSessionOnly: true };
const handler = interactionCopilotHandler({
  permission: "monitor:read",
  options,
  sections: sections,
  snapshotFor: liveSnapshot,
  closed: false,
});
export const POST = withPermission("monitor:read", handler, options);
