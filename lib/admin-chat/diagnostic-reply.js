import { createUIMessageStream, createUIMessageStreamResponse } from 'ai';
import { diagnosticSummary } from './diagnostic-replies.mjs';
import { saveTurn } from './history';

// Only messages produced by our MCP error adapter are safe for display.
const publishedErrors = new Set([
  'Permission denied for this operation.',
  'Resource unavailable. Check the identifier, permitted scope and managed resource settings.',
  'The supplied settings did not pass validation.',
  'The provider rate limit was reached. Please retry shortly.',
  'Administration tool failed',
  'The evidence source timed out. Please retry.',
  'The provider could not complete this request.',
  'The configuration conflicts with this change. Check the current version, existing references and protected records before requesting a new preview.',
]);
export function publicChatError(error) {
  return publishedErrors.has(error?.message) ? error.message : 'The AI request failed. Please try again.';
}
export function diagnosticReply({ mcp, name, input, signal, owner, thread, parentId, history, userMessage, summarize }) {
  const stream = createUIMessageStream({
    async execute({ writer }) {
      const toolCallId = crypto.randomUUID(),
        id = crypto.randomUUID(),
        prompt = userMessage.parts[0].text;
      writer.write({ type: 'start', messageId: id });
      writer.write({ type: 'tool-input-available', toolName: name, toolCallId, input });
      const part = { type: 'tool-' + name, toolCallId, input };
      try {
        try {
          const output = await mcp.tools[name].execute(input);
          Object.assign(part, { state: 'output-available', output });
          writer.write({ type: 'tool-output-available', toolCallId, output });
        } catch (e) {
          signal.throwIfAborted();
          Object.assign(part, { state: 'output-error', errorText: publicChatError(e) });
          writer.write({ type: 'tool-output-error', toolCallId, errorText: part.errorText });
        }
        signal.throwIfAborted();
        const text = summarize ? await summarize(part,prompt) : diagnosticSummary([part], prompt);
        signal.throwIfAborted();
        await saveTurn(owner, thread, parentId, [
          ...history,
          userMessage,
          { id, role: 'assistant', parts: [part, { type: 'text', text }] },
        ]);
        writer.write({ type: 'text-start', id });
        writer.write({ type: 'text-delta', id, delta: text });
        writer.write({ type: 'text-end', id });
        writer.write({ type: 'finish' });
      } finally {
        await mcp.close();
      }
    },
    onError: publicChatError,
  });
  return createUIMessageStreamResponse({ stream, headers: { 'Cache-Control': 'private, no-store' } });
}
