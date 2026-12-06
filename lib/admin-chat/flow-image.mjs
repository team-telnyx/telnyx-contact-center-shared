import { Graph, layout } from '@dagrejs/dagre';
import sharp from 'sharp';

const xml = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' })[c]);
const display = value => Array.from(String(value || '').replace(/\s+/gu, ' ').trim()).slice(0,160).join('');
const width = label => 34 + Array.from(label).length * 10;

// Graph keys are local integers. Never interpolate stored IDs or configuration
// into SVG. Multigraph layout preserves named parallel edges and loops.
export async function flowPng(flow) {
  if (flow.nodes.length > 220 || flow.edges.length > 500) throw Object.assign(Error('Flow is too large to render as PNG.'), { status:422 });
  const graph = new Graph({multigraph:true}).setGraph({rankdir:'TB', ranksep:50, nodesep:30, marginx:24, marginy:24});
  const ids = new Map();
  flow.nodes.forEach((node, i) => {
    const label = display(node.label || node.type || node.id);
    ids.set(node.id, String(i));
    graph.setNode(String(i), {label, width: Math.max(110,width(label)), height:42});
  });
  flow.edges.forEach((edge, i) => {
    const label = display(edge.label || edge.sourceHandle);
    graph.setEdge(ids.get(edge.source), ids.get(edge.target), {label, width:label ? width(label) : 0, height:label ? 22 : 0}, String(i));
  });
  layout(graph);
  const {width:w, height:h} = graph.graph();
  const scale = Math.min(1.5, 4000/w, 4000/h);
  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(1,Math.ceil(w*scale))}" height="${Math.max(1,Math.ceil(h*scale))}" viewBox="0 0 ${w} ${h}" font-family="sans-serif" font-size="15">
    <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10Z" fill="#177568"/></marker></defs><rect width="100%" height="100%" fill="white"/>`];
  for (const id of graph.edges()) {
    const edge = graph.edge(id);
    svg.push(`<polyline points="${edge.points.map(p => p.x+','+p.y).join(' ')}" fill="none" stroke="#177568" stroke-width="2" marker-end="url(#arrow)"/>`);
    if (edge.label) svg.push(`<text x="${edge.x}" y="${edge.y+5}" text-anchor="middle" fill="#184941">${xml(edge.label)}</text>`);
  }
  for (const id of graph.nodes()) {
    const n = graph.node(id);
    svg.push(`<rect x="${n.x-n.width/2}" y="${n.y-21}" width="${n.width}" height="42" rx="8" fill="#e7f6ef" stroke="#177568"/><text x="${n.x}" y="${n.y+5}" text-anchor="middle" fill="#143e36">${xml(n.label)}</text>`);
  }
  return sharp(Buffer.from(svg.join('')+'</svg>')).png().toBuffer();
}
