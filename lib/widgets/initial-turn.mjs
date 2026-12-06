// Tool-enabled chat can return only the final answer in POST /chat. Capture the
// complete first turn so its greeting cannot appear retroactively on the next send.
export async function readCompletedInitialTurn({ content, reply, read, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let previous = '', best = reply;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const result = await read();
      const rows = (Array.isArray(result) ? result : result.messages || result.data || []).map((row, index) => ({ ...row, content: row.text ?? row.content, index }))
        .sort((a,b) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0) || a.index - b.index);
      const first = rows.findIndex(row => row.role === 'user' && row.content === content);
      if (first >= 0) {
        const answers = [];
        for (const row of rows.slice(first + 1)) {
          if (row.role === 'user') break;
          if (row.role === 'assistant' && typeof row.content === 'string' && row.content.trim()) answers.push(row.content.trim());
        }
        if (answers.length && (!reply || answers.includes(reply.trim()))) {
          best = answers.join('\n\n');
          if (best === previous) return best;
          previous = best;
        }
      }
    } catch { /* A successful POST remains usable if history is temporarily unavailable. */ }
    if (attempt < 7) await pause(400);
  }
  return best;
}
