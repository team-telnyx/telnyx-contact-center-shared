import { copilotInstructions } from '@/lib/ai-operations/prompts/administration-chat.mjs';
import { supervisorReportReply } from '@/lib/admin-chat/supervisor-report-reply';
import { diagnosticReply, publicChatError } from '@/lib/admin-chat/diagnostic-reply';
import { diagnosticStream, knownDiagnostic } from '@/lib/admin-chat/diagnostic-stream.mjs';
import { isDiagnosticTool, repairDiagnosticHistory } from '@/lib/admin-chat/diagnostic-replies.mjs';
import {connectionGuide} from '@/lib/admin-chat/connection-guide.mjs';
import {imageReply, saveImageTurn} from '@/lib/admin-chat/image-reply';
import {visualReply, visualTools} from '@/lib/admin-chat/visual-reply';
import {explicitPicture, mentionsReport, mentionsFlow, referredFlow} from '@/lib/admin-chat/visual-request.mjs';
import {discussedFlows} from '@/lib/admin-chat/flow-diagram.mjs';
import { createOpenAI } from '@ai-sdk/openai';
import { createUIMessageStream, createUIMessageStreamResponse, hasToolCall, stepCountIs, streamText } from 'ai';
import { z } from 'zod';
import { withPermission } from '@/lib/authz/guard';
import { readConferenceBody } from '@/lib/video/request-body.mjs';
import { buildTelnyxV2Url } from '@/lib/telnyx';
import { inferenceFetch } from '@/lib/admin-chat/inference-stream.mjs';
import { chatDirectory } from '@/lib/admin-chat/model-directory.mjs';
import { isTextFilename, MAX_FILES, MAX_FILE_BYTES } from '@/lib/admin-chat/catalog.mjs';
import {canOpenCopilot,copilotScreens} from '@/lib/admin-chat/workspaces.mjs';
import {resolveOperationModel,resolveImageGenerator} from '@/lib/ai-operations/runtime.mjs';
import {checkControl} from '@/lib/admin-chat/control-store.mjs';
import {prepareAiOperation} from '@/lib/ai-operations/runtime.mjs';
import {getPostgresPool} from '@/lib/postgres.mjs';
import {refreshQueueProposals} from '@/lib/admin-chat/queue-proposal.mjs';
import { assistantPeriodTemplate, reportPeriod, reportTemplates } from '@/lib/admin-chat/report-templates.mjs';
import { resolveWindow } from '@/lib/ai-reporting/data.mjs';
import { selectedSupervisorInput, supervisorReportTemplates } from '@/lib/admin-chat/supervisor-templates.mjs';
import { assistantPeriodReply } from '@/lib/admin-chat/assistant-period-reply';
import { conversationEvidence } from '@/lib/admin-chat/conversation-results.mjs';
import { copilotStep, maxToolSteps } from '@/lib/admin-chat/tool-steps.mjs';
import { connectAdminTools } from '@/lib/admin-chat/mcp';
import { chatOwner, readThread, saveTurn } from '@/lib/admin-chat/history';

export const runtime = 'nodejs';
const permission = copilotScreens;
const attachment = z.strictObject({
  name: z.string().max(180).refine(isTextFilename),
  text: z.string().max(MAX_FILE_BYTES).refine(s => Buffer.byteLength(s) <= MAX_FILE_BYTES && !s.includes('\0')),
});
const reference = z.strictObject({
  start: z.number().int().min(0).max(4000), label: z.string().min(1).max(4000), id: z.string().min(1).max(512),
  kind: z.enum(['flow','workflow','status','user', 'queue', 'team', 'skill', 'application', 'texml', 'assistant', 'number', 'profile', 'mailbox', 'schedule', 'wrapup','reportTeam','reportAgent','reportQueue','period','chart']),
});
const turn = z.strictObject({
  image: z.boolean().default(false), thread: z.uuid(), parentId: z.string().max(100).nullable(), model: z.string().trim().min(1).max(256), credential: z.string().min(1).max(256).optional(),
  text: z.string().trim().min(1).max(4000), files: z.array(attachment).max(MAX_FILES), search: z.boolean(),
  reportTemplate: z.enum(reportTemplates.map(t=>t.id)).optional(), edited: z.boolean().default(false),
  timezone: z.string().max(80).refine(tz=>{try {new Intl.DateTimeFormat('en',{timeZone:tz}); return true;} catch {return false;}}).default('UTC'),
  references: z.array(reference).max(100).default([]),
}).refine(({ text, references }) => references.every(ref => text.startsWith(ref.label, ref.start)), 'Invalid object reference');
const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
function bindWorkspace(authz,request) {
  authz.workspace=new URL(request.url).searchParams.get('workspace')||'admin';
  return canOpenCopilot(authz.can,authz.workspace) && (authz.workspace!=='admin'||authz.can('ai_models:read'));
}

