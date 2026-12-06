import { withPermission } from "@/lib/authz/guard";
import { getAgentJourney } from "@/lib/contact-center/agent-journey-response";

export const dynamic = "force-dynamic";

export const GET = withPermission("agent:self", getAgentJourney, {
  route: "/api/contact-center/agent/contacts/[contactId]/customer-journey",
});

export const POST = withPermission("agent:self", getAgentJourney, {
  route: "/api/contact-center/agent/contacts/[contactId]/customer-journey",
});
