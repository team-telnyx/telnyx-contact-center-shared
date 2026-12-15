"use client";
import { useUiText } from "@/components/i18n/use-ui-text";
import { SupervisorRefresh } from "./SupervisorPageLayout";
import { ChannelFilter } from "./InteractionChannel";

export default function MonitoringFilters({ channel, onChannelChange, onRefresh, loading = false, status, children }) {
  const tUi = useUiText();
  return <div role="region" aria-label={tUi("Monitoring filters")} data-testid="monitoring-filters" className="shrink-0 rounded-2xl border border-border/70 bg-card p-3 shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3"><ChannelFilter value={channel} onChange={onChannelChange} />{children}</div>
      <div className="ml-auto flex items-center gap-3">
        {status && <span className="text-xs text-muted-foreground" aria-live="polite">{tUi(status)}</span>}
        <SupervisorRefresh onClick={onRefresh} loading={loading} />
      </div>
    </div>
  </div>;
}
