// Telnyx can return a structured result directly or encoded as a JSON string.
export function parseInsightResult(value) {
  if (typeof value !== 'string' || !/^\s*[[{"]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

// Some insight models wrap an entire Markdown document in a code fence.
// Unwrap only that presentation envelope; preserve actual code/JSON examples.
export function normalizeInsightMarkdown(value) {
  const original = String(value ?? '');
  const text = original.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
  const envelope = text.match(/^(`{3,}|~{3,})[ \t]*([^\n]*)\n([\s\S]*)\n\1[ \t]*$/);
  if (!envelope) return original;
  const [, fence, info, body] = envelope;
  const language = info.trim().toLowerCase();
  // An unlabeled block may contain source comments that resemble Markdown.
  // Only an explicit Markdown language identifies a presentation envelope.
  if (!['markdown', 'md'].includes(language)) return original;
  // Multiple sibling fenced blocks are not one outer envelope.
  if (body.split('\n').some(line => line.trim() === fence)) return original;
  return body.replace(/^\n+|\n+$/g, '');
}
