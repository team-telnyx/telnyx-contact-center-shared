import { withPermission } from '@/lib/authz/guard';
import { handleVisualMedia } from '@/lib/ai/visual-media.mjs';
export const dynamic = 'force-dynamic';
export const GET = withPermission(["interactions:read", "ai_insights:read", "agent:self"],
  (request, _context, authz) => handleVisualMedia(request, authz),
  { route: '/api/contact-center/visual-media', elevated: ['monitor:read', 'ai_insights:read'] });
