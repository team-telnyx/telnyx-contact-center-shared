import { withPermission } from '@/lib/authz/guard';
import { dispatchWfm } from '@/lib/wfm/api.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Shared guard accepts both browser sessions and existing mobile Bearer tokens.
// The dispatcher performs a second, operation-specific permission/scope check.
export const GET = withPermission('authenticated', (request, context) => dispatchWfm(request, context, withPermission));
export const POST = withPermission('authenticated', (request, context) => dispatchWfm(request, context, withPermission));
export const PUT = withPermission('authenticated', (request, context) => dispatchWfm(request, context, withPermission));
