"use client";
import { TtsCatalogFields, useTtsCatalog } from "@/components/speech/TtsCatalogFields";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { IconPlayerPlay, IconPlayerStop } from "@tabler/icons-react";
import { notify } from "@/components/ToastNotify";
import { VariableTextarea } from "./VariableTextarea";


export default function SpeakNodeEditor({
  config = {},
  onChange,
  availableVariables = [],
}) {
  const tUi = useUiText();
  const [isPlaying, setIsPlaying] = useState(false);
  const audioRef = useRef(null);
  const catalog = useTtsCatalog();
  const voiceName = config.voice ?? "AWS.Polly.Joanna";
  const provider = voiceName.split(".")[0];

  const handleTest = async () => {
    if (isPlaying && audioRef.current) {
      const audio = audioRef.current;
      audio.pause();
      audio.currentTime = 0;
      setIsPlaying(false);
      audioRef.current = null;
      return;
    }

    const text = config.payload || "";
    const voice = config.voice || "AWS.Polly.Joanna";
    const voiceApiKeyRef = config.voice_api_key_ref || "";

    console.log("[SpeakNodeEditor] Testing voice with:", {
      voice,
      voice_api_key_ref: voiceApiKeyRef,
      textLength: text.length,
    });

    if (!text.trim()) {
      notify({
        title: "Error",
        description: "Please enter text to speak",
        variant: "error",
      });
      return;
    }

    try {
      setIsPlaying(true);

      // Use existing /api/tts/speech endpoint (same as AI Assistant)
      const response = await fetch("/api/tts/speech", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-cache, no-store, must-revalidate",
        },
        cache: "no-store",
        body: JSON.stringify({
          text,
          voice,
          voice_api_key_ref: voiceApiKeyRef,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        // Extract Telnyx error format: {"errors":[{"title":"...","detail":"..."}]}
        let errorMessage = "Failed to generate speech";
        if (errorData?.error) {
          errorMessage = errorData.error;
        } else if (
          errorData?.errors &&
          Array.isArray(errorData.errors) &&
          errorData.errors.length > 0
        ) {
          const firstError = errorData.errors[0];
          errorMessage = firstError.detail || firstError.title || errorMessage;
        }
        throw new Error(errorMessage);
      }

      const audioBlob = await response.blob();
      const audioUrl = URL.createObjectURL(audioBlob);
      const audioElement = new Audio(audioUrl);

      audioElement.onended = () => {
        setIsPlaying(false);
        audioRef.current = null;
        URL.revokeObjectURL(audioUrl);
      };

      audioElement.onerror = () => {
        setIsPlaying(false);
        audioRef.current = null;
        URL.revokeObjectURL(audioUrl);
        notify({
          title: "Error",
          description: "Error playing audio",
          variant: "error",
        });
      };

      audioRef.current = audioElement;
      await audioElement.play();
    } catch (error) {
      console.error("Error testing voice:", error);
      notify({
        title: "Error",
        description: error.message || "Failed to generate speech",
        variant: "error",
      });
      setIsPlaying(false);
      audioRef.current = null;
    }
  };

  return (
    <div className="space-y-4">
      {/* Text to Speak */}
      <div>
        <Label htmlFor="payload">{tUi("Text to Speak ")}<span className="text-red-500">*</span>
        </Label>
        <VariableTextarea
          id="payload"
          value={config.payload || ""}
          onChange={(value) => onChange?.({ ...config, payload: value })}
          availableVariables={availableVariables}
          placeholder={tUi("Hello, welcome to our service")}
          rows={4}
          maxLength={3000}
          className="mt-1"
        />
        <p className="text-xs text-muted-foreground mt-1">{tUi("The text or SSML to be converted into speech (supports variable substitution, 3,000 character limit)")}</p>
      </div>

      <TtsCatalogFields idPrefix="call-flow-tts" catalog={catalog} value={voiceName}
        voiceApiKeyRef={config.voice_api_key_ref} onVoiceApiKeyRefChange={ref => onChange?.({...config, voice_api_key_ref:ref})}
        onChange={(voice, language, ref) => onChange?.({...config, voice:voice.id, voice_api_key_ref:ref})} />

      {/* Test Button */}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleTest}
          disabled={
            !config.payload?.trim() ||
            !config.voice ||
            !voiceName ||
            (provider === "ElevenLabs" && !config.voice_api_key_ref) ||
            catalog.loading
          }
          className="w-full"
        >
          {isPlaying ? (
            <>
              <IconPlayerStop className="w-4 h-4 mr-2" />{tUi("Stop Test")}</>
          ) : (
            <>
              <IconPlayerPlay className="w-4 h-4 mr-2" />{tUi("Test text")}</>
          )}
        </Button>
      </div>
    </div>
  );
}
