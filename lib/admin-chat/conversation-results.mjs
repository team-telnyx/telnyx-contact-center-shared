// Retain only the conversation evidence needed to continue an authorized chat.
// In particular, a directory page contains no timing measurements.
export function conversationEvidence(parts) {
  return parts.flatMap(part => {
    if (part.state !== 'output-available' || !part.output) return [];
    const output = part.output;
    if (part.type === 'tool-list_assistant_conversations' && Array.isArray(output.items))
      return [{ tool: 'list_assistant_conversations', assistantId: output.assistantId,
        from: output.from, to: output.to, page: output.page, nextPage: output.nextPage,
        returned: output.items.length, order: 'oldest first', includesLatency: false }];
    if (part.type === 'tool-analyze_recent_assistant_conversations')
      return [{ tool: 'analyze_recent_assistant_conversations', assistantId: output.assistantId,
        requested: output.limit, channel: output.channel, conversations: output.conversations,
        conversationsWithLatency: output.conversationsWithLatency, latency: output.latency, topics: output.topics,
        items: output.items?.map(({ id, createdAt, channel, latency }) => ({ id, createdAt, channel, latency })) }];
    return [];
  });
}

export function conversationFallback(parts, tUi) {
  const calls = parts.filter(p => p.type.startsWith('tool-'));
  const last = calls.at(-1);
  if (['tool-generate_image','tool-render_call_app_flow'].includes(last?.type) &&
      ['output-error','output-denied'].includes(last.state)) return tUi('Image unavailable');
  if (!last || last.state !== 'output-available') return '';
  const report = last.output;
  if (last.type === 'tool-analyze_recent_assistant_conversations' && report?.latency) {
    const number = new Intl.NumberFormat(tUi.locale);
    const ms = value => value == null ? tUi('No measurements') : number.format(value) + ' ms';
    return [
      tUi('Conversations') + ': **' + number.format(report.conversations) + '**',
      tUi('Mean end-user latency') + ': **' + ms(report.latency.meanMs) + '**',
      tUi('P95 end-user latency') + ': **' + ms(report.latency.p95Ms) + '**',
      tUi('Measured assistant turns: {value0} across {value1} conversations.', {
        value0: number.format(report.latency.samples), value1: number.format(report.conversationsWithLatency),
      }),
    ].join('\n\n');
  }
  if (calls.every(p => p.type === 'tool-list_assistant_conversations' && Array.isArray(p.output?.items))) {
    const ids = new Set(calls.flatMap(p => p.output.items.map(item => item.id)));
    return tUi('The list returned {value0} distinct conversations. This turn did not retrieve latency measurements.', { value0: ids.size });
  }
  return '';
}
