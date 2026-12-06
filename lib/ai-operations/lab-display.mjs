// Keep the human-readable prompt separate from the exact request sent to Telnyx.
export function promptSection({ request, baseline }, section) {
  const { messages, ...parameters } = request;
  if (section === "parameters") return parameters;
  if (section === "messages") return messages.filter((message) => message.role !== "system");
  const source = section === "baseline" ? baseline.messages : messages;
  return source
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
}

export function displayContent(value) {
  if (typeof value === "string") {
    // Some free-text operations also return JSON. Preserve non-JSON and malformed
    // output verbatim so an administrator can diagnose validation issues.
    if (!/^\s*[[{]/.test(value)) return { text: value, json: false };
    try {
      value = JSON.parse(value);
    } catch {
      return { text: value, json: false };
    }
  }
  return { text: JSON.stringify(value, null, 2), json: true };
}

export function workflowExtractions(result) {
  const items = result?.validation?.parsed?.completed_items;
  if (!result?.validation?.valid || !Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const source = result.sample.pendingItems?.find((field) => field.item_id === item.item_id);
    if (!source || item.extracted_value == null) return [];
    const confidence = item.confidence;
    return [
      {
        label: String(source.label || source.item_id),
        value: typeof item.extracted_value === "string" ? item.extracted_value : JSON.stringify(item.extracted_value),
        confidence: Number.isFinite(confidence) && confidence >= 0 && confidence <= 1 ? Math.round(confidence * 100) : null,
      },
    ];
  });
}
