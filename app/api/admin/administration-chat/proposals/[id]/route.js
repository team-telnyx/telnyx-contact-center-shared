import { z } from 'zod';
import { toolScope,visibleIds } from '@/lib/admin-chat/tool-scope.mjs';
import { withPermission, requirePermission } from '@/lib/authz/guard';
import { getPostgresPool } from '@/lib/postgres.mjs';
import { applyQueueDescription } from '@/lib/admin-chat/queue-proposal.mjs';

const proposalRequest = withPermission(
  'screen:admin.administration-chat',
  async (request, { params }, authz) => {
    if (!authz.can('administration_chat:use') || !authz.can('ai_models:read'))
      return new Response(null, { status: 403 });
    const origin = request.headers.get('origin');
    if (
      request.method !== 'GET' &&
      ![request.url, process.env.APP_BASE_URL, process.env.NEXTAUTH_URL]
        .filter(Boolean)
        .some((value) => new URL(value).origin === origin)
    )
      return new Response(null, { status: 403 });
    const read = await requirePermission('queues:read', { request, webSessionOnly:true }),
      write = await requirePermission('queues:update', { request, webSessionOnly:true });
    const db=getPostgresPool();
    const effective=async(grant,key)=>{const ids=visibleIds(await toolScope(grant.scope,grant.access,key,db,grant.user),'queueIds');return {restricted:ids!==null,queueIds:ids};};
    const [readScope,writeScope]=await Promise.all([effective(read,'queues:read'),effective(write,'queues:update')]);
    const { id } = await params;
    if (!z.uuid().safeParse(id).success) return new Response(null, { status: 400 });
    if (request.method === 'GET') {
      const {
        rows: [proposal],
      } = await getPostgresPool().query(
        `SELECT id,queue_id,description,old_description,applied_at IS NOT NULL AS applied,declined_at IS NOT NULL AS declined,expires_at<=now() AS expired
         FROM cc_chat_queue_proposals WHERE id=$1 AND user_id=$2`,
        [id, authz.user.id],
      );
      if (!proposal || [readScope,writeScope].some(scope=>scope.queueIds && !scope.queueIds.includes(proposal.queue_id))) {
        return new Response(null, { status: 404 });
      }
      return Response.json(proposal, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    return Response.json(
      await applyQueueDescription(
        getPostgresPool(),
        authz.user.id,
        id,
        readScope,
        writeScope,
        request.method === 'POST',
      ),
      {
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  },
  { webSessionOnly: true },
);

export { proposalRequest as POST, proposalRequest as GET, proposalRequest as DELETE };
