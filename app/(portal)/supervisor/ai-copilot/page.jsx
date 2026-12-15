"use client";

import { IconRobot } from "@tabler/icons-react";
import { SupervisorSection } from "@/components/contact-center/SupervisorPageLayout";
import AdministrationChat from "@/components/admin/administration-chat/AdministrationChat";
import { useUiText } from "@/components/i18n/use-ui-text";

export default function CopilotPage() {
  const tUi = useUiText();
  return (
    <SupervisorSection title={tUi("AI Copilot")} icon={IconRobot} className="bg-none">
      <main className="min-h-0 flex-1">
        <AdministrationChat workspace="supervisor" />
      </main>
    </SupervisorSection>
  );
}
