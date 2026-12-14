"use client";
import Link from "next/link";
import {useAccountOptions,OnboardingForm} from "@/components/auth/Onboarding";
import { MfaChallenge } from "@/components/auth/MfaChallenge";
import { useUiText } from "@/components/i18n/use-ui-text";


import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { notify } from "@/components/ToastNotify";
import { signIn } from "next-auth/react";
import { useAuth } from "@/components/auth-provider";

import { IconBrandGoogleFilled } from "@tabler/icons-react";

const subscribeToHydration = () => () => {};
const clientReadySnapshot = () => true;
const serverReadySnapshot = () => false;

// A simultaneous initial session read can replace NextAuth's CSRF cookie.
// Retry only an explicit CSRF redirect, before credentials have been processed.
async function submitSignIn(provider, options) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await signIn(provider, options);
    if (!result?.url || new URL(result.url, window.location.origin).searchParams.get("csrf") !== "true") return result;
  }
  throw new Error("Verification failed.");
}

export function LoginForm({ className, resumeMfa = false, returnPath = "/signin/phone", ...props }) {
  const tUi = useUiText();
  const options=useAccountOptions();
  const [activation,setActivation]=useState(null);
  const clientReady = useSyncExternalStore(subscribeToHydration, clientReadySnapshot, serverReadySnapshot);
  const [secondStep, setSecondStep] = useState(resumeMfa);
  const [submitting, setSubmitting] = useState(false);
  const [oauthSubmitting, setOauthSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const handledRef = useRef(false);
  const { refresh } = useAuth();
  const [desktopStatus, setDesktopStatus] = useState("");
  const [desktopCode, setDesktopCode] = useState(""); // Older installed clients.

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const sensitiveParams = ["password", "username"];
      const hadSensitiveParams = sensitiveParams.some((param) =>
        url.searchParams.has(param)
      );

      if (hadSensitiveParams) {
        sensitiveParams.forEach((param) => url.searchParams.delete(param));
        const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(null, "", cleanUrl || "/signin");
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    if (!error) return;
    console.log("[LOGIN] Error:", error);
    notify({
      title: "Login failed",
      description: error === "CredentialsSignin" ? "Invalid credentials" : error,
      variant: "error",
      autoCloseMs: 2000,
    });
  }, [error]);

  async function onSubmit(e) {
    console.log("[LOGIN] Submitting...");
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const form = new FormData(e.currentTarget);
      const username = (form.get("username") || "").toString();
      const password = (form.get("password") || "").toString();
      // A temporary password can only open the password-setting flow.
      if(/^[a-zA-Z0-9_-]{22}!2Az$/.test(password)){
        const response=await fetch("/api/auth/onboarding",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"begin",kind:"activate",method:"temporary",username,code:password})});
        const data=await response.json();
        if(response.ok&&data.step==="password"){setActivation(data);return}
      }
      const res = await submitSignIn("credentials", {
        username,
        password,
        callbackUrl: returnPath,
        redirect: false,
      });
      if (res?.url && new URL(res.url, window.location.origin).searchParams.get("mfa") === "1") {
        setSecondStep(true);
        return;
      }
      if (res?.error) {
        handledRef.current = false;
        console.log("[LOGIN] Error:", res.error);
        setError(res.error || "Invalid credentials");
      } else if (res?.ok) {
        handledRef.current = true;
        notify({
          title: "Authentication successful",
          description: "You have been logged in successfully.",
          variant: "success",
          autoCloseMs: 3000,
        });
        try {
          localStorage.removeItem("nav-main.selected");
        } catch (_) {}
        try {
          refresh?.();
        } catch (_) {}
        // Keep the session on this origin (a local Electron deployment may
        // have a different public OAuth callback URL behind its tunnel).
        window.location.replace(returnPath);
      } else {
        setError("Invalid credentials");
      }
    } catch (err) {
      console.error("[LOGIN] Exception:", err);
      setError("Failed to sign in");
    } finally {
      setSubmitting(false);
    }
  }

  if(activation)return <OnboardingForm kind="activate" initial={activation}/>;
  if (secondStep) return <div className="space-y-5">
    <h1 className="text-center text-2xl font-bold">{tUi("Verify your identity")}</h1>
    <MfaChallenge onCancel={() => { setSecondStep(false); window.history.replaceState(null, "", "/signin"); }}
      onVerified={async proof => {
        const result = await submitSignIn("mfa", { proof, redirect: false, callbackUrl: returnPath });
        if (!result?.ok || result.error) throw new Error("Verification expired. Start again.");
        try { localStorage.removeItem("nav-main.selected"); } catch {}
        window.location.replace(returnPath);
      }} />
  </div>;

  return (
    <form
      data-testid="signin-form"
      data-client-ready={clientReady}
      className={cn("flex flex-col gap-6", className)}
      method="post"
      onSubmit={onSubmit}
      {...props}
    >
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-2xl font-bold">{tUi("Sign in to your account")}</h1>
        <p className="text-muted-foreground text-sm text-balance">{tUi("Enter your username or email address")}</p>
      </div>
      <div className="grid gap-6">
        <div className="grid gap-3">
          <Label htmlFor="username">{tUi("Username or email")}</Label>
          <Input
            id="username"
            name="username"
            type="text"
            placeholder={tUi("your username or email")}
            autoComplete="username"
            required
          />
        </div>
        <div className="grid gap-3">
          <div className="flex items-center">
            <Label htmlFor="password">{tUi("Password")}</Label>
            <a
              href="/forgot-password"
              className="ml-auto text-sm underline-offset-4 hover:underline"
            >{tUi("Forgot your password?")}</a>
          </div>
          <Input
            id="password"
            name="password"
            type="password"
            placeholder={tUi("your password")}
            autoComplete="current-password"
            required
          />
        </div>
        <Button type="submit" className="w-full" disabled={!clientReady || submitting}>
          {submitting ? tUi("Logging in...") : tUi("Login")}
        </Button>
        {options?.google&&<><div className="after:border-border relative text-center text-sm after:absolute after:inset-0 after:top-1/2 after:z-0 after:flex after:items-center after:border-t">
          <span className="bg-background text-muted-foreground relative z-10 px-2">{tUi("Or")}</span>
        </div>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={submitting || oauthSubmitting}
          onClick={async (e) => {
            e.preventDefault();
            if (submitting || oauthSubmitting) return;
            setOauthSubmitting(true);
            try {
              localStorage.removeItem("nav-main.selected");
            } catch (_) {}
            if (window.contactCenterDesktop?.signInGoogle) {
              const desktop = window.contactCenterDesktop;
              const unsubscribe = desktop.onSignInStatus?.(setDesktopStatus) || desktop.onSignInCode?.(setDesktopCode) || (() => {});
              setDesktopStatus("browser");
              setError(null);
              try {
                const result = await desktop.signInGoogle();
                if (result?.ok === false) {
                  if (result.error !== "cancelled") setError(result.error === "expired" ? "Sign-in expired. Try again." : "Desktop sign-in was not completed. Try again.");
                } else if (!desktop.onSignInStatus) window.location.replace(returnPath);
              }
              catch { setError("Desktop sign-in was not completed. Try again."); }
              finally { unsubscribe(); setDesktopCode(""); setDesktopStatus(""); setOauthSubmitting(false); }
            } else signIn("google", { callbackUrl: returnPath });
          }}
        >
          <IconBrandGoogleFilled className="mr-2 h-5 w-5" aria-hidden="true" />{tUi("Continue with Google")}</Button></>}
      </div>
      {desktopCode ? <p role="status" className="rounded-lg border p-3 text-center text-sm">{tUi("Complete sign-in in your browser. Confirm this code:")} <strong className="font-mono">{desktopCode}</strong></p> : null}
      {desktopStatus && !desktopCode ? <div className="rounded-lg border p-3 text-center text-sm space-y-3">
        <p role="status">{desktopStatus === "completing" ? tUi("Completing sign-in...") : tUi("Continue in your browser. This app will open automatically after sign-in.")}</p>
        <Button type="button" variant="outline" onClick={() => window.contactCenterDesktop.cancelSignIn?.()}>{tUi("Cancel")}</Button>
      </div> : null}
      {(options?.signup||options?.googleSignup)?<div className="text-center text-sm">{tUi("Don't have an account?")}{" "}
        <a href="/signup" className="underline underline-offset-4">{tUi("Sign up")}</a>
      </div>:options&&<p className="text-center text-sm text-muted-foreground">{tUi("Need an account? Contact your system administrator.")}</p>}
      <Link className="text-sm text-center underline" href="/activate">{tUi("Activate account or use a temporary password")}</Link>
    </form>
  );
}
