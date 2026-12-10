"use client";
import { useUiText } from "@/components/i18n/use-ui-text";

import { MessageCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { IconForms, IconGitBranch, IconLogout, IconRoute } from "@tabler/icons-react";
import { SectionRail, SECTION_RAIL_WIDTH } from "@/components/ui/section-rail";

const AUTOMATION_ITEMS = [
  { id: "call-app-flows", label: "Call & App Flows", icon: IconRoute, href: "/admin/call-flows" },
  { id: "workflows", label: "Workflows", icon: IconGitBranch, href: "/admin/workflows" },
  { id: "forms", label: "Forms", icon: IconForms, href: "/admin/forms" },
];

const EXIT = { id: "exit", label: "Exit", icon: IconLogout, tone: "exit" };
const COPILOT = { id: "copilot", label: "AI Copilot", icon: MessageCircle };

export function AutomationsSectionPage({
  activeId, children, onNavigate, editor = false, exitHref, copilotOpen, onToggleCopilot,
}) {
  const tUi = useUiText();
  const router = useRouter();

  function navigate(id) {
    if (editor && id === "copilot") return onToggleCopilot?.();
    const section = AUTOMATION_ITEMS.find(item => item.id === (editor ? activeId : id));
    const target = editor && exitHref ? exitHref : section?.href;
    if (!target) return;
    if (onNavigate) onNavigate(target);
    else router.push(target);
  }

  return (
    <main
      className={`grid min-h-0 flex-1 gap-3 overflow-hidden p-3 ${editor ? "max-lg:!grid-cols-[80px_minmax(0,1fr)]" : ""}`}
      style={{ gridTemplateColumns: `${SECTION_RAIL_WIDTH} minmax(0,1fr)` }}
    >
      {editor ? (
        <SectionRail
          fixedItems={[EXIT]}
          items={onToggleCopilot ? [COPILOT] : []}
          activeId={copilotOpen ? "copilot" : null}
          onSelect={navigate}
          ariaLabel={tUi("Automations sections")}
        />
      ) : (
        <SectionRail
          items={AUTOMATION_ITEMS}
          activeId={activeId}
          onSelect={navigate}
          ariaLabel={tUi("Automations sections")}
          screenGroup="admin.automations"
        />
      )}
      <section className="min-h-0 min-w-0 overflow-y-auto pr-1">{children}</section>
    </main>
  );
}
