"use client";
import { useEffect, useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMfa } from "@/components/auth/MfaChallenge";

const path = "/api/user/mfa";

export default function MfaMethods() {
  const tUi = useUiText();
  const mfa = useMfa();
  const [codes, setCodes] = useState([]);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    fetch(path, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Cannot load verification methods.");
        return response.json();
      })
      .then((data) => {
        if (active) setStatus(data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [revision]);

  async function add(method) {
    setBusy(true);
    setError("");
    try {
      async function begin(proof) {
        const response = await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ method, proof }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Verification failed.");
        return data;
      }
      const proof = await mfa.prompt(await begin());
      await mfa.prompt(await begin(proof));
      setStatus(null);
      setRevision((value) => value + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!status && !error) return <Skeleton className="mt-4 h-20 w-full" />;
  if (status && !status.enabled) return null;
  const labels = { whatsapp: tUi("WhatsApp"), sms: tUi("SMS"), call: tUi("Voice call") };
  const addLabels = {
    email: tUi("Add verified email"),
    totp: tUi("Add authenticator app"),
    whatsapp: tUi("Verify mobile via WhatsApp"),
    sms: tUi("Verify mobile via SMS"),
    call: tUi("Verify mobile via voice call"),
  };
  return (
    <section className="mt-5 space-y-3 border-t pt-5 text-sm">
      <h3 className="font-semibold">{tUi("Two-step verification")}</h3>
      {status?.totp && <p>{tUi("Authenticator app connected")}</p>}
      {status?.channels.length > 0 && (
        <p>
          {status.channels.map((method) => labels[method]).join(", ")} · •••{status.phone}
        </p>
      )}
      {status?.available.some((method) => method !== "totp") && (
        <p className="text-muted-foreground">
          {tUi("Verify your mobile once to use all phone channels enabled by your administrator.")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {status && !status.phone && !status.totp && !status.email ? (
          <p>{tUi("Sign in again to set up verification.")}</p>
        ) : (
          status?.available.map((method) => (
            <Button key={method} type="button" variant="outline" disabled={busy} onClick={() => add(method)}>
              {addLabels[method]}
            </Button>
          ))
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {tUi(error)}
        </p>
      )}
      {status?.email && <p>{tUi("Email verification connected")}</p>}
      {status?.recoveryCodes && (status.phone || status.totp || status.email) && (
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={async () => {
            if (!window.confirm(tUi("Replace all existing recovery codes?"))) return;
            setBusy(true);
            try {
              const res = await mfa.request(path, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ method: "codes" }),
              });
              const data = await res.json();
              if (!res.ok) throw Error(data.error);
              setCodes(data.codes);
            } catch (e) {
              setError(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {tUi("Generate recovery codes")}
        </Button>
      )}
      {!!codes.length && (
        <div className="space-y-2">
          <p>{tUi("Save these single-use codes now. They will not be shown again.")}</p>
          <pre className="select-all text-xs">{codes.join("\n")}</pre>
          <a
            className="underline"
            download="recovery-codes.txt"
            href={"data:text/plain," + encodeURIComponent(codes.join("\n"))}
          >
            {tUi("Download codes")}
          </a>{" "}
          <Button type="button" variant="outline" onClick={() => setCodes([])}>
            {tUi("Done")}
          </Button>
        </div>
      )}
      {mfa.dialog}
    </section>
  );
}
