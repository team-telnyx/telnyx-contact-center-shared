import { reportDateLabel } from './date-label.mjs';
import { DATASETS, fail } from './spec.mjs';

const mime = {
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const valueText = value => value == null ? '—' : typeof value === 'number'
  ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value) : String(value);

async function slides(brief) {
  const { default: Presentation } = await import('pptxgenjs');
  const deck = new Presentation();
  deck.layout = 'LAYOUT_WIDE';
  deck.author = 'Contact Center';
  deck.title = brief.title;
  deck.theme = { headFontFace: 'Aptos Display', bodyFontFace: 'Aptos', lang: 'en-US' };
  const slide = heading => {
    const page = deck.addSlide();
    page.addText(heading, { x: 0.6, y: 0.35, w: 12.1, h: 0.8, fontSize: 29, bold: true, color: '153A38', fit: 'shrink' });
    page.addText(brief.period, { x: 0.65, y: 1.16, w: 12, h: 0.35, fontSize: 14, color: '405753' });
    page.addText('Contact Center  •  ' + brief.runId, { x: 0.65, y: 7.06, w: 12, h: 0.22, fontSize: 9, color: '526662' });
    return page;
  };
  const cover = slide(brief.title);
  cover.addText(brief.description, { x: 0.65, y: 2.0, w: 11.9, h: 1, fontSize: 21, fit: 'shrink' });
  cover.addText(brief.summary.join('\n'), { x: 0.65, y: 3.25, w: 11.9, h: 3.4, fontSize: 22, breakLine: false, fit: 'shrink', color: '173E37' });
  for (const chart of brief.charts) {
    const page = slide(chart.title);
    page.addImage({ data: 'image/png;base64,' + chart.bytes.toString('base64'), x: 0.65, y: 1.65, w: 12, h: 4.85 });
  }
  function tableSlide(title, caption, table) {
    const page = slide(title);
    page.addText(caption, { x: 0.65, y: 1.65, w: 12, h: 0.65, fontSize: 16, fit: 'shrink' });
    if (!table.length) return;
    const rows = table.map((row, index) => row.map(text => ({
      text,
      options: index === 0 ? { bold: true, color: 'FFFFFF', fill: { color: '18564C' } } : {},
    })));
    page.addTable(rows, { x: 0.65, y: 2.45, w: 12, fontSize: 14, margin: 0.09,
      autoPage: false, color: '153A38', border: { type: 'solid', pt: 0.6, color: 'CADAD5' } });
  }
  if (brief.comparison) tableSlide('Period comparison', brief.comparison.caption, brief.comparison.table);
  tableSlide('Report detail', brief.detail, brief.table);
  const notes = slide('Coverage and interpretation');
  notes.addText(brief.notes.join('\n\n'), { x: 0.65, y: 1.7, w: 12, h: 4.95, fontSize: 18, fit: 'shrink' });
  return Buffer.from(await deck.write({ outputType: 'nodebuffer', compression: true }));
}

async function document(brief) {
  const { Document, Packer, Paragraph, HeadingLevel, ImageRun, Table, TableRow, TableCell } = await import('docx');
  const heading = text => new Paragraph({ text, heading: HeadingLevel.HEADING_2 });
  const children = [new Paragraph({text: brief.title, heading: HeadingLevel.TITLE}), new Paragraph(brief.period),
    new Paragraph(brief.description), heading('Summary'), ...brief.summary.map(text => new Paragraph(text))];
  for (const chart of brief.charts) {
    children.push(heading(chart.title), new Paragraph({ children: [new ImageRun({
      type: 'png', data: chart.bytes, transformation: {width: 595, height: 240},
      altText: { title: chart.title, description: chart.title, name: chart.title },
    })] }));
  }
  function tableSection(title, caption, table) {
    children.push(heading(title), new Paragraph(caption));
    if (!table.length) return;
    children.push(new Table({ rows: table.map((row, i) => new TableRow({ tableHeader: i === 0,
      children: row.map(text => new TableCell({children:[new Paragraph(text)]})),
    })) }));
  }
  if (brief.comparison) tableSection('Period comparison', brief.comparison.caption, brief.comparison.table);
  tableSection('Report detail', brief.detail, brief.table);
  children.push(heading('Coverage and interpretation'), ...brief.notes.map(text => new Paragraph(text)), new Paragraph('Report ID: ' + brief.runId));
  return Packer.toBuffer(new Document({ creator: 'Contact Center', title: brief.title, sections: [{children}] }));
}

// Both formats are briefings of one immutable run. Labels, figures and charts
// come from the same reporting exporter as the dashboard.
export async function officeExport(result, format, sections, renderChart) {
  const {spec, window, runId} = result;
  const summary = sections.find(s => s.id === 'summary').data.rows.map(([label, value, unit]) =>
    label + ': ' + valueText(value) + (unit === 'count' ? '' : ' ' + unit));
  const data = sections.find(s => s.id === 'data' || s.id === 'table')?.data;
  const charts = [];
  for (const section of sections.filter(s => s.chart && result.rows.length).slice(0, 3)) {
    const {bytes} = await renderChart(section.id);
    charts.push({title: section.label, bytes});
  }
  const rowCount = data?.rows.length || 0;
  const sample = data?.rows.slice(0, format === 'pptx' ? 6 : 50) || [];
  const columns = (data?.headers || []).map((label, i) => ({label,i})).filter(({i}) =>
    sample.some(row => row[i] != null && row[i] !== '')).slice(0, 5);
  const table = sample.length && columns.length ? [columns.map(c => c.label), ...sample.map(row => columns.map(c => valueText(row[c.i])))] : [];
  const detail = rowCount ? 'Detail shows ' + sample.length + ' of ' + rowCount + ' groups, with selected columns.' : 'No historical records match this selection.';
  const comparisonData = sections.find(s => s.id === 'comparison')?.data;
  let comparison;
  if (comparisonData) {
    const baseline = result.comparison.baseline.window;
    const rows = comparisonData.rows.slice(0, format === 'pptx' ? 6 : 50);
    comparison = {
      caption: 'Baseline from ' + baseline.from + ' to ' + baseline.to + ' (exclusive). Showing ' + rows.length + ' of ' + comparisonData.rows.length + ' measures.',
      table: [comparisonData.headers, ...rows.map(row => row.map(valueText))],
    };
  }
  const brief = {title:spec.title, period:reportDateLabel(spec,window) + '  ·  ' + spec.timezone, runId,
    description:DATASETS.find(d => d.id === (spec.dataset || 'agent_time'))?.description || 'Historical Contact Center reporting.',
    summary, charts, detail, table, comparison, notes:[result.coverage?.basis, ...(result.warnings || []),
      ...(result.comparison?.notes || []),
      ...(sections.filter(s => s.chart).length > 3 ? ['This briefing includes the first three graphical views.'] : []),
      'Generated from the report snapshot at ' + window.asOf + '.'].filter(Boolean)};
  const bytes = format === 'pptx' ? await slides(brief) : await document(brief);
  if (bytes.length > 12 * 1024 * 1024) throw fail('The briefing exceeds the file limit. Narrow the report.',422);
  return { bytes, type: mime[format] };
}
