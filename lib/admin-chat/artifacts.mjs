import { z } from 'zod';
import { assertResultAccess, reportingAccess, canReportDataset } from '../ai-reporting/access.mjs';
import { readRun } from '../ai-reporting/store.mjs';
import { flowDiagram } from './flow-diagram.mjs';
import { flowPng } from './flow-image.mjs';

const denied = () => Object.assign(Error('Reporting permission required'), {status:403});

// Only the transport carries bytes. Internal chat gets small, persistable
// identifiers and downloads through the existing session-authorized export route.
export function artifactContent({ metadata, bytes, type, filename }) {
  const content = [{type:'text', text:JSON.stringify(metadata)}];
  if (!bytes) return {content};
  const blob = bytes.toString('base64');
  if (type === 'image/png') content.push({type:'image', mimeType:type, data:blob});
  else content.push({type:'resource', resource:{uri:'cc-report://exports/'+encodeURIComponent(filename), mimeType:type, blob}});
  return {content};
}

export function reportExportCommands(db, owner, scopeFor, external) {
  async function render({runId, format, widget}) {
    const access = async () => {
      await scopeFor('reports:ai');
      await scopeFor('reports:export');
      return Promise.all(['reports:ai', 'reports:export'].map(permission =>
        reportingAccess(db, owner, permission)));
    };
    const initial = await access();
    const result = await readRun(db, runId, owner, initial[0].scopeHash);
    const check = async permissions => {
      for (const current of permissions) {
        if (initial[0].scopeHash !== current.scopeHash || !canReportDataset(current, result.spec.dataset || 'agent_time'))
          throw denied();
        await assertResultAccess(db, result, current.scope);
      }
    };
    await check(initial);
    const view = format === 'png' ? widget || result.spec.charts.find(c => !['pivot','table'].includes(c)) : 'report';
    if (!view || (format==='png' && (!result.spec.charts.includes(view) || ['table','pivot'].includes(view))))
      throw Object.assign(Error('Select a graphical view from the report, or generate a report with a chart first.'), {status:422});
    const filename = 'contact-center-'+runId+'.'+format;
    const metadata = {runId, format, widget:view, filename, title:result.spec.title};
    let file = {};
    if (external) {
      const {exportReport} = await import('../ai-reporting/exports.mjs');
      file = await exportReport(result, format, view);
    }
    await check(await access());
    return {metadata, filename, ...file};
  }
  return {
    export_report_chart: {
      family:'reporting', artifact:true,
      description:'Return the actual PNG chart from an authorized report run. Use generate_queue_report or generate_supervisor_report first for requested statistics. Supply the run ID and optionally a configured chart kind.',
      schema:z.strictObject({runId:z.uuid(), widget:z.string().max(80).optional()}),
      run: args => render({...args, format:'png'}),
    },
    export_report_document: {
      family:'reporting', artifact:true,
      description:'Create a downloadable PowerPoint presentation (.pptx) or Word briefing (.docx) from an owned, authorized Contact Center report run, including the reporting window, summary, charts, figures and coverage notes. Generate the requested report first or use its previously returned run ID.',
      schema:z.strictObject({runId:z.uuid(), format:z.enum(['pptx','docx'])}), run:render,
    },
  };
}

export function flowImageCommand(inspect, external, checkScope) {
  return { family:'voice', requiredFamilies:['images'], artifact:true, schema:inspect.schema,
    description:'Render the actual saved Call or App Flow by exact ID as a visual diagram. For a named flow first use list_call_app_flows. External MCP clients receive a PNG including branches and loops.',
    async run(args) {
      const flow = await inspect.run(args);
      const metadata = flowDiagram(flow);
      const bytes = external ? await flowPng(flow) : undefined;
      if (checkScope) await checkScope(args.id);
      return {metadata, type:'image/png', bytes};
    },
  };
}
