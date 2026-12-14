"use client";
import { useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useAuth } from "@/components/auth-provider";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useMfa } from "@/components/auth/MfaChallenge";

export function AccountStatus({ user: u }) {
  const tUi = useUiText(),
    expired = u.activation_expired;
  let state = "Active",
    tone = "text-green-600";
  if (u.locked) {
    state = "Locked";
    tone = "text-red-600";
  } else if (u.account_stage === "suspended") {
    state = "Suspended";
    tone = "text-muted-foreground";
  } else if (expired && !u.verified) {
    state = "Activation expired";
    tone = "text-red-600";
  } else if (u.attention) {
    state = u.verified ? "Action required" : "Activation required";
    tone = "text-red-600";
  } else if (u.invite_status === "pending" || u.activation_method) {
    state =
      u.invite_status === "pending"
        ? "Invitation sent"
        : u.account_stage === "password"
          ? "Password change required"
          : "Pending activation";
    tone = "text-amber-600";
  } else if (!u.verified) {
    state = "Activation required";
    tone = "text-red-600";
  } else if (!u.active) {
    state = "Disabled";
    tone = "text-muted-foreground";
  } else if (u.mfa_required && !u.enrolled) {
    state = "MFA setup required";
    tone = "text-amber-600";
  }
  return (
    <Badge variant="outline" className={tone + " max-w-full whitespace-normal text-left"}>
      {tUi(state)}
    </Badge>
  );
}
const names = {
  invite: "Email invitation",
  temporary: "Generate temporary password",
  code: "Generate activation code",
  whatsapp: "WhatsApp OTP",
  sms: "SMS OTP",
  call: "Voice OTP",
  inactive: "Create inactive account",
};
export function Method({ value, onChange, caps, create = false }) {
  const tUi = useUiText();
  if (!caps) return <Skeleton className="h-10" />;
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={tUi("Activation method")} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {[
          ...(create && caps.mail ? ["invite"] : []),
          "code",
          "temporary",
          ...(caps.activation || []),
          ...(create ? ["inactive"] : []),
        ].map((m) => (
          <SelectItem key={m} value={m}>{tUi(names[m])}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
export function Grant({ grant, close }) {
  const tUi = useUiText();
  if (!grant) return null;
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent>
        <DialogTitle>
          {tUi(grant.method === "temporary" ? "Temporary password" : "Account activation")}
        </DialogTitle>
        <DialogDescription>
          {tUi("Open Activate account on the sign-in page and set a new password.")}{" "}
          {tUi("Valid for (hours)")} {grant.hours}
        </DialogDescription>
        {grant.value ? (
          <>
            <code className="block rounded bg-muted p-3 text-center select-all">{grant.value}</code>
            <p className="text-sm">{tUi("This secret is shown once. Share it through a secure channel.")}</p>
            <Button variant="outline" onClick={() => navigator.clipboard.writeText(grant.value)}>
              {tUi("Copy")}
            </Button>
          </>
        ) : (
          <p>
            {tUi("The user can now request a verification code.")} {tUi(names[grant.method])}
          </p>
        )}
        <Button onClick={close}>{tUi("Done")}</Button>
      </DialogContent>
    </Dialog>
  );
}
export function AccountActions({ id, caps, refresh, grant }) {
  const tUi = useUiText(),
    { can } = useAuth(),
    mfa = useMfa();
  const [method, choose] = useState("code"),
    [msg, set] = useState(""),
    [busy, wait] = useState(false);
  async function send(action, label) {
    if (!confirm(tUi(label) + "? " + tUi("Confirm you verified the identity of this user."))) return;
    wait(true);
    set("");
    try {
      const res = await mfa.request("/api/admin/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id, method }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      if (data.grant) grant(data.grant);
      set(tUi("Done"));
      refresh?.();
      window.dispatchEvent(new Event("cc-inbox"));
    } catch (e) {
      set(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="grid gap-3">
      {can("users:activation.manage") && (
        <>
          <Method value={method} onChange={choose} caps={caps} />
          <Button
            type="button"
            disabled={busy}
            onClick={() => send("activate", "Issue activation and revoke sessions")}
          >
            {tUi("Issue activation and revoke sessions")}
          </Button>
        </>
      )}
      {can("users:recovery.manage") && (
        <div className="flex flex-wrap gap-2">
          {Object.entries({
            unlock: "Unlock",
            revoke: "Revoke sessions",
            resetMfa: "Reset MFA and issue activation code",
            suspend: "Suspend account",
          }).map(([id, label]) => (
            <Button
              type="button"
              disabled={busy}
              size="sm"
              key={id}
              variant="outline"
              onClick={() => send(id, label)}
            >
              {tUi(label)}
            </Button>
          ))}
        </div>
      )}
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
      {mfa.dialog}
    </div>
  );
}
