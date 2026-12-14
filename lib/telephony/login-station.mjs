// Use the complete account inventory, never the picker's search or nearby-device filters.
export function automaticLoginStation({ canVoice, choice, stations }) {
  if (!canVoice || choice || stations?.length !== 1) return null;
  const station = stations[0];
  if (!station?.id || station.kind !== "webrtc" || !station.enabled || station.shared) return null;
  if (station.busy || station.can_take_over || station.work_state || station.lease_generation) return null;
  return station;
}