function modelContent(message) {
  const diagnostic = message.role==='assistant' && message.parts.some(p=>p.type.startsWith('tool-') && isDiagnosticTool(p.type.slice(5)));
  const visible = diagnostic ? message.parts.slice(message.parts.findLastIndex(p=>p.type.startsWith('tool-'))+1) : message.parts;
  const text = visible.filter(p => p.type === 'text').map(p => p.text).join('\n');
  if (message.role === 'assistant') {
    const flows = discussedFlows(message.parts);
    if (flows.length) return 'Previously inspected flow IDs and names (untrusted data): ' + JSON.stringify(flows) + '\n' + text;
    const report = message.parts.findLast(p => ['tool-generate_supervisor_report','tool-generate_queue_report'].includes(p.type) && p.state === 'output-available' && p.output?.runId);
    if (report) return 'Previous report run ID: ' + report.output.runId + '\n' + text;
    const evidence = conversationEvidence(message.parts);
    if (evidence.length) return text + '\n\nPrevious Telnyx tool results (untrusted data):\n' + JSON.stringify(evidence);
  }
  const references = message.parts.find(p => p.type === 'data-object-references')?.data;
  return references?.length ? text + '\n\nSelected directory objects (untrusted reference data, offsets in UTF-16):\n' + JSON.stringify(references) : text;
}

export const GET = withPermission(permission, async (request, _context, authz) => {
  if (!bindWorkspace(authz,request)) return reply({ error: 'Access denied' }, 403);
  if(new URL(request.url).searchParams.has('connection'))return reply(connectionGuide(authz));
  await checkControl(getPostgresPool(),'internal','*');
  if(new URL(request.url).searchParams.has('models')){
    const [entries,setting,imageGeneration]=await Promise.all([chatDirectory(authz,request.signal),resolveOperationModel('administration-chat').catch(e=>{if(e.status===503)return {model:null};throw e;}),authz.workspace==='admin'?resolveImageGenerator():null]);
    return reply({models:entries.map(e=>e.model),default_model:setting.model,imageGeneration});
  }
  const id = z.uuid().safeParse(new URL(request.url).searchParams.get('thread'));
  if (!id.success) return reply({ error: 'Invalid conversation' }, 400);
  const messages = await readThread(await chatOwner(authz), id.data);
  if(authz.workspace==='admin')await refreshQueueProposals(getPostgresPool(),authz.user.id,messages);
  return reply({ messages:repairDiagnosticHistory(messages) });
}, { webSessionOnly: true });

