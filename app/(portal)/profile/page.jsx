"use client";
import { SpeechLanguageSelect } from "@/components/speech/SpeechLanguageSelect";
import { useUiText } from "@/components/i18n/use-ui-text";


import { Suspense, useEffect, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { notify } from "@/components/ToastNotify";
import ProfileImageEditor from "@/components/profile-image-editor";
import { useRef } from "react";
import { useTheme } from "next-themes";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { BellRing } from "lucide-react";
import NotificationSoundSettings from "@/components/admin/NotificationSoundSettings";
import MobileAppSetupCard from "@/components/profile/MobileAppSetupCard";
import { TranslationVoiceSelector } from "@/components/tts/TranslationVoiceSelector";
import VoiceSettings from "@/components/profile/VoiceSettings";
import VoiceDevicesCard from "@/components/profile/VoiceDevicesCard";
import { useSearchParams } from "next/navigation";
import { notificationSoundOverridesFrom } from "@/lib/contact-center/notification-sounds.mjs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  IconUser,
  IconCheck,
  IconKey,
  IconShieldCheck,
  IconBrandGoogle,
  IconStar,
  IconStarFilled,
} from "@tabler/icons-react";
import {
  updateProfileAction,
  uploadProfilePictureAction,
  getProfileAction,
} from "@/app/actions/user";
import { languages as baseLanguageOptions } from "@/lib/languages";
import { UI_LOCALES } from "@/lib/i18n/locales.mjs";
import { useUiLocale } from "@/components/i18n/UiLocaleProvider";
import { loadUiMessages } from "@/lib/i18n/messages";

const PROFILE_LANGUAGE_OVERRIDES = [
  { code: "en-US", name: "English (United States)", flag: "🇺🇸" },
  { code: "en-GB", name: "English (United Kingdom)", flag: "🇬🇧" },
  { code: "pl-PL", name: "Polish (Poland)", flag: "🇵🇱" },
];

const languageOptions = [
  ...PROFILE_LANGUAGE_OVERRIDES,
  ...baseLanguageOptions.filter(
    (language) => !["auto", "multi"].includes(language.code) &&
      !PROFILE_LANGUAGE_OVERRIDES.some((override) => override.code === language.code)
  ),
];

