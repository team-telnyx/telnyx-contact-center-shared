import { withPermission, requirePermission } from '@/lib/authz/guard';
import { dispatchReporting } from '@/lib/ai-reporting/api.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const handle = (request, context, authz) => dispatchReporting(request, context, authz, permission => requirePermission(permission, { request }));
export const GET = withPermission('reports:read', handle);
export const POST = withPermission('reports:read', handle);

export const DELETE = withPermission('reports:read', handle);
