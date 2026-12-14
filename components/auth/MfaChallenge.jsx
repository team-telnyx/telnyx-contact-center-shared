"use client";

import { useEffect, useState } from "react";
import {
  ShieldCheck,
  Smartphone,
  MessageSquareText,
  MessageCircle,
  PhoneCall,
  Mail,
  KeyRound,
} from "lucide-react";
import { phoneChannels, validCode } from "@/lib/mfa/channels.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import OtpInput from "./OtpInput";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

async function post(input) {
  const response = await fetch("/api/auth/mfa", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Verification failed.");
  return result;
}

export function MfaChallenge({ initial, onVerified, onCancel }) {
  const tUi = useUiText();
  const [step, setStep] = useState(initial);
  const [selected, setSelected] = useState(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [delay, setDelay] = useState(0);

  useEffect(() => {
    if (initial) return;
    let active = true;
    post({ action: "resume" })
      .then((result) => {
        if (active) setStep(result);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [initial]);

  useEffect(() => {
    if (!delay) return;
    const timer = setTimeout(() => setDelay(delay - 1), 1000);
    return () => clearTimeout(timer);
  }, [delay]);

  async function select(method) {
    setBusy(true);
    setError("");
    setCode("");
    try {
      setSelected(await post({ challenge: step.challenge, action: "select", method }));
    } catch (e) {
      setError(e.message);
    } finally {
      if (phoneChannels.includes(method) || method === "email") setDelay(60);
      setBusy(false);
    }
  }

  async function verify(e) {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await post({
        action: "verify",
        challenge: step.challenge,
        method: selected.method,
        code,
      });
      await onVerified(result.proof);
    } catch (e) {
      setError(e.message);
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  const choices = {
    whatsapp: [
      MessageCircle,
      tUi("Send WhatsApp code"),
      tUi("Enter the WhatsApp code sent to your mobile ending in"),
    ],
    sms: [MessageSquareText, tUi("Send SMS code"), tUi("Enter the SMS code sent to your mobile ending in")],
    call: [
      PhoneCall,
      tUi("Call me with a code"),
      tUi("Enter the code read aloud on the call to your mobile ending in"),
    ],
    email: [Mail, tUi("Send email code")],
    recovery: [KeyRound, tUi("Use recovery code")],
  };
  const backup = selected?.method === "recovery";
  const phone = phoneChannels.includes(selected?.method);
  return (
    <div className="space-y-4">
      {!step && !error && <Skeleton className="h-24 w-full" />}
      {step && !selected && (
        <div className="space-y-3">
          {step.methods.includes("totp") && (
            <Button
              className="w-full"
              variant="outline"
              disabled={busy}
              onClick={() => select("totp")}
              type="button"
            >
              <Smartphone />
              {tUi("Authenticator app")}
            </Button>
          )}
          {[...phoneChannels, "email", "recovery"]
            .filter((method) => step.methods.includes(method))
            .map((method) => {
              const [Icon, label] = choices[method];
              return (
                <Button
                  key={method}
                  className="w-full"
                  variant="outline"
                  disabled={busy || delay > 0}
                  onClick={() => select(method)}
                  type="button"
                >
                  <Icon />
                  {label}
                </Button>
              );
            })}
          {delay > 0 && (
            <p className="text-center text-sm text-muted-foreground">
              {tUi("Request another code in")} {delay}s
            </p>
          )}
        </div>
      )}
      {selected && (
        <form onSubmit={verify} className="space-y-4 text-center">
          {selected.qr && (
            <div className="space-y-2">
              <p className="text-sm">
                {tUi("Scan this QR code with your authenticator app, then enter its first code.")}
              </p>
              {/* Keep the secret local. Never send the QR through an image optimizer. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={selected.qr}
                alt={tUi("Authenticator setup QR code")}
                width="224"
                height="224"
                className="mx-auto rounded-md"
              />
              <details className="text-sm">
                <summary className="cursor-pointer">{tUi("Enter setup key manually")}</summary>
                <code className="block break-all p-2 select-all">{selected.setupKey}</code>
              </details>
            </div>
          )}
          {backup ? (
            <p>{tUi("Enter a single-use recovery code.")}</p>
          ) : selected.method === "email" ? (
            <p>{tUi("Enter the code sent to your verified email. It expires in five minutes.")}</p>
          ) : phone ? (
            <p className="text-sm">
              {choices[selected.method][2]} •••{selected.lastDigits}. {tUi("It expires in five minutes.")}
            </p>
          ) : (
            !selected.qr && (
              <p className="text-sm">{tUi("Enter a fresh code from your authenticator app.")}</p>
            )
          )}
          {backup ? (
            <Input
              aria-label={tUi("Recovery code")}
              autoComplete="off"
              pattern="[A-Fa-f0-9]{24}"
              maxLength={24}
              className="h-12 text-center font-mono text-lg"
              placeholder={tUi("Recovery code")}
              autoFocus
              required
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/[^a-f0-9]/gi, ""))}
            />
          ) : (
            <OtpInput value={code} onChange={setCode} disabled={busy} invalid={!!error} />
          )}
          <Button type="submit" className="w-full" disabled={busy || !validCode(selected.method, code)}>
            <ShieldCheck />
            {tUi("Verify and continue")}
          </Button>
          {(phone || selected.method === "email") && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy || delay > 0}
              onClick={() => select(selected.method)}
            >
              {selected.method === "call" ? tUi("Call again") : tUi("Resend code")}
              {delay > 0 && " (" + delay + "s)"}
            </Button>
          )}
          {step.methods.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setSelected(null);
                setError("");
              }}
            >
              {tUi("Use another method")}
            </Button>
          )}
        </form>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {tUi(error)}
        </p>
      )}
      <Button className="w-full" type="button" variant="ghost" disabled={busy} onClick={onCancel}>
        {tUi("Cancel")}
      </Button>
    </div>
  );
}

export function useMfa() {
  const tUi = useUiText();
  const [pending, setPending] = useState(null);
  function prompt(step) {
    return new Promise((resolve, reject) => setPending({ step, resolve, reject }));
  }
  async function request(url, options) {
    const response = await fetch(url, options);
    if (response.status !== 403) return response;
    const data = await response
      .clone()
      .json()
      .catch(() => null);
    if (!data?.mfaRequired) return response;
    const proof = await prompt(data);
    return fetch(url, { ...options, body: JSON.stringify({ ...JSON.parse(options.body), proof }) });
  }
  function cancel() {
    pending?.reject(new Error(tUi("Verification cancelled.")));
    setPending(null);
  }
  const dialog = pending && (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent overlayClassName="z-[120]" className="z-[121] max-h-[90dvh] overflow-y-auto sm:max-w-sm">
        <DialogTitle>{tUi("Verify your identity")}</DialogTitle>
        <DialogDescription>{tUi("Use a one-time code to continue.")}</DialogDescription>
        <MfaChallenge
          key={pending.step.challenge}
          initial={pending.step}
          onCancel={cancel}
          onVerified={(proof) => {
            setPending(null);
            pending.resolve(proof);
          }}
        />
      </DialogContent>
    </Dialog>
  );
  return { request, dialog, prompt };
}