async function requestNotificationSounds() {
  const response = await fetch("/api/user/notification-sounds", { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.ok) throw new Error(data?.error || "Unable to load your notification sounds");
  return data;
}

// The page reads `?tab=` with useSearchParams(), which Next.js only allows under a
// Suspense boundary during the static prerender; without one `next build` fails here.
export default function ProfilePage() {
  return <Suspense fallback={<div className="px-4 lg:px-6"><Skeleton className="h-10 w-full max-w-md" /></div>}><ProfileWorkspace /></Suspense>;
}

function ProfileWorkspace() {
  const tUi = useUiText();
  const interfaceLanguages = useMemo(() => {
    const names = new Intl.DisplayNames(tUi.locale, {type: "language"});
    return UI_LOCALES.map(({id}) => ({value:id, label:names.of(new Intl.Locale(id).language)}));
  }, [tUi.locale]);
  // The phone panel's gear opens the Devices tab straight away: /profile?tab=devices.
  const searchParams = useSearchParams();
  const initialTab = ["profile", "security", "devices", "voice"].includes(searchParams?.get("tab")) ? searchParams.get("tab") : "profile";
  const { changeLocale } = useUiLocale();
  const { theme } = useTheme();
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    nick: "",
    language: "en-US",
    uiLocale: "en-US",
    mobile: "",
    voiceNumber: "",
  });
  const [saving, setSaving] = useState(false);
  const [avatar, setAvatar] = useState("/avatar.jpeg");
  const [profileLoading, setProfileLoading] = useState(true);
  // Interaction sounds: the system settings plus this user's own overrides.
  const [sounds, setSounds] = useState({ system: null, overrides: null, effective: null });
  const [soundDraft, setSoundDraft] = useState(null);
  const [soundsLoading, setSoundsLoading] = useState(true);
  const [soundsSaving, setSoundsSaving] = useState(false);
  const [soundsError, setSoundsError] = useState("");
  // Loaded on its own: a failure of another profile request must not leave
  // this card on skeletons, and a failure here offers a retry.
  const loadSounds = async () => {
    setSoundsLoading(true); setSoundsError("");
    try {
      const data = await requestNotificationSounds();
      setSounds(data); setSoundDraft(data.effective);
    } catch (error) {
      setSoundsError(error.message);
    } finally {
      setSoundsLoading(false);
    }
  };
  useEffect(() => {
    let active = true;
    void requestNotificationSounds()
      .then((data) => {
        if (!active) return;
        setSounds(data);
        setSoundDraft(data.effective);
      })
      .catch((error) => {
        if (active) setSoundsError(error.message);
      })
      .finally(() => {
        if (active) setSoundsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const [authStrategy, setAuthStrategy] = useState("local");
  const [hasPassword, setHasPassword] = useState(false);
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [passwordSaving, setPasswordSaving] = useState(false);
  const editorRef = useRef(null);
  const [userSkills, setUserSkills] = useState({});
  const [allSkills, setAllSkills] = useState([]);
  const [loadingSkills, setLoadingSkills] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const resp = await getProfileAction();
        if (resp?.ok && resp.user) {
          const data = resp.user;
          setForm((prev) => ({ ...prev, ...data }));
          if (data?.profilePictureUri) setAvatar(data.profilePictureUri);

          // Mobile is optional, no warning needed

          // Fetch auth strategy info
          const authResp = await fetch("/api/user/auth-methods");
          if (authResp.ok) {
            const authData = await authResp.json();
            setAuthStrategy(authData.hasGoogle ? "google" : "local");
            setHasPassword(authData.hasPassword || false);
          }

          // Fetch user skills
          const skillsResp = await fetch("/api/user/skills");
          if (skillsResp.ok) {
            const skillsData = await skillsResp.json();
            if (skillsData?.ok && skillsData?.skills) {
              setUserSkills(skillsData.skills || {});
            }
          }
        }
      } catch (_) {}
      setProfileLoading(false);
    })();
  }, []);

  // Load all skills for mapping UUIDs to names
  useEffect(() => {
    (async () => {
      setLoadingSkills(true);
      try {
        const res = await fetch("/api/admin/skills?active=true&pageSize=1000", {
          cache: "no-store",
        });
        if (res.ok) {
          const data = await res.json();
          setAllSkills(data.items || []);
        }
      } catch (err) {
        console.error("Failed to load skills:", err);
      } finally {
        setLoadingSkills(false);
      }
    })();
  }, []);

  function setField(name, value) {
    setForm((p) => ({ ...p, [name]: value }));
  }

  async function onSubmit(e) {
    e.preventDefault();
    setSaving(true);

    // Mobile is optional, no validation needed

    try {
      let uploadedProfilePictureUri = form.profilePictureUri || "";

      // Handle profile picture upload if there's a pending crop
      try {
        const blob = await editorRef.current?.getPendingCroppedBlob?.();
        if (blob) {
          const dataUrl = await new Promise((resolve, reject) => {
            try {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            } catch (err) {
              reject(err);
            }
          });
          const up = await uploadProfilePictureAction(dataUrl);
          if (up?.ok && up?.profilePictureUri) {
            uploadedProfilePictureUri = up.profilePictureUri;
            setAvatar(up.profilePictureUri);
            setForm((p) => ({
              ...p,
              profilePictureUri: up.profilePictureUri,
            }));
            editorRef.current?.cancelEditing?.();
          } else if (up?.error) {
            // Continue with profile update even if picture upload fails
          }
        }
      } catch (err) {
        // Continue with profile update even if picture upload fails
      }

      // Prepare FormData - only nick and mobile can be changed by user
      const fd = new FormData();
      fd.set("nick", (form.nick || "").trim());
      fd.set("translationVoiceApiKeyRef", form.translationVoiceApiKeyRef || "");
      fd.set("translationVoice", form.translationVoice || "");
      fd.set("language", form.language || "en-US");
      fd.set("uiLocale", form.uiLocale || "en-US");
      fd.set("mobile", (form.mobile || "").trim());

      // Load the chosen bundle before persistence so a failed download cannot
      // leave the saved preference different from the displayed interface.
      try {
        await loadUiMessages(form.uiLocale);
      } catch {
        throw new Error(tUi("Unable to load the selected interface language. Try again."));
      }
      const result = await updateProfileAction(fd);
      if (!result?.ok) {
        throw new Error(result?.error || "Failed to save profile");
      }
      await changeLocale(form.uiLocale);

      // Refresh profile data after successful update
      try {
        const resp = await getProfileAction();
        if (resp?.ok && resp.user) {
          const data = resp.user;
          setForm((prev) => ({ ...prev, ...data }));
          if (data?.profilePictureUri) setAvatar(data.profilePictureUri);
        }
      } catch (refreshErr) {
        // Silently fail refresh
      }

      // Notify other components (like sidebar) that profile was updated
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("profile:updated"));
      }

      notify({
        title: "Profile updated",
        description: "Your profile has been updated successfully",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Failed to save",
        description: err.message,
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  }


  async function saveSounds(overrides) {
    setSoundsSaving(true);
    try {
      const response = await fetch("/api/user/notification-sounds", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ overrides }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok) throw new Error(data?.error || "Unable to save notification sounds");
      setSounds(data);
      setSoundDraft(data.effective);
      notify({ title: "Notifications saved", description: data.overrides ? "Your interaction sounds apply to you only." : "Your interaction sounds follow the system settings.", variant: "success" });
    } catch (error) {
      notify({ title: "Notifications", description: error.message, variant: "error" });
    } finally {
      setSoundsSaving(false);
    }
  }

  async function onPasswordSubmit(e) {
    e.preventDefault();

    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      notify({
        title: "Passwords do not match",
        variant: "error",
      });
      return;
    }

    const strong =
      /[a-z]/.test(passwordForm.newPassword) &&
      /[A-Z]/.test(passwordForm.newPassword) &&
      /[^A-Za-z0-9]/.test(passwordForm.newPassword) &&
      passwordForm.newPassword.length >= 8;

    if (!strong) {
      notify({
        title: "Password too weak",
        description:
          "Password must be 8+ chars with upper, lower and special char",
        variant: "error",
      });
      return;
    }

    setPasswordSaving(true);
    try {
      const response = await fetch("/api/auth/update-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: passwordForm.currentPassword,
          newPassword: passwordForm.newPassword,
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "Failed to update password");
      }

      notify({
        title: "Password updated",
        description: "Your password has been updated successfully",
        variant: "success",
      });

      setPasswordForm({
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
      });

      // Refresh to update hasPassword state
      if (!hasPassword) {
        setHasPassword(true);
      }
    } catch (err) {
      notify({
        title: "Failed to update password",
        description: err.message,
        variant: "error",
      });
    } finally {
      setPasswordSaving(false);
    }
  }

  return (
    <div className="px-4 lg:px-6">
      <Tabs key={initialTab} defaultValue={initialTab} className="w-full">
        <TabsList className="mb-6">
          <TabsTrigger value="profile">{tUi("Profile")}</TabsTrigger>
          <TabsTrigger value="security">{tUi("Security")}</TabsTrigger>
          <TabsTrigger value="voice">{tUi("Voice")}</TabsTrigger>
          <TabsTrigger value="devices">{tUi("Devices")}</TabsTrigger>
        </TabsList>

        <TabsContent value="voice"><VoiceSettings /></TabsContent>
        <TabsContent data-help-id="profile.devices" value="devices" className="space-y-6">
          <VoiceDevicesCard />
          <MobileAppSetupCard />
        </TabsContent>

        <TabsContent value="profile" className="space-y-6">
          <Card className="w-full">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <IconUser className="size-6 text-brand-primary" />{tUi(" Profile")}</CardTitle>
            </CardHeader>
            <CardContent className="pt-6">
              {profileLoading ? (
                <div className="grid grid-cols-[auto_1fr] gap-6 items-start">
                  <div>
                    <Skeleton className="h-44 w-44 rounded-full" />
                  </div>
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-36" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-28" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                      <div className="grid gap-2">
                        <Skeleton className="h-4 w-36" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Skeleton className="h-9 w-32" />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-[auto_1fr] gap-6 items-start">
                  <div>
                    <ProfileImageEditor
                      ref={editorRef}
                      initialSrc={avatar}
                      onPreviewChange={(src) => setAvatar(src)}
                    />
                  </div>
                  <form onSubmit={onSubmit} className={cn("min-w-0 space-y-4")}>
                    {/* Read-only fields */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Label htmlFor="firstName">{tUi("First name")}</Label>
                        <Input
                          id="firstName"
                          value={form.firstName}
                          disabled
                          className="bg-muted"
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor="lastName">{tUi("Last name")}</Label>
                        <Input
                          id="lastName"
                          value={form.lastName}
                          disabled
                          className="bg-muted"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Label htmlFor="nick">{tUi("Nick")}</Label>
                        <Input
                          id="nick"
                          value={form.nick}
                          onChange={(e) => setField("nick", e.target.value)}
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor="language">{tUi("Agent speech language")}</Label>
                        <SpeechLanguageSelect label={tUi("Agent speech language")} value={form.language || "en-US"} options={languageOptions.map(l => ({value:l.code, label:tUi(l.name), flag:l.flag}))}
                          onChange={language => setForm(prev => ({...prev, language, translationVoice:"", translationVoiceApiKeyRef:""}))} id="language" />
                      </div>
                    </div>
                    <TranslationVoiceSelector horizontal id="agent-translation-voice" label={tUi("TTS Voice")}
                      voiceApiKeyRef={form.translationVoiceApiKeyRef} onVoiceApiKeyRefChange={ref => setField("translationVoiceApiKeyRef", ref)}
                      language={form.language || "en-US"} value={form.translationVoice} onChange={v => setField("translationVoice", v)} />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="grid gap-2">
                        <Label htmlFor="uiLocale">{tUi("Interface language")}</Label>
                        <SpeechLanguageSelect label={tUi("Interface language")} value={form.uiLocale || "en-US"} options={interfaceLanguages}
                          onChange={value => setField("uiLocale", value)} id="uiLocale" disabled={saving} />
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor="mobile">{tUi("Mobile")}</Label>
                        <Input
                          id="mobile"
                          type="tel"
                          value={form.mobile}
                          onChange={(e) => setField("mobile", e.target.value)}
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor="voiceNumber">{tUi("Voice number")}</Label>
                        <Input
                          id="voiceNumber"
                          type="tel"
                          value={form.voiceNumber}
                          disabled
                          className="bg-muted"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" disabled={saving}>
                        {saving ? tUi("Saving...") : tUi("Save changes")}
                      </Button>
                    </div>
                  </form>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Skills Section */}
          <Card className="w-full">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <IconUser className="size-6 text-brand-primary" />{tUi(" Skills & Proficiency")}</CardTitle>
            </CardHeader>
            <CardContent className="pt-6">
              {profileLoading || loadingSkills ? (
                <div className="space-y-3">
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ) : (
                (() => {
                  // Convert user skills from UUID keys to skill objects with names
                  const skillEntries = Object.entries(userSkills || {})
                    .map(([skillId, proficiency]) => {
                      const skill = allSkills.find((s) => s.id === skillId);
                      return skill ? { skill, proficiency } : null;
                    })
                    .filter(Boolean)
                    .sort((a, b) => a.skill.name.localeCompare(b.skill.name));

                  if (skillEntries.length === 0) {
                    return (
                      <p className="text-sm text-muted-foreground text-center py-4">{tUi("No skills assigned. Contact your administrator to assign skills.")}</p>
                    );
                  }

                  return (
                    <div className="space-y-3">
                      {skillEntries.map(({ skill, proficiency }) => (
                        <div
                          key={skill.id}
                          className="flex items-center justify-between p-3 border rounded-lg"
                        >
                          <div className="flex-1">
                            <div className="text-sm font-medium">
                              {skill.name}
                            </div>
                            {skill.description && (
                              <div className="text-xs text-muted-foreground mt-1">
                                {skill.description}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1 ml-4">
                            {[1, 2, 3, 4, 5].map((level) =>
                              proficiency >= level ? (
                                <IconStarFilled
                                  key={level}
                                  className="size-5 text-yellow-500"
                                />
                              ) : (
                                <IconStar
                                  key={level}
                                  className="size-5 text-gray-300"
                                />
                              )
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })()
              )}
            </CardContent>
          </Card>
          {/* Notifications: interaction sounds, inherited from Admin → System settings unless changed here */}
          <Card className="w-full">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BellRing className="size-6 text-brand-primary" />{tUi(" Notifications")}{!soundsLoading && soundDraft && (
                  <Badge variant="outline" className="ml-auto font-normal">{sounds.overrides ? tUi("Personalized") : tUi("Using system settings")}</Badge>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-6 space-y-4">
              <p className="text-sm text-muted-foreground">{tUi("Sounds played when a new interaction is offered to you while you are away from the desktop. They start from the settings your administrator chose; anything you change here applies to you only.")}</p>
              {soundsError ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                  <span>{soundsError}</span>
                  <Button type="button" variant="outline" size="sm" onClick={() => void loadSounds()}>{tUi("Try again")}</Button>
                </div>
              ) : (
                <NotificationSoundSettings embedded value={soundDraft || sounds.effective} onChange={setSoundDraft} loading={soundsLoading || !soundDraft} disabled={soundsSaving} />
              )}
              {!soundsLoading && soundDraft && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" disabled={soundsSaving || JSON.stringify(soundDraft) === JSON.stringify(sounds.effective)} onClick={() => void saveSounds(notificationSoundOverridesFrom(sounds.system, soundDraft))}>
                    {soundsSaving ? tUi("Saving…") : tUi("Save notifications")}
                  </Button>
                  <Button type="button" variant="outline" disabled={soundsSaving || !sounds.overrides} onClick={() => void saveSounds(null)}>{tUi("Use system settings")}</Button>
                  {sounds.system && soundDraft && JSON.stringify(soundDraft) !== JSON.stringify(sounds.effective) && (
                    <Button type="button" variant="ghost" disabled={soundsSaving} onClick={() => setSoundDraft(sounds.effective)}>{tUi("Discard changes")}</Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="security" className="space-y-6">
          {/* Authentication Methods Card */}
          <Card className="w-full">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <IconShieldCheck className="size-6 text-brand-primary" />{" "}{tUi("Authentication Methods")}</CardTitle>
            </CardHeader>
            <CardContent className="pt-6">
              {profileLoading ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Skeleton className="h-24 w-full rounded-lg" />
                  <Skeleton className="h-24 w-full rounded-lg" />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Credentials Auth Card */}
                  <div
                    className={cn(
                      "border rounded-lg p-4 flex items-center gap-4",
                      hasPassword
                        ? "border-brand-primary bg-brand-primary/5"
                        : "border-border bg-muted/30"
                    )}
                  >
                    <div
                      className={cn(
                        "size-12 rounded-full flex items-center justify-center",
                        hasPassword ? "bg-brand-primary text-black" : "bg-muted"
                      )}
                    >
                      <IconKey className="size-6" />
                    </div>
                    <div className="flex-1">
                      <div className="font-semibold">{tUi("Email & Password")}</div>
                      <div className="text-sm text-muted-foreground">
                        {hasPassword ? tUi("Enabled") : tUi("Not configured")}
                      </div>
                    </div>
                    {hasPassword && (
                      <IconCheck className="size-5 text-brand-primary" />
                    )}
                  </div>

                  {/* Google OAuth Card */}
                  <div
                    className={cn(
                      "border rounded-lg p-4 flex items-center gap-4",
                      authStrategy === "google"
                        ? "border-brand-primary bg-brand-primary/5"
                        : "border-border bg-muted/30"
                    )}
                  >
                    <div
                      className={cn(
                        "size-12 rounded-full flex items-center justify-center",
                        authStrategy === "google"
                          ? "bg-brand-primary text-black"
                          : "bg-muted"
                      )}
                    >
                      <IconBrandGoogle className="size-6" />
                    </div>
                    <div className="flex-1">
                      <div className="font-semibold">{tUi("Google Account")}</div>
                      <div className="text-sm text-muted-foreground">
                        {authStrategy === "google"
                          ? tUi("Connected")
                          : tUi("Not connected")}
                      </div>
                    </div>
                    {authStrategy === "google" && (
                      <IconCheck className="size-5 text-brand-primary" />
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Password Update Card */}
          <Card className="w-full">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <IconKey className="size-6 text-brand-primary" />
                {hasPassword ? tUi("Change Password") : tUi("Set Password")}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-6">
              {profileLoading ? (
                <div className="space-y-4">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-32" />
                </div>
              ) : (
                <>
                  {!hasPassword && authStrategy === "google" && (
                    <div className="mb-4 p-4 border border-blue-500/30 bg-blue-500/10 rounded-lg text-sm">
                      <p className="text-blue-400 font-medium mb-1">{tUi("Enable Credentials Authentication")}</p>
                      <p className="text-muted-foreground">{tUi("You have Google authentication enabled. Set a password to also enable signing in with email and password.")}</p>
                    </div>
                  )}
                  <form onSubmit={onPasswordSubmit} className="space-y-4">
                    {hasPassword && (
                      <div className="grid gap-2">
                        <Label htmlFor="currentPassword">{tUi("Current Password")}</Label>
                        <Input
                          id="currentPassword"
                          type="password"
                          value={passwordForm.currentPassword}
                          onChange={(e) =>
                            setPasswordForm((p) => ({
                              ...p,
                              currentPassword: e.target.value,
                            }))
                          }
                          required={hasPassword}
                        />
                      </div>
                    )}
                    <div className="grid gap-2">
                      <Label htmlFor="newPassword">{tUi("New Password")}</Label>
                      <Input
                        id="newPassword"
                        type="password"
                        value={passwordForm.newPassword}
                        onChange={(e) =>
                          setPasswordForm((p) => ({
                            ...p,
                            newPassword: e.target.value,
                          }))
                        }
                        required
                      />
                      <p className="text-xs text-muted-foreground">{tUi("At least 8 chars, upper, lower, special")}</p>
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="confirmPassword">{tUi("Confirm New Password")}</Label>
                      <Input
                        id="confirmPassword"
                        type="password"
                        value={passwordForm.confirmPassword}
                        onChange={(e) =>
                          setPasswordForm((p) => ({
                            ...p,
                            confirmPassword: e.target.value,
                          }))
                        }
                        required
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" disabled={passwordSaving}>
                        {passwordSaving
                          ? tUi("Updating...")
                          : hasPassword
                          ? tUi("Update Password")
                          : tUi("Set Password")}
                      </Button>
                    </div>
                  </form>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