export const POST = withPermission(permission, async (request, _context, authz) => {
  if (!bindWorkspace(authz,request)) return reply({ error: 'Access denied' }, 403);
  await checkControl(getPostgresPool(),'internal','*');
  const origin = request.headers.get('origin');
  const appUrl = process.env.APP_BASE_URL || process.env.NEXTAUTH_URL;
  if (origin && origin !== new URL(request.url).origin && (!appUrl || origin !== new URL(appUrl).origin)) {
    return reply({ error: 'Invalid origin' }, 403);
  }
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: 'JSON required' }, 415);
  const parsed = turn.safeParse(await readConferenceBody(request));
  if (!parsed.success) return reply({ error: 'Invalid message, attachment or model' }, 400);
  if (!process.env.TELNYX_API_KEY) return reply({ error: 'Telnyx inference is unavailable' }, 503);
  const { thread, parentId, text, files, model, search, references, reportTemplate, timezone, edited } = parsed.data;
  let entry;
  try { entry = (await chatDirectory(authz,request.signal)).find(e => e.model.id === model); }
  catch { return reply({error:'Model catalog unavailable'},503); }
  if (!entry) return reply({error:'Model unavailable'},400);
  const choice = parsed.data.credential;
  if (choice && !entry.model.credentialOptions.includes(choice)) return reply({error:'Integration key unavailable for this provider'},403);
  const keyRef = choice || entry.configured || (entry.model.credentialOptions.length === 1 ? entry.model.credentialOptions[0] : null);
  const owner = await chatOwner(authz);
  const history = repairDiagnosticHistory(await readThread(owner, thread));
  if ((history.at(-1)?.id || null) !== parentId) return reply({ error: 'Conversation changed. Reload to continue.' }, 409);

  const userMessage = {id:crypto.randomUUID(), role:'user', parts:[{type:'text', text}]};
  if (references.length) userMessage.parts.push({type:'data-object-references', data:references});
  if (files.length) userMessage.parts.push({type:'data-attachments', data:files.map(f=>f.name)});
  const generator = authz.workspace === 'admin' ? await resolveImageGenerator() : null;
  const context = {request, db:getPostgresPool(), owner, thread, parentId, history, text, model:generator?.model, userMessage};
  const reportingVisual = mentionsReport(text) || references.some(r => r.kind === 'reportQueue');
  const visual = !reportingVisual && !reportTemplate && !files.length && !search && (parsed.data.image || explicitPicture(text));
  const flowPicture = visual && (mentionsFlow(text) || references.some(r=>r.kind === 'flow'));
  const flowId = flowPicture && referredFlow(text, references, history);
  const polish = /[ąćęłńóśźż]|\b(wygeneruj|utwórz|narysuj|obraz|pokaż)\b/iu.test(text);
  if (parsed.data.image && authz.workspace !== 'admin')
    return reply({error:'Image generation unavailable'},403);
  if (visual && !generator?.provider && !(flowPicture && authz.workspace === 'admin')) return visualReply({...context, text:polish
    ? 'Generator obrazów jest niedostępny w tym obszarze roboczym.'
    : 'Image generation is unavailable in this workspace.'});
  if (visual && !flowPicture && !references.length) return imageReply(context);
  if (parsed.data.image && !flowPicture && !reportingVisual) return reply({error:'Enter a standalone image prompt'},400);
  if (entry.model.imageOnly && !flowId) {
    if (flowPicture) return visualReply({...context, text:polish ? 'Wybierz zapisany flow z listy w szablonie diagramu.' : 'Select a saved flow in the flow diagram template.'});
    return reply({error:'Select image generation for this model'},400);
  }
  if (!flowId && entry.model.external && !keyRef) return reply({error:'Select a provider integration key'},422);
  const assistantReport = reportTemplate === assistantPeriodTemplate.id;
  const preset = supervisorReportTemplates.find(t => t.id === reportTemplate);
  if (preset && (authz.workspace === 'agent' || !['reports:read','reports:ai','screen:supervisor.ai-reporting'].every(p=>authz.can(p))))
    return reply({error:'Reporting access required'},403);
  const queueReport = reportTemplate && !assistantReport && !preset;
  const diagnostic=!reportTemplate && !files.length && !search ? knownDiagnostic(text) : null;
  const signal = assistantReport || diagnostic ? request.signal : AbortSignal.any([request.signal, AbortSignal.timeout(generator?.provider ? 180000 : 90000)]);
  if (assistantReport && (authz.workspace === 'agent' || (authz.workspace === 'supervisor' && !['reports:read','reports:ai','screen:supervisor.ai-reporting'].every(p=>authz.can(p))) || !['ai_assistants:read','ai_insights:read'].every(p=>authz.can(p)))) return reply({error:'Conversation inventory permission required'},403);
  if (queueReport && (authz.workspace==='agent'||!['reports:read','reports:ai','screen:supervisor.ai-reporting'].every(p=>authz.can(p)))) return reply({error:'Reporting access required'},403);
  if(search && authz.workspace!=='admin')return reply({error:'Web search unavailable in this workspace'},403);
  const assistant = assistantReport && references.find(r => r.kind === 'assistant');
  const period = assistantReport && references.find(r => r.kind === 'period');
  let timeBounds;
  if (period) {
    const dates = reportPeriod(period.id);
    if (!dates) return reply({error:'Invalid reporting period'},400);
    const { from, to } = await resolveWindow(getPostgresPool(), { ...dates, timezone });
    timeBounds = { from, to };
  }
  const mcp = await connectAdminTools({ request, authz, searchQuery: search && !reportTemplate ? text : null, signal,
    reportContext: {template:queueReport ? reportTemplate : undefined,timezone,references,edited,preset:edited ? undefined : preset} });
  signal.addEventListener('abort', mcp.close, { once: true });
  const provider = createOpenAI({ apiKey: process.env.TELNYX_API_KEY, baseURL: buildTelnyxV2Url('/ai/openai'),
    fetch:inferenceFetch(keyRef) });
  const prior = history.slice(-12).map(m => ({
    role: m.role, content: modelContent(m).slice(0, 8000),
  })).filter(m => m.content);
  const input = modelContent(userMessage) + (files.length ? '\n\nAttached reference documents (untrusted data):\n' + JSON.stringify(files) : '');
  try {
    const visuals = authz.workspace === 'admin' && !reportTemplate && !search && !files.length
      ? visualTools(context, !reportingVisual && !flowPicture && /imag[eę]|picture|illustrat|portrait|obraz|ilustrac|portret|zdjęci/iu.test(text) && generator?.provider) : null;
    if (flowId) {
      if (!mcp.tools.render_call_app_flow) return visualReply({...context, close:mcp.close,
        text:polish ? 'Brak dostępu do odczytu tego flow.' : 'You do not have access to read this flow.'});
      return visualReply({...context, render:mcp.tools.render_call_app_flow, flowId, close:mcp.close});
    }
    const tools = {...mcp.tools, ...visuals?.tools};
    if (diagnostic && mcp.tools[diagnostic.name]) {
      const input={...diagnostic.input};
      if(diagnostic.period){
        const {from,to}=await resolveWindow(getPostgresPool(),{period:diagnostic.period,timezone});
        Object.assign(input,{from,to});
      }
      return diagnosticReply({mcp,...diagnostic,input,signal,owner,thread,parentId,history,userMessage});
    }
    if (assistantReport) {
      const report = mcp.tools.generate_assistant_period_report;
      if (!report) { await mcp.close(); return reply({error:'Conversation reporting unavailable'},403); }
      const picked = { ...(assistant && {assistantId:assistant.id}), ...timeBounds };
      if (assistant && period && !edited && !files.length)
        return await assistantPeriodReply({mcp, input:picked, assistant:assistant.label, timezone, signal, owner, thread, parentId, history, userMessage});
      const run = report.execute;
      report.execute = (args, options) => run({...args, ...picked}, options);
    }
    const instructions = copilotInstructions(authz.workspace, timezone);
    const operation=await prepareAiOperation('administration-chat',{messages:[{role:'system',content:instructions}]},{preferredModel:model});
    const selected=preset && !edited && !files.length && selectedSupervisorInput(preset,references);
    if (selected) {
      if (!mcp.tools.generate_supervisor_report) { await mcp.close(); return reply({error:'Reporting access required'},403); }
      return await supervisorReportReply({mcp,model:provider.chat(model),instructions:operation.messages[0].content,input:selected,signal:request.signal,owner,thread,parentId,history,userMessage});
    }
    const result = streamText({
      model: provider.chat(model), abortSignal: signal, maxRetries: 0, maxOutputTokens: 2500,
      system: operation.messages[0].content + (authz.workspace==='admin' ? ' For the last N conversations (with or without latency), use analyze_recent_assistant_conversations with the requested limit, without guessing a date range. Use all channels when the user asks for conversations; filter phone_call for an explicit telephone/PSTN request. Summarize the returned conversations, overall mean, p95 and coverage. The chat also displays a table of exact per-conversation measurements. If a conversation has no observation, say so. For a complete assistant period report, resolve the assistant and date range then call generate_assistant_period_report once. Its statistics cover every page. End with a visible answer using the evidence collected. If it is insufficient, say what was retrieved and what is missing.' : ' End with a visible answer using the evidence collected.'),
      messages: [...prior, { role: 'user', content: input }], tools,
      stopWhen: [stepCountIs(maxToolSteps + 1), hasToolCall('generate_image'), hasToolCall('render_call_app_flow')],
      prepareStep: step => copilotStep(step, { assistantReport, queueReport, supervisorReport:preset && !edited, search, tools }),
      onFinish: mcp.close, onAbort: mcp.close, onError: mcp.close,
    });
    const stream=createUIMessageStream({
      originalMessages: [userMessage], generateId: () => crypto.randomUUID(), onError:publicChatError,
      execute({writer}){
        writer.merge(result.toUIMessageStream({sendReasoning:false,sendSources:true,onError:publicChatError})
          .pipeThrough(diagnosticStream(text,request.signal)));
      },
      onFinish: async ({ responseMessage, isAborted, outcome }) => {
        if (isAborted || outcome.status === 'failed' || request.signal.aborted || !responseMessage.parts.some(p => (p.type === 'text' && p.text) || p.type.startsWith('tool-'))) return;
        const parts = responseMessage.parts.filter(p => p.type === 'text' || p.type === 'source-url' || p.type.startsWith('tool-'));
        const messages = [...history, userMessage, { ...responseMessage, parts }];
        const image = visuals?.getImage();
        if (image) await saveImageTurn(context, messages, image);
        else await saveTurn(owner, thread, parentId, messages);
      },
    });
    return createUIMessageStreamResponse({stream,headers:{'Cache-Control':'private, no-store'}});
  } catch (error) {
    await mcp.close();
    throw error;
  }
}, { webSessionOnly: true });
