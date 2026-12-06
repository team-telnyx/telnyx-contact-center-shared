import { AdminPageShell } from '@/components/contact-center/WorkspacePageLayout';
import AdministrationChat from '@/components/admin/administration-chat/AdministrationChat';

export default async function AdministrationChatPage({ searchParams }) {
  const { proposal,operation } = await searchParams;
  return (
    <AdminPageShell className="bg-none">
      <AdministrationChat operationId={typeof operation === 'string' ? operation : null} proposalId={typeof proposal === 'string' ? proposal : null} />
    </AdminPageShell>
  );
}
