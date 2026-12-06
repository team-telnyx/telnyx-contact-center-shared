import { resolveScope } from "../authz/scope.mjs";
import {
  activeJourneyAnchor, activeJourneyIdentity, journeyLinkedAssistants, journeysForContacts, readJourneyWork, resolveJourneyContact,
} from "./customer-journey.mjs";

const screen = "screen:agent.desktop.customer-journey";
const required = ["agent:self", screen, "contacts:read", "interactions:read"];
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unavailable = () => Object.assign(new Error("Interaction unavailable"), { status: 404 });

export async function readAgentJourney(db, authz, { interactionId, contactId, workId, signal }) {
  const grants = contactId != null ? [...required, "screen:agent.desktop.contacts"] : required;
  if (!authz.user?.id || !grants.every(key => authz.can(key))) {
    throw Object.assign(new Error("Forbidden"), { status: 403 });
  }
  if ((interactionId != null) === (contactId != null) ||
      (interactionId != null && !uuid.test(interactionId)) ||
      (contactId != null && (!contactId.trim() || contactId.length > 256)) ||
      (workId !== undefined && !uuid.test(workId))) throw unavailable();
  const agentId = String(authz.user.id);
  // Each permission can be granted by a different scoped role.
  const scopes = await Promise.all(grants.map(key => resolveScope(db, authz.user, authz.access, key)));
  const anchor = interactionId ? await activeJourneyAnchor(db, interactionId, agentId, scopes) : null;
  const identity = anchor
    ? await activeJourneyIdentity(db, anchor)
    : await resolveJourneyContact(db, contactId, "");
  const filters = { anchorId: interactionId };
  let result;
  if (workId) {
    // Ordinary episode and attachment reads need no provider call.
    [result] = await readJourneyWork(db, identity, scopes, [], { ...filters, workId });
  }
  if (!result) {
    const [journey] = await journeysForContacts(db, [identity], scopes, {
      actor: agentId, filters, aiAllowed: true,
      linkedAssistants: await journeyLinkedAssistants(db, true), signal,
    });
    result = workId ? journey.items.find(item => item.id === workId) : journey;
    if (!result) throw unavailable();
  }
  // A transfer or contact correction during provider lookup invalidates the response.
  if (anchor) {
    const current = await activeJourneyAnchor(db, interactionId, agentId, scopes);
    if (current.segment_id !== anchor.segment_id || current.contact_id !== anchor.contact_id ||
        current.customer_address !== anchor.customer_address ||
        JSON.stringify(current.widget_addresses) !== JSON.stringify(anchor.widget_addresses)) throw unavailable();
  } else {
    const current = await resolveJourneyContact(db, contactId, "");
    if (JSON.stringify(current) !== JSON.stringify(identity)) throw unavailable();
  }
  return result;
}
