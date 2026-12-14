"use client";

import { useCallback, useEffect, useState } from "react";
import { signOut } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Skeleton } from "@/components/ui/skeleton";
import { directoryRequest } from "./ExtensionAssignment";
import { automaticLoginStation } from "@/lib/telephony/login-station.mjs";
import { takeOverWebRtcPhone } from "@/lib/telephony/webrtc-takeover-client";
import CompactPhonePicker from "./CompactPhonePicker";
import {
  adoptStationRegistration,
  browserVoiceDeviceId,
  resetVoiceEndpoint,
  setVoiceLoginChoice,
} from "@/lib/telephony/endpoint-client";

const stationsPath = "/api/telephony/stations";

export default function PhoneSelection() {
  const tUi = useUiText(),
    router = useRouter();
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(null);

  const choose = useCallback(
    async (station, { automatic = false, signal } = {}) => {
      if (!automatic) setPicker((previous) => (previous?.error ? {} : previous));
      const result =
        station?.can_take_over && !automatic
          ? await takeOverWebRtcPhone(station)
          : await directoryRequest(stationsPath, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal,
              body: JSON.stringify({
                stationId: station?.id,
                kind: station?.kind || "none",
                deviceId: browserVoiceDeviceId(),
                automatic: automatic || undefined,
              }),
            });
      if (signal?.aborted) return;
      if (!result?.choice) throw new Error("Request failed");
      resetVoiceEndpoint();
      setVoiceLoginChoice(result.choice);
      if (result.registration) adoptStationRegistration(result);
      router.replace("/");
      router.refresh();
    },
    [router],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function start() {
      const data = await directoryRequest(stationsPath, { signal }).catch(() => null);
      if (signal.aborted) return;
      const station = data && automaticLoginStation(data);
      if (!station) {
        // With no initial inventory, the picker loads and handles errors itself.
        setPicker({ data });
        return;
      }
      try {
        await choose(station, { automatic: true, signal });
      } catch (error) {
        // A lease may have changed since discovery. Refresh the manual picker
        // without retrying an automatic claim on its periodic inventory updates.
        if (!signal.aborted) setPicker({ error: error.message });
      }
    }
    start();
    return () => controller.abort();
  }, [choose]);

  if (!picker)
    return (
      <div role="status" aria-label={tUi("Loading stations")} className="space-y-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-10 w-full" />
      </div>
    );

  return (
    <div
      className="flex max-h-[min(640px,calc(100svh-300px))] min-h-80 flex-col gap-4"
      data-testid="login-phone-selection"
    >
      <header className="shrink-0 space-y-2">
        <p className="flex items-center gap-1.5 text-xs font-medium text-emerald-400">
          <Check className="size-4" />
          {tUi("Signed in")}
        </p>
        <h1 className="text-xl font-semibold">{tUi("Choose your phone")}</h1>
        <p className="text-sm text-muted-foreground">
          {tUi("Choose the phone you want to use for this session.")}
        </p>
      </header>
      {picker.error && (
        <p role="alert" className="text-sm text-destructive">
          {tUi(picker.error)}
        </p>
      )}
      <CompactPhonePicker
        initial
        initialData={picker.data}
        busy={busy}
        setBusy={setBusy}
        onChoose={choose}
        onCancel={async () => {
          await signOut({ redirect: false });
          window.location.replace("/signin");
        }}
      />
    </div>
  );
}
