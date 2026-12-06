import { changes } from './change-adapters.mjs';
import { canOpenCopilot } from './workspaces.mjs';

export function workspaceScopes(allowed, workspace) {
  if (!canOpenCopilot(allowed, workspace)) return [];
  const scopes = ['cc.help.read'];
  if (allowed('agent:self') || allowed('workforce:self')) scopes.push('cc.self.read');
  if (workspace !== 'agent') {
    if (allowed('monitor:read')) scopes.push('cc.supervisor.read');
    if (['reports:read', 'reports:ai', 'screen:supervisor.ai-reporting'].every(allowed)) scopes.push('cc.reports.read');
  }
  if (scopes.includes('cc.reports.read') && allowed('reports:export')) scopes.push('cc.reports.export');
  if (workspace === 'supervisor' && scopes.includes('cc.reports.read') && ['ai_assistants:read','ai_insights:read'].every(allowed))
    scopes.push('cc.assistant.analytics.read');
  if (workspace === 'admin') {
    scopes.push('cc.config.read');
    if (allowed('ai_models:read')) scopes.push('cc.images.generate');
    if(allowed('interactions_history:read') || allowed('logging:read') || allowed('roles:read'))scopes.push('cc.diagnostics.read');
    const writable = Object.values(changes).filter((change) => change.permissions.every(allowed));
    if ((allowed('queues:read') && allowed('queues:update')) || writable.length) scopes.push('cc.config.propose');
    if (writable.some((change) => change.provider)) scopes.push('cc.provider.manage');
  }
  return scopes;
}
