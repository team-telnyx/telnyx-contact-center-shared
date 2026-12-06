"use client";

import { useEffect, useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Select, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { SpeechSelectContent } from "./SpeechCatalogSelect";

export function SpeechSecretSelect({ value, onChange, placeholder, emptyLabel, clearLabel, bearerOnly = false, defaultRef }) {
  const tUi = useUiText();
  const [identifiers, setIdentifiers] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/integration-secrets", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (response.status === 403 && bearerOnly) { setIdentifiers(defaultRef ? [defaultRef] : []); return; }
        if (!response.ok || !data.ok || !Array.isArray(data.secrets)) throw new Error();
        setIdentifiers(data.secrets.filter(secret => !bearerOnly || secret.type === "bearer").map(secret => secret.identifier).filter(Boolean));
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    load();
    return () => controller.abort();
  }, [bearerOnly, defaultRef]);

  if (failed) return <p role="alert" className="text-sm text-destructive">{tUi("Something went wrong. Please try again or contact your administrator.")}</p>;
  if (!identifiers) return <Skeleton className="h-9 w-full" />;

  // Keep saved references visible even if the current account no longer lists them.
  const options = [...new Set([...identifiers, ...(value ? [value] : [])])];
  return <Select value={value ? `ref:${value}` : ""} onValueChange={option => onChange(option === "clear" ? "" : option.slice(4))}>
    <SelectTrigger aria-label={placeholder} className="w-full"><SelectValue placeholder={placeholder} /></SelectTrigger>
    <SpeechSelectContent>
      {clearLabel && options.length > 0 && <SelectItem value="clear">{clearLabel}</SelectItem>}
      {options.map(identifier => <SelectItem key={identifier} value={`ref:${identifier}`}>{identifier}</SelectItem>)}
      {!options.length && <p className="p-2 text-sm text-muted-foreground">{emptyLabel}</p>}
    </SpeechSelectContent>
  </Select>;
}
