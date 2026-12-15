"use client";
import { useState } from "react";
import { KeyRound, LogIn, Mail, RotateCcw, ShieldCheck, Smartphone, UserPlus } from "lucide-react";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useUiText } from "@/components/i18n/use-ui-text";
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_MINIMUM } from "@/lib/accounts/password-limits.mjs";
import { enabledChannels, phoneChannels } from "@/lib/mfa/channels.mjs";

function SecurityCard({ id, title, icon: Icon, children }) {
  const tUi = useUiText();
  return (
    <section
      id={"security-" + id}
      aria-labelledby={"security-heading-" + id}
      tabIndex={-1}
      className="min-w-0 scroll-mt-2 space-y-3 rounded-xl border bg-card p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <h3 id={"security-heading-" + id} className="flex items-center gap-2 text-sm font-semibold">
        <Icon className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
        {tUi(title)}
      </h3>
      {children}
    </section>
  );
}

export default function AccountSettings({ form, edit, hasPhone, saving }) {
  const tUi = useUiText(),
    s = form.security,
    sender = s.sender,
    [test, setTest] = useState("");
  const update = (patch) =>
    edit({
      security: {
        ...s,
        ...patch,
        ...(patch.google === false || patch.verifyMobile === true ? { googleSignup: false } : {}),
      },
    });
  const change = (patch) => update({ sender: { ...sender, ...patch } });
  const pick = (title, value, choices, onChange) => (
    <div className="grid min-w-0 grid-cols-1 gap-1.5 text-sm">
      <label id={"security-field-" + title.replaceAll(" ", "-")}>{tUi(title)}</label>
      <Select disabled={saving} value={value} onValueChange={onChange}>
        <SelectTrigger
          aria-labelledby={"security-field-" + title.replaceAll(" ", "-")}
          className="h-auto min-h-9 w-full min-w-0 text-start whitespace-normal [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:whitespace-normal"
        >
          <SelectValue placeholder={tUi(choices[0][1])} />
        </SelectTrigger>
        <SelectContent className="w-[var(--radix-select-trigger-width)]">
          {choices
            .filter(([id]) => id)
            .map(([id, text]) => (
              <SelectItem key={id} value={id} className="whitespace-normal [overflow-wrap:anywhere]">
                {tUi(text)}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
    </div>
  );
  const switchRow = (title, checked, onCheckedChange, disabled = false) => (
    <label className="flex min-w-0 items-center justify-between gap-3 text-sm">
      <span className="min-w-0">{tUi(title)}</span>
      <Switch disabled={disabled} checked={checked} onCheckedChange={onCheckedChange} />
    </label>
  );
  const toggle = (key, title, disabled = false) =>
    switchRow(title, s[key], (value) => update({ [key]: value }), disabled && !s[key]);
  const numeric = (key, title, min, max) => (
    <label className="grid min-w-0 grid-cols-[minmax(0,1fr)_5rem] items-center gap-3 text-sm">
      <span>{tUi(title)}</span>
      <Input
        type="number"
        min={min}
        max={max}
        value={s[key]}
        onChange={(e) => update({ [key]: Number(e.target.value) })}
      />
    </label>
  );
  const channels = { whatsapp: "WhatsApp", sms: "SMS", call: "Voice" };
  const signInLabels = {
    whatsapp: "WhatsApp via Telnyx Verify",
    sms: "SMS via Telnyx Verify",
    call: "Voice call via Telnyx Verify",
  };
  async function send() {
    setTest("Sending…");
    try {
      const res = await fetch("/api/admin/system-settings/mfa", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ test: true }),
      });
      setTest(
        res.ok ? "Test submitted to your email address." : "Email test failed. Check the saved sender.",
      );
    } catch {
      setTest("Email test failed.");
    }
  }
  return (
    <>
      <SecurityCard id="registration" icon={UserPlus} title="Registration">
        {pick(
          "Registration mode",
          s.mode,
          [
            ["admin", "Administrator only"],
            ["approval", "Self-registration with approval"],
            ["automatic", "Automatic activation"],
          ],
          (mode) => update({ mode, ...(mode === "admin" ? { googleSignup: false } : {}) }),
        )}
        {s.mode !== "admin" && (
          <>
            {pick(
              "Work email verification",
              s.verifyEmail,
              [
                ["otp", "Email code"],
                ["link", "Email link"],
                ["off", "Phone only (requires approval)"],
              ],
              (verifyEmail) => update({ verifyEmail }),
            )}
            {toggle("verifyMobile", "Require mobile verification")}
            <p className="text-sm text-muted-foreground">
              {tUi(
                "Only allowed domains can register. Choose phone channels under Activation. Automatic activation requires a verified email.",
              )}
            </p>
          </>
        )}
      </SecurityCard>
      <SecurityCard id="activation" icon={Smartphone} title="Activation">
        <p className="text-sm">
          {tUi("Choose Verify channels independently of sign-in. Enter allowed country codes below.")}
        </p>
        {["registration", "activation", "recovery"].map((key) => (
          <fieldset key={key} className="min-w-0 space-y-2 border-b pb-3">
            <legend className="text-sm font-medium capitalize">{tUi(key)}</legend>
            <div className="grid grid-cols-3 gap-1">
              {phoneChannels.map((channel) => (
                <label
                  key={channel}
                  className="flex min-w-0 flex-col items-center justify-end gap-1.5 text-center text-xs"
                >
                  <span>{tUi(channels[channel])}</span>
                  <Switch
                    aria-label={tUi(key) + " " + tUi(channels[channel])}
                    checked={s[key].includes(channel)}
                    onCheckedChange={(enabled) =>
                      update({ [key]: enabled ? [...s[key], channel] : s[key].filter((x) => x !== channel) })
                    }
                  />
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        {hasPhone && (
          <div className="min-w-0 space-y-2 border-b pb-3">
            <label htmlFor="mfa-countries" className="text-sm">
              {tUi("Allowed destinations for all Verify channels")}
            </label>
            <Input
              required
              pattern=".*\S.*"
              id="mfa-countries"
              placeholder="PL, DE"
              value={form.countries}
              onChange={(event) => edit({ countries: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              {tUi("Use two-letter country codes. Saving creates or reuses a dedicated Verify profile.")}
            </p>
            {form.profileId && (
              <p className="text-xs">
                {tUi("Saved Verify profile")} <code className="block break-all">{form.profileId}</code>
              </p>
            )}
          </div>
        )}
        {numeric("grantHours", "Temporary password and activation code lifetime (hours)", 1, 24)}
      </SecurityCard>
      <SecurityCard id="signin" icon={LogIn} title="Sign-in">
        {toggle("google", "Google sign-in", !form.googleReady)}
        {toggle(
          "googleSignup",
          "Allow registration with Google",
          s.mode === "admin" || !s.google || s.verifyMobile,
        )}
        {toggle("workspace", "Require a matching Google Workspace domain")}
        {toggle("exemptAgents", "Exempt agents from mandatory MFA")}
      </SecurityCard>
      <SecurityCard id="mfa" icon={ShieldCheck} title="Multi-factor authentication">
        {switchRow("Email OTP for agents", form.email, (email) => edit({ email }), !form.mail && !form.email)}
        {switchRow("Authenticator app", form.totp, (totp) => edit({ totp }))}
        <p className="text-xs text-muted-foreground">
          {tUi("Scan a QR code to register an app that generates codes offline.")}
        </p>
        <div className="space-y-3 border-t pt-3">
          {phoneChannels.map((channel) => (
            <div key={channel}>
              {switchRow(signInLabels[channel], form[channel], (enabled) => edit({ [channel]: enabled }))}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            {tUi(
              "Users choose a channel for their registered mobile number. Codes expire after five minutes.",
            )}
          </p>
          {form.whatsapp && (
            <p className="text-xs text-muted-foreground">
              {tUi("WhatsApp uses the default Telnyx Verify sender and template.")}
            </p>
          )}
          {form.sms && (
            <p className="text-xs text-muted-foreground">
              {tUi("Check that each destination supports the SMS sender ID Telnyx.")}
            </p>
          )}
        </div>
        <p className="rounded-lg bg-muted/40 p-3 text-xs">
          {enabledChannels(form).length || form.email || form.totp
            ? tUi(
                "Users covered by the policy must verify at their next sign-in. Existing sessions stay active.",
              )
            : tUi("All methods are off. Sign-in will not require a second factor.")}
        </p>
      </SecurityCard>
      <SecurityCard id="passwords" icon={KeyRound} title="Passwords">
        {numeric("minLength", "Minimum length without MFA", MIN_PASSWORD_LENGTH, MAX_PASSWORD_MINIMUM)}
        {numeric("mfaLength", "Minimum length with MFA", MIN_PASSWORD_LENGTH, MAX_PASSWORD_MINIMUM)}
        {numeric("history", "Prevent reuse of recent passwords", 0, 5)}
        {toggle("complexity", "Require upper and lower case, a number and a symbol")}
      </SecurityCard>
      <SecurityCard id="recovery" icon={RotateCcw} title="Recovery">
        {toggle("emailReset", "Email recovery for verified addresses")}
        {toggle("recoveryCodes", "Allow single-use recovery codes")}
        <p className="text-sm">
          {tUi(
            "Choose phone recovery channels under Activation. Administrator assistance is always available.",
          )}
        </p>
      </SecurityCard>
      <SecurityCard id="email" icon={Mail} title="Email">
        {pick(
          "System email notifications",
          sender.mode,
          [
            ["legacy", "Automatic technical inbox"],
            ["custom", "Verified sending domain"],
            ["disabled", "Disabled"],
          ],
          (mode) => change({ mode }),
        )}
        {sender.mode === "custom" && (
          <>
            {pick(
              "Sending domain",
              sender.domainId || "",
              [["", "Select a verified domain"], ...(form.domains || []).map((d) => [d.id, d.name])],
              (domainId) =>
                change({
                  domainId,
                  from: domainId ? "noreply@" + form.domains.find((d) => d.id === domainId).name : "",
                }),
            )}
            {!form.domains?.length && (
              <p role="alert">{tUi("Verify a domain in Email Channel → Domain & DNS first.")}</p>
            )}
            {[
              ["name", "Sender name"],
              ["from", "Sender address"],
              ["replyTo", "Reply-to address (optional)"],
            ].map(([key, title]) => (
              <label key={key} className="grid min-w-0 grid-cols-1 gap-2 text-sm">
                {tUi(title)}
                <Input value={sender[key] || ""} onChange={(e) => change({ [key]: e.target.value })} />
              </label>
            ))}
          </>
        )}
        <Button
          className="h-auto w-full whitespace-normal"
          variant="outline"
          type="button"
          disabled={!form.mail || test === "Sending…"}
          onClick={send}
        >
          {tUi("Test saved sender")}
        </Button>
        {test && (
          <p className="text-xs" role="status">
            {tUi(test)}
          </p>
        )}
      </SecurityCard>
    </>
  );
}
