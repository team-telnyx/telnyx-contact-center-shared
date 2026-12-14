"use client";
import { useState, useEffect } from "react";
import { signIn } from "next-auth/react";
import { isPossiblePhoneNumber } from "libphonenumber-js";
import AuthPageLayout from "@/components/auth-page-layout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useMfa } from "./MfaChallenge";
import OtpInput from "./OtpInput";
const path = "/api/auth/onboarding";
const mobileFormat = "Start with +, then enter the country code and the full mobile number.";
function validMobile(value) {
  const phone = value.replace(/[ ()-]/g, "");
  return /^\+[1-9]\d{1,14}$/.test(phone) && isPossiblePhoneNumber(phone);
}
const names = {
  sms: "SMS",
  call: "Voice call",
  whatsapp: "WhatsApp",
  temporary: "Temporary password",
  code: "Activation code",
  email: "Email code",
  otp: "Email code",
  link: "Email reset link",
  recovery: "Recovery code",
  assistance: "Contact administrator",
  mfa: "Request MFA reset",
};
export function useAccountOptions() {
  const [caps, set] = useState(null);
  useEffect(() => {
    let mounted = true;
    fetch(path, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((data) => {
        if (mounted) set(data);
      })
      .catch(() => {
        if (mounted) set({ error: true });
      });
    return () => {
      mounted = false;
    };
  }, []);
  return caps;
}
export default function Onboarding({ kind }) {
  return (
    <AuthPageLayout contentClassName="mt-10 max-w-md space-y-5">
      <OnboardingForm kind={kind} />
    </AuthPageLayout>
  );
}
export function OnboardingForm({ kind, initial }) {
  const tUi = useUiText(),
    caps = useAccountOptions(),
    mfa = useMfa();
  const signup = kind === "signup",
    activate = kind === "activate";
  const [current, set] = useState(initial || { step: "begin" }),
    [otp, setOtp] = useState(""),
    [mobileError, setMobileError] = useState(""),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [method, select] = useState(""),
    [delay, tick] = useState(0);
  useEffect(() => {
    if (!signup || !caps || caps.error) return;
    if (!caps.signup && !caps.googleSignup) {
      location.replace("/signin");
      return;
    }
    const ticket = new URLSearchParams(location.hash.slice(1)).get("confirm");
    if (ticket) {
      history.replaceState(null, "", "/signup");
      queueMicrotask(() => set({ ticket, step: "confirm" }));
    }
    const key = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY;
    if (key && !window.grecaptcha && !document.querySelector("script[src*='recaptcha/api.js']")) {
      const script = document.createElement("script");
      script.src = "https://www.google.com/recaptcha/api.js?render=" + key;
      document.head.appendChild(script);
    }
  }, [caps, signup]);
  useEffect(() => {
    if (delay) {
      const timer = setTimeout(() => tick(delay - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [delay]);
  const { step, state, ticket } = current;
  const numericCode = step === "code" && current.method !== "recovery";
  const choices = signup
    ? caps?.registration || []
    : activate
      ? ["code", "temporary", ...(caps?.activation || [])]
      : [
          ...(caps?.emailReset ? ["link", "email"] : []),
          ...(caps?.recovery || []),
          ...(caps?.recoveryCodes ? ["recovery"] : []),
          "assistance",
          "mfa",
        ];
  const chosen = method || choices[0];
  async function run(action, data = {}) {
    if (numericCode) setOtp("");
    wait(true);
    fail("");
    try {
      const reset = kind === "recover" && chosen === "link" && action === "begin";
      const request = { action, kind, method: chosen, ticket, ...data };
      if (action === "begin" && signup && process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY) {
        if (!window.grecaptcha?.execute) throw Error("Security check unavailable. Reload the page.");
        request.recaptchaToken = await window.grecaptcha.execute(process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY, {
          action: "signup",
        });
      }
      if (["assistance", "mfa"].includes(chosen)) {
        request.kind = "assistance";
        request.mfa = chosen === "mfa";
      }
      const res = await mfa.request(reset ? "/api/auth/forgot-password" : path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reset ? { email: data.username } : request),
      });
      const result = await res.json();
      if (
        !res.ok &&
        data.mobile &&
        (res.status === 409 || result.error === "Enter an allowed international phone number.")
      ) {
        setMobileError(result.error || mobileFormat);
        return;
      }
      if (!res.ok) throw Error(result.error || "Verification failed.");
      set(reset ? { state: "sent" } : result);
      if (result.step === "code" || result.step === "link") tick(60);
    } catch (e) {
      fail(e.message);
    } finally {
      wait(false);
    }
  }
  const input = (key, label, type = "text", props = {}) => (
    <Label className="grid gap-2" key={key}>
      {tUi(label)}
      <Input name={key} type={type} required {...props} />
    </Label>
  );
  const picker = (
    <Label className="grid gap-2">
      {tUi("Method")}
      <select
        className="h-10 rounded-md border bg-background px-3"
        value={chosen}
        onChange={(e) => select(e.target.value)}
      >
        {choices.map((m) => (
          <option key={m} value={m}>
            {tUi(names[m])}
          </option>
        ))}
      </select>
    </Label>
  );
  const title = state
    ? {
        approval: "Registration submitted",
        ready: "Account ready",
        assistance: "Request received",
        sent: "Check your email",
      }[state]
    : step === "password"
      ? "Set your password"
      : step === "code"
        ? "Verify your identity"
        : step === "link"
          ? "Check your email"
          : step === "mobile"
            ? "Verify your mobile number"
            : step === "confirm"
              ? "Confirm email address"
              : signup
                ? "Create your account"
                : activate
                  ? "Activate account"
                  : "Recover your account";
  return (
    <div className="grid gap-5">
      <h1 className="text-center text-2xl font-semibold">{tUi(title)}</h1>
      {!caps ? (
        <Skeleton className="h-56" />
      ) : caps.error ? (
        <p role="alert">{tUi("Service unavailable. Try again later.")}</p>
      ) : state ? (
        <p className="text-sm">
          {tUi(
            state === "approval"
              ? "Your request is awaiting administrator approval."
              : state === "ready"
                ? "Sign in to complete your account setup."
                : state === "sent"
                  ? "If eligible, you will receive a password reset link."
                  : "If eligible, an administrator will review your request.",
          )}
        </p>
      ) : (
        <>
          {(!signup || caps.signup) && (
            <form
              key={step}
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (busy) return;
                const data = Object.fromEntries(new FormData(e.currentTarget));
                if (signup && step === "begin" && caps.verifyMobile && !validMobile(data.mobile)) {
                  setMobileError(mobileFormat);
                  e.currentTarget.elements.namedItem("mobile").focus();
                  return;
                }
                if (numericCode) data.code = otp;
                if (step === "password" && data.password !== data.confirm)
                  return fail("Passwords do not match.");
                delete data.confirm;
                run(
                  {
                    begin: "begin",
                    mobile: "resend",
                    code: "verify",
                    password: "finish",
                    confirm: "link",
                    link: "resend",
                  }[step],
                  data,
                );
              }}
            >
              {step === "begin" && (
                <>
                  {signup && (
                    <div className="grid grid-cols-2 gap-3">
                      {input("firstName", "First name")}
                      {input("lastName", "Last name")}
                    </div>
                  )}
                  {input("username", signup ? "Work email" : "Username or email", signup ? "email" : "text", {
                    autoComplete: "username",
                  })}
                  {signup && caps.verifyMobile && (
                    <div className="grid gap-2">
                      <Label htmlFor="signup-mobile">{tUi("Mobile number")}</Label>
                      <Input
                        id="signup-mobile"
                        type="tel"
                        name="mobile"
                        autoComplete="tel"
                        required
                        aria-invalid={!!mobileError}
                        aria-describedby={mobileError ? "signup-mobile-error" : undefined}
                        onInvalid={(event) => {
                          event.preventDefault();
                          setMobileError(mobileFormat);
                        }}
                        onBlur={(event) => {
                          const value = event.target.value;
                          if (value && !validMobile(value)) setMobileError(mobileFormat);
                        }}
                        onChange={(event) => {
                          if (mobileError)
                            setMobileError(validMobile(event.target.value) ? "" : mobileFormat);
                        }}
                      />
                      {mobileError && (
                        <p id="signup-mobile-error" role="alert" className="text-sm text-destructive">
                          {tUi(mobileError)}
                        </p>
                      )}
                    </div>
                  )}
                  {(!signup || caps.verifyEmail === "off") && picker}
                  {activate &&
                    ["code", "temporary"].includes(chosen) &&
                    input("code", names[chosen], "password", { autoComplete: "off" })}
                </>
              )}
              {step === "mobile" && picker}
              {step === "code" && (
                <>
                  <p className="text-sm text-muted-foreground">
                    {tUi(
                      current.method === "recovery"
                        ? "Enter one of your saved recovery codes."
                        : "Enter your six-digit code. It expires in five minutes.",
                    )}
                  </p>
                  {numericCode ? (
                    <>
                      <p className="text-center text-sm font-medium">
                        {tUi(names[current.method] || "Verification code")}
                      </p>
                      <OtpInput value={otp} onChange={setOtp} disabled={busy} invalid={!!error} />
                    </>
                  ) : (
                    input("code", names.recovery, "text", {
                      autoComplete: "off",
                      autoFocus: true,
                      className: "h-12 font-mono text-lg text-center tracking-widest",
                    })
                  )}
                </>
              )}
              {step === "password" && (
                <>
                  {input("password", "New password", "password", {
                    autoComplete: "new-password",
                    maxLength: 256,
                  })}
                  <p className="text-xs text-muted-foreground">
                    {tUi("Minimum length")} {caps.minimum}.{" "}
                    {caps.complexity && tUi("Include upper and lower case, a number and a symbol.")}
                  </p>
                  {input("confirm", "Confirm password", "password", { autoComplete: "new-password" })}
                </>
              )}
              {step === "link" && <p>{tUi("Open the verification link in your email to continue.")}</p>}
              <Button
                disabled={busy || (numericCode && !/^\d{6}$/.test(otp)) || (step === "link" && delay > 0)}
              >
                {tUi(
                  busy
                    ? "Please wait…"
                    : step === "password"
                      ? "Save password"
                      : step === "link"
                        ? "Resend link"
                        : step === "mobile"
                          ? "Send code"
                          : "Continue",
                )}
                {step === "link" && delay > 0 ? " (" + delay + ")" : ""}
              </Button>
              {step === "code" && current.method !== "recovery" && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || delay > 0}
                  onClick={() => run("resend")}
                >
                  {tUi("Resend code")}
                  {delay > 0 ? " (" + delay + ")" : ""}
                </Button>
              )}
            </form>
          )}
          {step === "begin" && signup && caps.googleSignup && (
            <Button variant="outline" disabled={busy} onClick={() => signIn("google", { callbackUrl: "/" })}>
              {tUi("Sign up with Google")}
            </Button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {tUi(error)}
        </p>
      )}
      <a className="text-center underline text-sm" href="/signin">
        {tUi("Back to sign in")}
      </a>
      {mfa.dialog}
    </div>
  );
}
