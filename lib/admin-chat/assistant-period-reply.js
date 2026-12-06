import { createUIMessageStream, createUIMessageStreamResponse } from 'ai';
import { createTranslator } from 'next-intl';
import { getUiRequestConfig } from '../i18n/request';
import { loadUiMessages } from '../i18n/messages';
import { messageId } from '../i18n/locales.mjs';
import { saveTurn } from './history';

function markdownLabel(value) {
  return String(value).replace(/[\r\n\t]+/g, ' ').replace(/[\\`*_{}\[\]()<>#!|~]/g, '\\$&');
}

function reportText(report, assistant, locale, timezone, tUi) {
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: timezone });
  const ms = value => value == null ? tUi('No measurements') : num.format(value) + ' ms';
  const lines = [
    '**' + markdownLabel(assistant) + '**',
    date.formatRange(new Date(report.from), new Date(Date.parse(report.to) - 1)) + ' (' + timezone + ')',
    '',
    '- ' + tUi('Conversations') + ': **' + num.format(report.conversations) + '**',
    '- ' + tUi('Mean end-user latency') + ': **' + ms(report.latency.meanMs) + '**',
    '- ' + tUi('P95 end-user latency') + ': **' + ms(report.latency.p95Ms) + '**',
    '',
    tUi('Measured assistant turns: {value0} across {value1} conversations.', {
      value0: num.format(report.latency.samples), value1: num.format(report.conversationsWithLatency),
    }),
    '',
    '**' + tUi('Most frequent topics') + '**',
    '',
  ];
  for (const { value, count } of report.topics) lines.push('- ' + markdownLabel(value) + ' · ' + num.format(count));
  if (!report.topics.length) lines.push(tUi('No topic labels were recorded in Telnyx Insights for these conversations.'));
  else lines.push('', tUi('Conversations with topic labels: {value0} of {value1}.', {
    value0: num.format(report.conversationsWithTopics), value1: num.format(report.conversations),
  }));
  return lines.join('\n');
}

export async function assistantPeriodReply({ mcp, input, assistant, timezone, signal, owner, thread, parentId, history, userMessage }) {
  const { locale } = await getUiRequestConfig();
  const translate = createTranslator({ locale, messages: await loadUiMessages(locale), namespace: 'ui' });
  const tUi = (source, values) => translate(messageId(source), values);
  const toolName = 'generate_assistant_period_report';
  const toolCallId = crypto.randomUUID(), id = crypto.randomUUID();
  const stream = createUIMessageStream({
    async execute({ writer }) {
      writer.write({ type: 'start', messageId: id });
      writer.write({ type: 'tool-input-available', toolCallId, toolName, input });
      try {
        const output = await mcp.tools[toolName].execute(input);
        signal.throwIfAborted();
        const text = reportText(output, assistant, locale, timezone, tUi);
        const parts = [{ type: 'tool-' + toolName, toolCallId, state: 'output-available', input, output }, { type: 'text', text }];
        await saveTurn(owner, thread, parentId, [...history, userMessage, { id, role: 'assistant', parts }]);
        writer.write({ type: 'tool-output-available', toolCallId, output });
        writer.write({ type: 'text-start', id });
        writer.write({ type: 'text-delta', id, delta: text });
        writer.write({ type: 'text-end', id });
        writer.write({ type: 'finish' });
      } finally {
        await mcp.close();
      }
    },
    onError: () => tUi('The full report could not be completed. Please retry.'),
  });
  return createUIMessageStreamResponse({ stream, headers: { 'Cache-Control': 'private, no-store' } });
}
