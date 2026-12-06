// Keep the stored verdict authoritative. A missed deadline can have no service event.
export function slaTiming(m, now) {
  const start = Date.parse(m.started);
  const deadline = Date.parse(m.deadline);
  const finish = Date.parse(m.served || m.ended || now);
  if (
    !["met", "breached", "pending", "unserved"].includes(m.state) ||
    !Number.isFinite(start) ||
    !(deadline > start) ||
    !Number.isFinite(finish) ||
    finish < start
  )
    return null;
  return {
    target: (deadline - start) / 1000,
    elapsed: (finish - start) / 1000,
    margin: (deadline - finish) / 1000,
    used: (100 * (finish - start)) / (deadline - start),
  };
}

export function slaVerdict(states) {
  return (
    ["breached", "unserved", "pending", "met", "excluded", "disabled", "not_configured"].find((key) =>
      states.includes(key),
    ) || "unavailable"
  );
}
