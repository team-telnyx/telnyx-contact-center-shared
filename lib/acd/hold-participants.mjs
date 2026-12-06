// Resolve the participant from persisted ownership, never a caller-supplied leg.
// Internal outbound calls retain the historical customer role for the recipient.
export async function resolveHoldParticipant(db, item, agentId, stationId = null) {
  if (stationId) {
    // Only the authenticated device bridge supplies a station identity. An
    // unclaimed handset still owns the side named by persisted dial routing.
    const source = String(item.attributes?.native_station_id) === stationId;
    const target = item.attributes?.dial_target?.internal === true
      && String(item.attributes.dial_target.stationId) === stationId;
    if (source === target) return null;
    const legs = (await db.query(`SELECT * FROM acd_legs WHERE work_item_id=$1
      AND ended_at IS NULL AND state<>'ended' FOR UPDATE`, [item.id])).rows;
    const owned = legs.filter(l => l.role === (source ? 'agent_device' : 'customer'));
    const peers = legs.filter(l => l.role === (source ? 'customer' : 'agent_device'));
    return {leg: owned.length === 1 ? owned[0] : null, peer: peers.length === 1 ? peers[0] : null};
  }
  const owner = await db.query(`SELECT 1 FROM acd_segments WHERE work_item_id=$1
    AND agent_id=$2 AND kind='agent' AND ended_at IS NULL`, [item.id, agentId]);
  const reserved = (await db.query(`SELECT 1 FROM acd_reservations WHERE work_item_id=$1
    AND agent_id=$2 AND channel='voice' AND state='active'`, [item.id, agentId])).rowCount > 0;
  const recipient = item.attributes?.dial_target?.internal === true
    && String(item.attributes.dial_target.userId) === String(agentId)
    && reserved;
  const legs = (await db.query(`SELECT * FROM acd_legs WHERE work_item_id=$1
    AND ended_at IS NULL AND state<>'ended' ORDER BY created_at DESC FOR UPDATE`, [item.id])).rows;
  // A platform user dialing a queue owns its customer leg and a reservation.
  const customerOwner = recipient || reserved && legs.some(l => l.role === 'customer' && String(l.agent_id) === String(agentId));
  if (!owner.rowCount && !customerOwner) return null;
  const owned = legs.filter(l => customerOwner ? l.role === 'customer'
    : l.role === 'agent_device' && String(l.agent_id) === String(agentId));
  if (owned.length !== 1) return { leg: null, peer: null };
  const leg = owned[0];
  const peers = legs.filter(l => customerOwner ? l.role === 'agent_device' : l.role === 'customer');
  const peer = peers.length === 1 ? peers[0] : null;
  // A direct inbound SIP call can have only one local leg. The signed bridge
  // webhook provides its exact peer; a session-id or address guess is unsafe.
  const direct = item.attributes?.voice_occupancy_kind === 'direct_inbound'
    && String(item.attributes.direct_agent_id) === String(agentId);
  return { leg, peer: peer || (direct && leg.bridged_peer_call_id && leg.bridged_peer_call_id !== leg.provider_call_id
    ? { provider_call_id: leg.bridged_peer_call_id } : null) };
}
