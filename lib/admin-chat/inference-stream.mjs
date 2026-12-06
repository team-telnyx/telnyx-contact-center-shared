// Some Telnyx upstreams emit complete tool calls with an ID but a null index.
// The OpenAI streaming schema requires a numeric index, stable across deltas.
export function inferenceFetch(keyRef, send = fetch) {
  return async (url, init) => {
    const response = await send(
      url,
      keyRef ? { ...init, body: JSON.stringify({ ...JSON.parse(init.body), api_key_ref: keyRef }) } : init,
    );
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.includes('text/event-stream')
    )
      return response;
    const choices = new Map();
    let pending = '';
    function normalize(line) {
      if (!line.startsWith('data:') || !line.includes('"tool_calls"')) return line;
      const event = JSON.parse(line.slice(5));
      let changed = false;
      for (const choice of event.choices || []) {
        const calls = choice.delta?.tool_calls;
        if (!calls?.length) continue;
        const indices = choices.get(choice.index) || new Map();
        choices.set(choice.index, indices);
        for (const call of calls) {
          if (call.index == null) {
            if (call.id) call.index = indices.get(call.id) ?? Math.max(-1, ...indices.values()) + 1;
            else if (indices.size === 1) call.index = indices.values().next().value;
            else throw Error('Ambiguous streaming tool call');
            changed = true;
          }
          if (call.id) indices.set(call.id, call.index);
        }
      }
      return changed ? 'data: ' + JSON.stringify(event) : line;
    }
    const normalized = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            const lines = (pending + chunk).split('\n');
            pending = lines.pop();
            if (pending.length > 4 * 1024 * 1024) throw Error('Oversized inference event');
            for (const line of lines) controller.enqueue(normalize(line) + '\n');
          },
          flush(controller) {
            if (pending) controller.enqueue(normalize(pending));
          },
        }),
      )
      .pipeThrough(new TextEncoderStream());
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(normalized, { status: response.status, headers });
  };
}
