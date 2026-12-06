import { WorkspacePageShell } from '@/components/contact-center/WorkspacePageLayout';
import AdministrationChat from '@/components/admin/administration-chat/AdministrationChat';

export default function CopilotPage() {
  return <WorkspacePageShell variant="agent" className="bg-none"><AdministrationChat workspace="agent" /></WorkspacePageShell>;
}
