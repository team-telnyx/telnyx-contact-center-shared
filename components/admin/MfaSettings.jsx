"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { ChevronRight, LogIn, Mail, RotateCcw, ShieldCheck, Smartphone, UserPlus } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { enabledChannels } from "@/lib/mfa/channels.mjs";
import { useMfa } from "@/components/auth/MfaChallenge";
import { notify } from "@/components/ToastNotify";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import AccountSettings from "./AccountSettings";

const path = "/api/admin/system-settings/mfa";

async function read(response) {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Cannot load authentication settings.");
  return { ...data, countries: data.countries.join(", ") };
}

// The overview, header action and editor share a draft across section changes.
export function useSecuritySettings() {
  const mfa = useMfa();
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(null);
  const load = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    return fetch(path, { cache: "no-store", signal: controller.signal })
      .then(read)
      .then(data => {
        if (controller.signal.aborted) return;
        setForm(data);
        setError("");
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(reason.message);
      });
  }, []);
  useEffect(() => {
    load();
    return () => request.current?.abort();
  }, [load]);

  const hasPhone =
    form &&
    (enabledChannels(form).length > 0 ||
      ["registration", "activation", "recovery"].some((key) => form.security[key].length));
  const canSave = !!form && !saving;
  async function save() {
    if (!canSave) return;
    if (hasPhone && !form.countries.trim()) {
      const field = document.getElementById("mfa-countries");
      field?.focus();
      field?.reportValidity();
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await mfa.request(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const written = await read(response);
      setForm((current) => ({ ...current, ...written }));
      await load();
      notify({ title: "Authentication settings saved.", variant: "success" });
    } catch (reason) {
      setError(reason.message);
      notify({ title: "Save failed", description: reason.message, variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  function edit(patch) {
    setForm((current) => ({ ...current, ...patch }));
    setError("");
  }
  return { form, edit, hasPhone, saving, error, load, save, canSave, dialog: mfa.dialog };
}

export function SecurityOverview({ controller, onSelect }) {
  const tUi = useUiText();
  const { form, error } = controller;
  if (!form && error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {tUi(error)}
      </p>
    );
  // Keep the overview at one to three columns based on the space left by the sidebar.
  const layout = { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, max(15rem, 30%)), 1fr))" };
  if (!form)
    return (
      <div className="grid min-w-0 gap-2" style={layout}>
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton className="h-16 w-full" key={index} />
        ))}
      </div>
    );
  const s = form.security;
  const items = [
    ["registration", UserPlus, "Self-registration", s.mode !== "admin", "text-sky-600 dark:text-sky-300"],
    [
      "activation",
      Smartphone,
      "Telnyx Verify",
      form.phoneReady && form.profileId,
      "text-violet-600 dark:text-violet-300",
    ],
    ["signin", LogIn, "Google sign-in", s.google && form.googleReady, "text-blue-600 dark:text-blue-300"],
    ["mfa", ShieldCheck, "Authenticator app", form.totp, "text-emerald-600 dark:text-emerald-300"],
    ["recovery", RotateCcw, "Recovery codes", s.recoveryCodes, "text-amber-600 dark:text-amber-300"],
    ["email", Mail, "Email notifications", form.mail, "text-teal-600 dark:text-teal-300"],
  ];
  return (
    <div className="grid min-w-0 gap-2" style={layout}>
      {items.map(([id, Icon, title, enabled, tone]) => (
        <button
          type="button"
          key={id}
          aria-controls="system-settings-editor"
          onClick={() => onSelect(id)}
          className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-start text-sm hover:bg-muted focus-visible:outline-ring"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="flex items-center gap-2 text-muted-foreground">
              <Icon className={"size-4 shrink-0 " + tone} />
              {tUi(title)}
            </span>
            <span className="mt-1 block font-medium">
              {tUi(enabled ? "Configured" : "Off or unavailable")}
            </span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
        </button>
      ))}
    </div>
  );
}

export default function MfaSettings({ controller }) {
  const tUi = useUiText();
  const { form, edit, saving, error, load, hasPhone } = controller;
  return (
    <>
      {error && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-destructive/40 p-3 text-sm [overflow-wrap:anywhere]"
        >
          <p className="text-destructive">{tUi(error)}</p>
          <Button variant="outline" type="button" onClick={load}>
            {tUi("Reload settings")}
          </Button>
        </div>
      )}
      {!form && !error && (
        <div className="space-y-4">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-40 w-full" />
          ))}
        </div>
      )}
      {form && (
        <fieldset disabled={saving} className="w-full min-w-0 space-y-4 [overflow-wrap:anywhere]">
          <AccountSettings form={form} edit={edit} hasPhone={hasPhone} saving={saving} />
        </fieldset>
      )}
    </>
  );
}
