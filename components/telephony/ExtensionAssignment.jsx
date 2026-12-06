"use client";
import { useCallback, useEffect, useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useAuth } from "@/components/auth-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";

export async function directoryRequest(url, options) {
  const response = await fetch(url, { cache: "no-store", ...options });
  const body = await response.json().catch(() => ({ error: "Request failed" }));
  if (!response.ok) throw new Error(body.error || "Request failed");
  return body;
}

// Keep the draft in the parent form, including while a tab or section is hidden.
export function useExtensionAssignment(type, targetId, active = true, { createMode = false } = {}) {
  const { can } = useAuth();
  const allowed = Boolean(can?.("extensions:read"));
  const canAssign = Boolean(can?.("extensions:assign"));
  const key = active && (targetId || createMode) ? `${type}:${targetId || "new"}` : null;
  const [snapshot, setSnapshot] = useState(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const data = snapshot?.key === key ? snapshot?.data : null;
  const number = data ? snapshot.number : "";
  const current = data ? snapshot.current : "";

  const [previousKey, setPreviousKey] = useState(key);
  if (previousKey !== key) {
    setPreviousKey(key);
    setSnapshot(null);
    setSearch("");
    setError("");
  }

  const load = useCallback(async signal => {
    if (!key || !allowed) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ type, search, choices: "1" });
      if (targetId) params.set("targetId", targetId);
      const value = await directoryRequest(`/api/admin/extensions?${params}`, { signal });
      if (signal?.aborted) return;
      // Searches refresh availability, never the unsaved selection or its revision.
      setSnapshot(previous => previous?.key === key
        ? { ...previous, data: value }
        : { key, data: value, number: value.current || "", current: value.current || "" });
    } catch (reason) {
      if (!signal?.aborted) setError(reason.message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [key, type, targetId, search, allowed]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => load(controller.signal), 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [load, reloadVersion]);

  const dirty = Boolean(data && canAssign && number !== current);
  function setNumber(value) {
    if (canAssign) setSnapshot(previous => previous?.key === key ? { ...previous, number: value } : previous);
  }
  function markSaved(value = number) {
    setSnapshot(previous => previous?.key === key ? {
      ...previous, current: value, data: { ...previous.data, current: value || null },
    } : previous);
    setError("");
  }
  async function save() {
    if (!dirty || !targetId) return;
    setSaving(true);
    setError("");
    try {
      await directoryRequest("/api/admin/extensions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "assign", type, targetId, number: number || null, expectedNumber: current || null }),
      });
      markSaved();
      return { number, previousNumber: current };
    } catch (reason) {
      setError(reason.message);
      throw reason;
    } finally { setSaving(false); }
  }
  return {
    type, targetId, createMode, allowed, canAssign, data, number, current, search, setSearch, setNumber,
    loading, saving, error, reload: () => setReloadVersion(value => value + 1), save, markSaved, dirty,
    reset: () => { setSnapshot(null); setSearch(""); setError(""); setReloadVersion(value => value + 1); },
    ready: !key || !allowed || Boolean(data),
    payload: dirty ? { number: number || null, expectedNumber: current || null } : undefined,
  };
}

function ExtensionFields({ assignment, onSaved, onNumberChange, disabled = false, standalone = false }) {
  const tUi = useUiText();
  const { type, targetId, createMode, allowed, canAssign, data, number, current, search, setSearch, setNumber, loading, saving, error } = assignment;
  if (!allowed) return null;
  async function save() {
    try {
      const result = await assignment.save();
      if (result) onSaved?.(result);
    } catch { /* The assignment keeps the error and draft for retry. */ }
  }
  return <div className="rounded-xl border bg-card p-4 space-y-3" data-testid={`extension-${type}`}>
    <div><Label>{tUi("Internal extension")}</Label><p className="text-xs text-muted-foreground mt-1">{tUi("One number from the pool assigned to this object category.")}</p></div>
    {!targetId && !createMode ? <p className="text-sm text-muted-foreground">{tUi("Save this object before assigning its extension.")}</p> : <>
      {!data && !error ? <Skeleton className="h-10 w-full" /> : data ? <>
        <p className="text-xs text-muted-foreground">{data.pool ? `${data.pool.name} · ${data.pool.start_number}–${data.pool.end_number}` : tUi("No pool is configured for this object category.")}</p>
        {data.pool ? <div className="flex flex-wrap items-end gap-2">
          <Input className="w-36" aria-label={tUi("Search available extensions")} placeholder={tUi("Find number")} value={search} onChange={event => setSearch(event.target.value)} inputMode="numeric" disabled={disabled || saving} />
          <select aria-label={tUi("Available extension")} className="h-9 min-w-36 rounded-md border bg-background px-3 text-sm" value={number}
            onChange={event => { setNumber(event.target.value); onNumberChange?.(event.target.value); }} disabled={disabled || loading || saving || !canAssign}>
            <option value="">{tUi("Unassigned")}</option>
            {[...new Set([number, current, data.current, ...data.numbers].filter(Boolean))].map(value => <option key={value} value={value}>{value}{value === current ? ` · ${tUi("Current")}` : ""}</option>)}
          </select>
          {standalone ? <Button size="sm" type="button" onClick={save} disabled={disabled || saving || loading || !assignment.dirty}>{saving ? tUi("Saving...") : tUi("Save extension")}</Button> : null}
        </div> : null}
        {loading ? <Skeleton className="h-1 w-full" /> : null}
      </> : null}
      {error ? <div className="space-y-2"><p className="text-sm text-destructive" role="alert">{tUi(error)}</p><Button type="button" variant="outline" size="sm" disabled={loading || disabled} onClick={assignment.reload}>{tUi("Retry")}</Button></div> : null}
    </>}
  </div>;
}

function StandaloneExtensionAssignment({ type, targetId, ...props }) {
  const assignment = useExtensionAssignment(type, targetId);
  return <ExtensionFields {...props} assignment={assignment} standalone />;
}

export default function ExtensionAssignment({ assignment, ...props }) {
  return assignment ? <ExtensionFields {...props} assignment={assignment} /> : <StandaloneExtensionAssignment {...props} />;
}
