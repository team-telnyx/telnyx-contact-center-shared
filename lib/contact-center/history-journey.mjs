import { RELEASED_CHANNELS } from "../acd/channel-registry.mjs";
import { createHash } from "node:crypto";
import {
  activeJourneyIdentity,
  closedJourneyAnchor,
  journeysForContacts,
  journeyStats,
  supervisorJourneyOptions,
} from "./customer-journey.mjs";
import { historyMeasurements, summarizeMeasurements } from "./history-sla.mjs";
import { prepareJourneyEvidence } from "./journey-summary.mjs";
import { JOURNEY_SUMMARY_LIMIT } from "./journey-summary-limits.mjs";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function journeyRecord(db, authz, { id, days, signal }) {
  if (![7, 30].includes(days)) throw Object.assign(Error("Invalid time window"), { status: 400 });
  const options = await supervisorJourneyOptions(db, authz, {}, signal);
  const { scopes } = options;
  const anchorScopes = [...scopes, { restricted: true, channels: RELEASED_CHANNELS }];
  const anchor = await closedJourneyAnchor(db, id, anchorScopes);
  const identity = await activeJourneyIdentity(db, anchor);
  // As in Customer Journey the window is [from, to), based on the merged interaction start.
  const to = new Date(anchor.terminal_at).getTime();
  const from = new Date(to - days * 86400000).toISOString();
  const single = !identity.contact.id && !identity.aliases.length;
  options.filters = { from, to: new Date(to).toISOString(), ...(single && { anchorId: id }) };
  const [timeline] = await journeysForContacts(db, [identity], scopes, options);
  const stats = journeyStats(timeline.items);
  const ids = timeline.items.map((row) => row.id).filter(Boolean);
  const [measurements, journeyEvidence] = await Promise.all([
    historyMeasurements(db, ids, scopes),
    prepareJourneyEvidence(
      db,
      timeline.items.slice(0, JOURNEY_SUMMARY_LIMIT),
      authz,
      false,
      timeline.aiAllowed,
    ),
  ]);
  const channels = {};
  const items = timeline.items.map((r, i) => {
    channels[r.channel] = (channels[r.channel] || 0) + 1;
    return {
      key: r.key,
      id: r.id,
      number: i + 1,
      at: r.created_at,
      channel: r.channel,
      direction: r.direction,
      state: r.state,
      queue: r.queue,
      agent: r.agent,
      subject: r.subject,
      assistant: r.assistant,
      ai: Boolean(r.ai_id || r.ai_call || r.ai_handled),
      score: journeyEvidence[i]?.score ?? null,
      sla: (measurements.get(r.id) || []).map((m) => m.state),
    };
  });
  const journey = {
    days,
    until: options.filters.to,
    from,
    total: stats.interactions,
    calls: stats.calls,
    inbound: items.filter((r) => ["incoming", "inbound"].includes(r.direction)).length,
    outbound: items.filter((r) => ["outgoing", "outbound"].includes(r.direction)).length,
    channels,
    shared: timeline.shared,
    aiPartial: timeline.aiPartial,
    match: identity.contact.id ? "contact" : single ? "single" : "address",
    items,
    coverage: journeyEvidence.filter((r) => r.excerpt || r.ai_id).length,
    sla: summarizeMeasurements([...measurements.values()].flat()),
  };
  const current = await closedJourneyAnchor(db, id, anchorScopes);
  if (digest([current, await activeJourneyIdentity(db, current)]) !== digest([anchor, identity]))
    throw Object.assign(Error("Customer changed"), { status: 409 });
  const context = digest([authz.user.id, id, days, scopes, identity, timeline.aiAllowed]);
  const revision = digest([context, journey, journeyEvidence]);
  return {
    id,
    closed: true,
    context,
    revision,
    customerRevision: revision,
    asOf: new Date().toISOString(),
    journey,
    journeyEvidence,
  };
}
