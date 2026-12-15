"use client";
import { useState } from "react";
import { UiText } from "@/components/i18n/use-ui-text";
import { AgentDesktop } from "@/components/contact-center/AgentDesktop";
import {
  AgentPageHeader,
  AgentPageShell,
} from "@/components/contact-center/WorkspacePageLayout";

export default function DesktopPage() {
  const [actions, setActions] = useState(null);
  return (
    <AgentPageShell>
      <AgentPageHeader
        title={<UiText>Agent Desktop</UiText>}
        actions={<div className="flex flex-wrap gap-2" ref={setActions} />}
      />
      <AgentDesktop dashboardActions={actions} />
    </AgentPageShell>
  );
}
