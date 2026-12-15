"use client";
import { useUiText } from "@/components/i18n/use-ui-text";
import DashboardWorkspace from "./DashboardWorkspace";
import MultichannelDashboard from "./MultichannelDashboard";

export function AgentDashboard({ actions, draftRef, ...props }) {
  const tUi = useUiText();
  return (
    <DashboardWorkspace
      scope="agent"
      title={tUi("My performance")}
      actions={actions}
      draftRef={draftRef}
    >
      {(cards) => <MultichannelDashboard personal cards={cards} {...props} />}
    </DashboardWorkspace>
  );
}
export default AgentDashboard;
