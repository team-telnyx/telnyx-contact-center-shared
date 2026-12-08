"use client";

import { useEffect, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowRight,
  IconKey,
  IconLock,
  IconPlugConnected,
  IconRefresh,
  IconShieldCheck,
} from "@tabler/icons-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";

function MonitorDestinationBadge({ row }) {
  const tUi = useUiText();
  const local = row.state === "local";
  const warning = !local && row.state !== "off";
  const label = local
    ? row.enrolled
      ? tUi("This instance")
      : tUi("Local socket")
    : row.state === "remote"
      ? tUi("Other instance")
      : row.state === "mismatch"
        ? tUi("Secret mismatch")
        : row.state === "off"
          ? tUi("Off")
          : tUi("Unverified");
  return (
    <span
      title={row.currentUrl || undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-[11px] font-medium text-muted-foreground",
        local && row.enrolled && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        warning && "bg-amber-500/10 text-amber-800 dark:text-amber-300",
      )}
    >
      <span className="size-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

function Destination({ title, url, children }) {
  const tUi = useUiText();
  return (
    <div className="min-w-0 rounded-xl border bg-muted/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
        {title}
        {children}
      </div>
      <div dir="ltr" className="mt-2 break-all font-mono text-xs text-muted-foreground">
        {url || tUi("No endpoint")}
      </div>
    </div>
  );
}

function ConfirmChange({ row, enable, onCancel, submit }) {
  const tUi = useUiText();
  const [disconnect, setDisconnect] = useState(false);
  const removable = row.enrolled && row.state === "local" && !row.flowCount && !row.clientDelegation;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent className="max-h-[90dvh] overflow-auto rounded-2xl">
        <AlertDialogHeader>
          <span className="mb-2 grid size-11 place-items-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
            <IconAlertTriangle className="size-6" />
          </span>
          <AlertDialogTitle>
            {enable ? tUi("Switch monitoring to this instance?") : tUi("Stop local monitoring?")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {enable
              ? tUi(
                  "New conversations with {value0} will use this instance. The previous receiver may stop receiving events. Calls already in progress may stay on the previous connection.",
                  { value0: row.name },
                )
              : tUi("Supervisors on this instance will lose live access to calls handled by {value0}.", {
                  value0: row.name,
                })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Destination title={tUi("Current destination")} url={row.currentUrl}>
          <MonitorDestinationBadge row={row} />
        </Destination>
        {enable ? (
          <>
            <Destination title={tUi("New destination")} url={row.targetUrl} />
            <div className="flex gap-3 text-sm text-muted-foreground">
              <IconKey className="size-5 shrink-0" />
              {tUi(
                "The URL and authentication secret reference will be replaced together. Review any external integrations and call flows that use the previous destination.",
              )}
            </div>
          </>
        ) : removable ? (
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <Checkbox className="mt-0.5" checked={disconnect} onCheckedChange={(v) => setDisconnect(v === true)} />
            <span>
              {tUi("Also disconnect the Conversation WebSocket in Telnyx")}
              <span className="mt-1 block text-xs text-muted-foreground">
                {tUi(
                  "Only disconnect if no external integration needs this receiver. The shared secret will be preserved.",
                )}
              </span>
            </span>
          </label>
        ) : (
          <p className="text-sm text-muted-foreground">
            {tUi("The current WebSocket and authentication secret will stay in place.")}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{tUi("Cancel")}</AlertDialogCancel>
          <AlertDialogAction
            data-testid="assistant-monitor-confirm"
            onClick={() => submit(enable, true, disconnect)}
          >
            {enable
              ? tUi("Replace URL and secret")
              : disconnect
                ? tUi("Disable and disconnect")
                : tUi("Stop local monitoring")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function AssistantMonitoringSettings({
  assistantId,
  draftBlocked,
  editorSaving,
  savedSettings,
  onSocketChange,
  onBusyChange,
  onManagedChange,
}) {
  const tUi = useUiText();
  const [row, setRow] = useState(null);
  const [attempt, reload] = useState(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [success, setSuccess] = useState("");
  const url = `/api/admin/ai/assistants/${encodeURIComponent(assistantId)}/monitoring`;
  const savedSignature = JSON.stringify(savedSettings);
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.monitoring) throw new Error(data.error);
        if (!controller.signal.aborted) {
          setRow(data.monitoring);
          onManagedChange(data.monitoring.enrolled && data.monitoring.state === "local");
          setError("");
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err.message || "Unable to verify monitoring settings.");
          onManagedChange((previous) => previous ?? false);
        }
      });
    return () => controller.abort();
  }, [url, attempt, onManagedChange, savedSignature]);
  function refresh() {
    setRow(null);
    setSuccess("");
    setError("");
    reload((value) => value + 1);
  }
  async function save(enabled, confirmed = false, disconnect = false) {
    setConfirm(null);
    setSaving(true);
    onBusyChange(true);
    setSuccess("");
    setError("");
    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, revision: row.revision, confirmed, disconnect }),
      });
      const data = await response.json();
      if (!response.ok || !data.monitoring) throw new Error(data.error);
      const updated = data.monitoring;
      setRow(updated);
      onManagedChange(updated.enrolled && updated.state === "local");
      if (onSocketChange && (disconnect || (enabled && row.state !== "local"))) await onSocketChange();
      setSuccess(enabled ? tUi("Monitoring enabled and verified.") : tUi("Local monitoring stopped."));
    } catch (err) {
      setError(err.message || "Unable to verify monitoring settings.");
    } finally {
      setSaving(false);
      onBusyChange(false);
    }
  }
  if (!row && !error)
    return (
      <Card className="space-y-4 rounded-xl p-5" aria-busy="true" aria-label={tUi("Loading monitoring settings")}>
        <Skeleton className="h-6 w-44" />
        <Skeleton className="h-12 w-full" />
        <div className="grid grid-cols-2 gap-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
        <Skeleton className="h-9 w-3/4" />
      </Card>
    );
  const active = row?.state === "local" && row.enrolled;
  const conflict = row?.state === "remote" || row?.state === "mismatch";
  const disabled =
    !row?.canUpdate || saving || editorSaving || draftBlocked || Boolean(error) || row?.state === "unavailable";
  const enableBlocked = disabled || row?.clientDelegation;
  const toggle = (enabled) => (enabled && !conflict ? save(true) : setConfirm(enabled));
  return (
    <Card className="space-y-5 rounded-xl p-5" data-testid="assistant-monitor-settings" aria-busy={saving}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <IconPlugConnected className="size-5 shrink-0" />
            {tUi("Live monitoring")}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {tUi("Send conversation events to authorized supervisors on this Contact Center instance.")}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          aria-label={tUi("Refresh monitoring settings")}
          disabled={saving}
          onClick={refresh}
        >
          <IconRefresh className="size-4" />
        </Button>
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
          {tUi(error)}
          <Button type="button" size="sm" variant="outline" onClick={refresh}>
            {tUi("Retry")}
          </Button>
        </div>
      )}
      {row && (
        <>
          <label className="flex items-center justify-between gap-4 text-sm font-medium">
            <span>
              {tUi("Enable Conversation WebSocket on this instance")}
              <span className="mt-1 block text-xs font-normal text-muted-foreground">
                {tUi("Changes take effect immediately. Contact Center manages the URL and authentication secret.")}
              </span>
            </span>
            <Switch
              data-testid="assistant-monitor-toggle"
              aria-label={tUi("Enable Conversation WebSocket on this instance")}
              checked={active}
              disabled={active ? disabled : enableBlocked}
              onCheckedChange={toggle}
              className="data-[state=checked]:bg-emerald-600"
            />
          </label>
          {conflict && (
            <div className="flex gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-300">
              <IconAlertTriangle className="size-5 shrink-0" />
              <div>
                <b>
                  {row.state === "remote"
                    ? tUi("The WebSocket points to another destination.")
                    : tUi("The URL matches, but the authentication secret differs.")}
                </b>
                <p className="mt-1 text-xs leading-relaxed">
                  {tUi(
                    "Review the current destination before redirecting new conversations. Your existing call flows or external integrations may depend on it.",
                  )}
                </p>
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,290px),1fr))]">
            <Destination title={tUi("Current destination")} url={row.currentUrl}>
              <MonitorDestinationBadge row={row} />
            </Destination>
            {row.state !== "local" && <Destination title={tUi("This instance")} url={row.targetUrl} />}
          </div>
          <div className="flex items-center gap-3">
            <IconKey className="size-5 shrink-0 text-muted-foreground" />
            <div>
              <div className="text-sm font-medium">{tUi("Authentication secret")}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {tUi("Managed by Contact Center and stored in Telnyx Integration Secrets.")}
              </div>
            </div>
            <IconLock className="ml-auto size-4 shrink-0 text-muted-foreground" />
          </div>
          {active && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
              <span className="font-medium">{tUi("Receiver status")}</span>
              <span
                className={cn(
                  "text-muted-foreground",
                  row.receiver?.connected && "text-emerald-700 dark:text-emerald-300",
                )}
              >
                {!row.receiver
                  ? tUi("Unverified")
                  : row.receiver.connected
                    ? tUi("Connected")
                    : tUi("No active connection")}
              </span>
              {row.receiver?.lastSeenAt && (
                <time dateTime={row.receiver.lastSeenAt} className="basis-full text-muted-foreground">
                  {tUi("Last event received at {value0}", {
                    value0: new Date(row.receiver.lastSeenAt).toLocaleString(tUi.locale),
                  })}
                </time>
              )}
            </div>
          )}
          {row.flowCount > 0 && (
            <p className="text-xs text-muted-foreground">
              {tUi("Local call flows using this assistant: {value0}. Their shared WebSocket will be preserved.", {
                value0: row.flowCount,
              })}
            </p>
          )}
          {row.state === "local" && !active && (
            <p className="text-sm text-muted-foreground">
              {tUi(
                "The receiver is already configured. Enable monitoring to share standalone calls with supervisors.",
              )}
            </p>
          )}
          {row.state === "unavailable" && (
            <p role="alert" className="text-sm text-destructive">
              {tUi("Configure a public WSS address and an event signing secret for this instance.")}
            </p>
          )}
          {row.clientDelegation && (
            <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
              {tUi(
                "This assistant relies on client delegation. Its current WebSocket responder must stay connected.",
              )}
            </p>
          )}
          {draftBlocked && (
            <p className="text-sm text-muted-foreground">
              {tUi("Save or discard your pending WebSocket and delegation edits before changing monitoring.")}
            </p>
          )}
          {!row.canUpdate && (
            <p className="text-xs text-muted-foreground">
              {tUi("You need assistant update permission to change monitoring.")}
            </p>
          )}
          {row.canUpdate && (conflict || (row.enrolled && !active)) && (
            <div className="flex flex-wrap justify-end gap-3 border-t pt-4">
              {row.enrolled && !active && (
                <Button type="button" variant="outline" disabled={disabled} onClick={() => toggle(false)}>
                  {tUi("Stop local monitoring")}
                </Button>
              )}
              {conflict && (
                <Button type="button" disabled={enableBlocked} onClick={() => toggle(true)}>
                  {tUi("Switch to this instance")}
                  <IconArrowRight className="size-4" />
                </Button>
              )}
            </div>
          )}
          <div className="flex gap-3 border-t pt-4 text-xs leading-relaxed text-muted-foreground">
            <IconShieldCheck className="size-5 shrink-0" />
            <span>
              {tUi(
                "Only authorized supervisors can view calls. Configuration does not confirm a live connection. Check the monitoring screen for incoming events.",
              )}
            </span>
          </div>
          {(saving || success) && (
            <p role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
              {saving ? tUi("Verifying monitoring settings…") : success}
            </p>
          )}
          {confirm !== null && (
            <ConfirmChange row={row} enable={confirm} onCancel={() => setConfirm(null)} submit={save} />
          )}
        </>
      )}
    </Card>
  );
}
