// Preserve both ends of long histories, including the last customer statement.
export function analysisTurns(turns, closed) {
  if (!closed) return turns.slice(-40);
  if (turns.length <= 120) return turns;
  return Array.from({ length: 120 }, (_, i) => turns[Math.round((i * (turns.length - 1)) / 119)]);
}

export function customerTurns(turns, closed) {
  if (!closed)
    return turns
      .slice(-40)
      .filter((t) => t.role === "customer")
      .slice(-5);
  const customers = turns.filter((t) => t.role === "customer");
  if (customers.length <= 80) return customers;
  return Array.from({ length: 80 }, (_, i) => customers[Math.round((i * (customers.length - 1)) / 79)]);
}

export function sentimentSignal(turns, analysis, closed = false, missingCustomerEnd = false) {
  const customer = customerTurns(turns, closed);
  const scores = analysis?.scores || [];
  const aligned = scores.length === customer.length;
  const points = customer.map((t, i) => ({
    ...t,
    score: t.score ?? (aligned ? scores[i] : null),
  }));
  const current = missingCustomerEnd ? null : points.at(-1);
  const value = current?.score;
  const previous = closed
    ? points.slice(0, -1).find((t) => t.score != null)
    : points
        .slice(0, -1)
        .reverse()
        .find((t) => t.score != null);
  const delta = value != null && previous ? value - previous.score : null;
  const request = Boolean(!closed && current && aligned && analysis?.requestedSupervisor);
  const level =
    value == null
      ? "Unavailable"
      : value < -50
        ? "Very negative"
        : value < -15
          ? "Negative"
          : value <= 15
            ? "Neutral"
            : value <= 50
              ? "Positive"
              : "Very positive";
  const review = request || value < -50;
  const watch = !review && (value < -15 || (!closed && delta <= -30));
  const low = closed
    ? points.reduce((min, p) => (p.score != null && (!min || p.score < min.score) ? p : min), null)
    : null;
  return {
    points,
    value: value ?? null,
    at: current?.at,
    delta,
    level,
    request,
    review,
    watch,
    ...(closed && { low }),
  };
}
