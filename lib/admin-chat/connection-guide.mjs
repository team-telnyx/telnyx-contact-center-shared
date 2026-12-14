import { mcpResourceConfig } from './oauth-resource.mjs';
import { workspaceScopes } from './delegated-scopes.mjs';

export const guidePath = '/help/connect-mcp';
export const registrationPath = '/register';

export function connectionGuide(authz, env = process.env) {
  const service = mcpResourceConfig(env);
  return {
    enabled: Boolean(service),
    resource: service?.resource ?? null,
    issuer: service?.issuer ?? null,
    registrationEndpoint: service?.native ? service.issuer + registrationPath : null,
    scopes: workspaceScopes(authz.can, authz.workspace),
    workspace: authz.workspace,
    documentation: guidePath,
  };
}
