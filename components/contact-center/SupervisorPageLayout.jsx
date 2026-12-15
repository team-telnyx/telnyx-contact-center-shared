"use client";

import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { RefreshCw } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  WorkspacePageHeader as SupervisorPageHeader,
  WorkspacePageShell as SupervisorPageShell,
} from "./WorkspacePageLayout";

export { SupervisorPageHeader, SupervisorPageShell };
export {
  supervisorPageShellClass,
  supervisorPurplePageShellClass,
  WorkspacePageContent as SupervisorPageContent,
} from "./WorkspacePageLayout";

const subscribeToHydration = () => () => {};

// Read the section from browser history and preferences only after hydration.
export function SupervisorRailContent({ children }) {
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  return ready ? (
    children
  ) : (
    <SupervisorPageShell>
      <Skeleton className="h-20 shrink-0" />
      <div className="flex min-h-0 flex-1 gap-3 p-3" aria-busy="true">
        <Skeleton className="w-24 rounded-2xl" />
        <Skeleton className="flex-1 rounded-2xl" />
      </div>
    </SupervisorPageShell>
  );
}

export function initialRailSection(items, storageKey, fallback) {
  const requested = new URLSearchParams(window.location.search).get("section");
  if (items.some((item) => item.id === requested)) return requested;
  try {
    const saved = localStorage.getItem(storageKey);
    if (items.some((item) => item.id === saved)) return saved;
  } catch {
    // The browser may block storage.
  }
  return fallback;
}

const ActionTarget = createContext(undefined);

// The active report owns its handlers and loading state, even when embedded.
export function SupervisorSection({ children, actions, className, ...header }) {
  const [target, setTarget] = useState(null);
  return (
    <SupervisorPageShell className={className}>
      <SupervisorPageHeader
        {...header}
        actions={
          <>
            <div className="contents" ref={setTarget} />
            {actions}
          </>
        }
      />
      <ActionTarget.Provider value={target}>{children}</ActionTarget.Provider>
    </SupervisorPageShell>
  );
}

export function SupervisorActions({ children }) {
  const target = useContext(ActionTarget);
  // Shared filters stay inline outside the supervisor workspace.
  if (target === undefined) return children;
  return target ? createPortal(children, target) : null;
}

export function SupervisorRefresh({ onClick, loading, disabled, ...props }) {
  const tUi = useUiText();
  return (
    <SupervisorActions>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={onClick}
        disabled={loading || disabled}
        {...props}
      >
        <RefreshCw className={loading ? "animate-spin" : undefined} />
        {tUi("Refresh")}
      </Button>
    </SupervisorActions>
  );
}
