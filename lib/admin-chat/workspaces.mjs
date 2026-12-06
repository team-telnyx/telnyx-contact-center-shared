export const workspaces = {
  admin: ['screen:admin.administration-chat','administration_chat:use'],
  supervisor: ['screen:supervisor.ai-copilot','copilot:use'],
  agent: ['screen:agent.ai-copilot','copilot:use'],
};

export const copilotScreens = Object.values(workspaces).map(([screen])=>screen);
export const canOpenCopilot = (can,workspace) =>
  Object.hasOwn(workspaces,workspace) && workspaces[workspace].every(can);
export function defaultWorkspace(can,scopes) {
  const has=(...keys)=>!scopes || keys.some(k=>scopes.has(k));
  if(canOpenCopilot(can,'admin') && has('cc.config.read','cc.admin.read')) return 'admin';
  if(canOpenCopilot(can,'supervisor') && has('cc.supervisor.read','cc.reports.read')) return 'supervisor';
  if(canOpenCopilot(can,'agent') && has('cc.self.read')) return 'agent';
  if(canOpenCopilot(can,'admin') && has('cc.supervisor.read','cc.reports.read')) return 'admin';
  if(has('cc.self.read')) {
    if(canOpenCopilot(can,'supervisor')) return 'supervisor';
    if(canOpenCopilot(can,'admin')) return 'admin';
  }
  if(has('cc.help.read')) return Object.keys(workspaces).find(w=>canOpenCopilot(can,w)) || null;
  return null;
}
const supervisorTools=new Set(['live_queue_activity','list_reporting_queues','generate_queue_report']);
const ownTools=new Set(['my_performance','my_schedule','my_schedule_adherence','list_my_calls','list_my_missed_offers']);
export function workspaceTool(workspace,name,scopes) {
  if(name==='contact_center_help' || name==='my_copilot_access')return !scopes || ['cc.config.read','cc.admin.read','cc.help.read','cc.self.read','cc.supervisor.read','cc.reports.read'].some(k=>scopes.has(k));
  if (workspace === 'supervisor' && ['list_reporting_assistants','generate_assistant_period_report','summarize_assistant_handoffs'].includes(name))
    return !scopes || (scopes.has('cc.reports.read') && scopes.has('cc.assistant.analytics.read'));
  if (['summarize_assistant_handoffs','get_assistant_handoff_reconciliation','propose_assistant_handoff_reconciliation'].includes(name)) return workspace === 'admin' && (!scopes || ['cc.config.read','cc.diagnostics.read','cc.reports.read'].every(k=>scopes.has(k)));
  if (name === 'get_queue_staffing') return workspace !== 'agent' && (!scopes || scopes.has('cc.supervisor.read'));
  if (name === 'list_supervisor_exceptions') return workspace !== 'agent' && (!scopes || (scopes.has('cc.supervisor.read') && scopes.has('cc.reports.read')));
  if (['describe_supervisor_reports','generate_supervisor_report','read_supervisor_report'].includes(name))
    return workspace !== 'agent' && (!scopes || scopes.has('cc.reports.read'));
  if (['export_report_chart','export_report_document'].includes(name))
    return workspace !== 'agent' && (!scopes || (scopes.has('cc.reports.read') && scopes.has('cc.reports.export')));
  if (name === 'generate_image') return workspace === 'admin' && (!scopes || scopes.has('cc.images.generate'));
  if(ownTools.has(name))return ['agent','admin','supervisor'].includes(workspace)&&(!scopes||scopes.has('cc.self.read'));
  if(supervisorTools.has(name))return workspace!=='agent' && (!scopes || scopes.has(name==='live_queue_activity'?'cc.supervisor.read':'cc.reports.read'));
  return workspace==='admin' && (!scopes || scopes.has('cc.config.read') || scopes.has('cc.admin.read'));
}
