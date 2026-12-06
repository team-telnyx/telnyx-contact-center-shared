// Only display names and configured routes belong in the diagram. Generate the
// Mermaid identifiers locally so node IDs and user labels cannot become syntax.
function label(value) {
  return Array.from(String(value || '').replace(/\s+/gu, ' ').trim().slice(0, 160))
    .map(char => /[\p{L}\p{N} _.-]/u.test(char) ? char : '#' + char.codePointAt(0) + ';')
    .join('');
}

export function flowDiagram(flow) {
  if (!flow.nodes.length) throw Error('This flow has no configured nodes.');
  const ids = new Map(flow.nodes.map(({id}, index) => [id, 'n' + index]));
  const lines = ['flowchart TD'];
  for (const node of flow.nodes) {
    const title = label(node.label || node.type || node.id);
    lines.push('  ' + ids.get(node.id) + '["' + title + '"]');
  }
  for (const edge of flow.edges) {
    const source = ids.get(edge.source), target = ids.get(edge.target);
    if (!source || !target) throw Error('This flow contains a connection to a missing node.');
    const branch = label(edge.label || edge.sourceHandle);
    lines.push('  ' + source + ' -->' + (branch ? '|"' + branch + '"|' : '') + ' ' + target);
  }
  const diagram = lines.join('\n');
  // Stay within the renderer's input and edge limits. Never drop a branch.
  if (diagram.length > 48000 || flow.edges.length > 500) throw Error('This flow is too large to display.');
  return {id: flow.id, name: flow.name, diagram};
}

export function discussedFlows(parts) {
  return parts.filter(p => p.state === 'output-available' &&
    ['tool-inspect_call_app_flow', 'tool-render_call_app_flow'].includes(p.type) && p.output?.id)
    .map(({output}) => ({id: output.id, name: output.name}));
}
