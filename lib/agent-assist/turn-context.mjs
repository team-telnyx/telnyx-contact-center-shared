// The STT clock stores the first observed fragment, not the final frame's
// arrival time. Use it only when every live turn has a comparable clock.
const time = (t) => {
  const stamp = t.firstObservedAt ?? t.timestamp;
  return typeof stamp === "number" ? stamp : Date.parse(stamp);
};
const isAgent = (t) => ["outbound", "agent"].includes(t.track);
export function contextForFinal(turns, current) {
  const live = turns
    .filter(
      (t) =>
        t.isFinal &&
        !t.historyHydrated &&
        !t.supersededInterim &&
        t.transcript &&
        (!current.callControlId || !t.callControlId || current.callControlId === t.callControlId),
    )
    .flatMap((t) =>
      isAgent(t) && !isAgent(current) && t.questionParts?.length
        ? t.questionParts.map((part) => ({ ...t, ...part }))
        : [t],
    );
  const index = live.findIndex((t) => t.id === current.id);
  if (index < 0) return { recentContext: [] };
  const comparable = live.every((t) => Number.isFinite(time(t)));
  const ordered = comparable ? [...live].sort((a, b) => time(a) - time(b)) : live;
  const at = ordered.findIndex((t) => t.id === current.id);
  const context = (t) => ({
    id: t.id,
    text: t.transcript,
    speaker: t.track,
    timestamp: t.firstObservedAt ?? t.timestamp,
    finalTimestamp: t.timestamp,
  });
  const recentContext = ordered.slice(Math.max(0, at - 8), at).map(context);
  const following = ordered.slice(at + 1);
  // Keep one later question for a delayed pair. Carry two only when
  // the same final actually contains three independent fragments.
  let intervening;
  if (
    comparable &&
    following.length &&
    following.length <= 2 &&
    following.every((t, i) => isAgent(t) && time(t) > time(following[i - 1] ?? current))
  ) {
    if (following.length === 1) intervening = context(following[0]);
    else if (current.transcript.trim().split(/[.!。;]\s+/u).length === 3) intervening = following.map(context);
  }
  return { recentContext, intervening };
}
