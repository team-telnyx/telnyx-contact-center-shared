// Fast path for explicit requests in the composer. Indirect requests in ordinary
// conversations can also use the model's native visual tools.
export function explicitPicture(text) {
  const request = text.trim().toLowerCase();
  const intent = request.replace(/^(?:(?:please|ok|okay)[, ]+|(?:can|could|would) you (?:please )?|proszę[, ]+|czy możesz )+/iu, '');
  const action = /^(?:generate|create|make|draw|render|show|wygeneruj|wygenerować|utwórz|utworzyć|stwórz|stworzyć|narysuj|narysować|pokaż)\s+/iu.exec(intent);
  if (!action) return false;
  const subject = intent.slice(action[0].length);
  if (/^(?:me |mi )?(?:how|why|which|where|jak|dlaczego|gdzie)\b/iu.test(subject)) return false;
  if (/^(?:me |mi )?(?:the )?(?:image generation (?:model|settings)|ustawienia generatora)\b/iu.test(subject)) return false;
  return /^(?:(?:me|mi|a|an|the|proszę|dla mnie)\s+)*(?:(?:[\p{L}-]+)\s+){0,4}(?:image|picture|illustration|diagram|photo|photograph|portrait|obraz(?:ek)?|ilustrację|schemat|zdjęcie|portret)(?![\p{L}\p{N}_])/iu.test(subject);
}

// Requests about measurements must be grounded in reporting evidence before rendering.
export function mentionsReport(text) {
  return /\b(?:statistics|stats|metrics?|reports?|sla|kpis?|charts?|queue performance|queue traffic|call volume|queue visits|answered calls|abandoned calls|powerpoint|pptx|docx)\b|statystyk|raport|wykres|ruch\w* (?:w kolejk|kolej)|wydajno[śs][ćc] kolej/iu.test(text);
}

export function mentionsFlow(text) {
  return /\b(?:call|app|saved|configured|this|that|the same)[ -]flows?\b|\bflow (?:named|called|o nazwie)\b|\b(?:ten|tego|tym|zapisany|zapisanego|skonfigurowany|skonfigurowanego) (?:flow\b|przepływ)|przepływ(?:u)? połącze/iu.test(text)
    || /(?:^|\s)(?:the )?(?:["“‘][^"”’\n]+["”’]|\p{Lu}[\p{L}\d_-]*(?: \p{Lu}[\p{L}\d_-]*)*) [Ff]low\b/u.test(text);
}

export function previousFlow(history) {
  // Consider only the most recent turn that actually identifies a flow. Never
  // select one member of a comparison or use a directory listing as a choice.
  for (const message of history.toReversed()) {
    const ids = new Set(message.parts.flatMap(p => {
      if (p.type === 'data-object-references') return p.data.filter(r => r.kind === 'flow').map(r => r.id);
      if (p.state === 'output-available' && ['tool-inspect_call_app_flow','tool-render_call_app_flow'].includes(p.type))
        return p.output?.id ? [p.output.id] : [];
      return [];
    }));
    if (ids.size) return ids.size === 1 ? [...ids][0] : null;
    if (message.parts.some(p => p.type === 'tool-list_call_app_flows')) return null;
  }
  return null;
}

export function referredFlow(text, references, history) {
  const selected = [...new Set(references.filter(r => r.kind === 'flow').map(r => r.id))];
  if (selected.length) return selected.length === 1 ? selected[0] : null;
  return /\b(?:this|that|the same) (?:call |app )?flow\b|\b(?:tego|tego samego|ten|tym) (?:call |app )?(?:flow|przepływ)/iu.test(text)
    ? previousFlow(history) : null;
}
