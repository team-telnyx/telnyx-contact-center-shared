import {createUIMessageStream, createUIMessageStreamResponse, tool} from 'ai';
import {z} from 'zod';
import {prepareImage} from './image-reply';
import {saveTurn} from './history';

export function visualTools(context, provider) {
  // A direct provider only receives the user's current illustration brief.
  // Never forward previous tool results, attached files or account metadata.
  let pending;
  let image;
  const tools = {};
  if (provider) tools.generate_image = tool({
      description:'Generate an actual image from the current user message using the centrally configured image generator. Use for a requested standalone illustration. For saved flows use render_call_app_flow. Never use for statistical reporting.',
      inputSchema:z.strictObject({}),
      async execute() {
        pending ??= prepareImage(context);
        image = await pending;
        return image.data;
      },
    });
  return {tools, getImage:() => image};
}

export function visualReply({owner, thread, parentId, history, userMessage, text, render, flowId, close}) {
  const id = crypto.randomUUID();
  const stream = createUIMessageStream({
    async execute({writer}) {
      writer.write({type:'start', messageId:id});
      try {
        const parts = [];
        if (render) {
          const toolName = 'render_call_app_flow', toolCallId = crypto.randomUUID(), input = {id:flowId};
          writer.write({type:'tool-input-available', toolCallId, toolName, input});
          try {
            const output = await render.execute(input);
            parts.push({type:'tool-' + toolName, toolCallId, state:'output-available', input, output});
            writer.write({type:'tool-output-available', toolCallId, output});
          } catch {
            const errorText = 'Could not render the saved flow with your current access and its configured nodes and routes.';
            parts.push({type:'tool-' + toolName, toolCallId, state:'output-error', input, errorText});
            writer.write({type:'tool-output-error', toolCallId, errorText});
          }
        } else {
          parts.push({type:'text', text});
          writer.write({type:'text-start', id});
          writer.write({type:'text-delta', id, delta:text});
          writer.write({type:'text-end', id});
        }
        await saveTurn(owner, thread, parentId, [...history, userMessage, {id, role:'assistant', parts}]);
        writer.write({type:'finish'});
      } finally {
        await close?.();
      }
    },
    onError:()=>'The visual request could not be completed.',
  });
  return createUIMessageStreamResponse({stream, headers:{'Cache-Control':'private, no-store'}});
}
