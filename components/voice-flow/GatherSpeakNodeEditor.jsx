"use client";
import { TtsCatalogFields, useTtsCatalog } from "@/components/speech/TtsCatalogFields";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { IconPlayerPlay, IconPlayerStop } from "@tabler/icons-react";
import { notify } from "@/components/ToastNotify";
import { VariableTextarea } from "./VariableTextarea";


export default function GatherSpeakNodeEditor({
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

    console.log("[GatherSpeakNodeEditor] Testing voice with:", {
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
          placeholder={tUi("Press 1 for sales, 2 for support")}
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

      {/* Gather Configuration */}
      <div className="border-t pt-4">
        <h4 className="text-sm font-semibold mb-3">{tUi("DTMF Collection Settings")}</h4>

        <div className="space-y-3">
          {/* Valid Digits */}
          <div>
            <Label htmlFor="valid_digits">{tUi("Valid Digits")}</Label>
            <Input
              id="valid_digits"
              type="text"
              value={config.valid_digits ?? "0123456789#*"}
              onChange={(e) =>
                onChange?.({ ...config, valid_digits: e.target.value })
              }
              placeholder="0123456789#*"
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("A list of all digits accepted as valid")}</p>
          </div>

          {/* Minimum Digits */}
          <div>
            <Label htmlFor="minimum_digits">{tUi("Minimum Digits")}</Label>
            <Input
              id="minimum_digits"
              type="number"
              min={1}
              value={config.minimum_digits ?? 1}
              onChange={(e) =>
                onChange?.({
                  ...config,
                  minimum_digits: parseInt(e.target.value) || 1,
                })
              }
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("The minimum number of digits to fetch")}</p>
          </div>

          {/* Maximum Digits */}
          <div>
            <Label htmlFor="maximum_digits">{tUi("Maximum Digits")}</Label>
            <Input
              id="maximum_digits"
              type="number"
              max={128}
              value={config.maximum_digits ?? 128}
              onChange={(e) =>
                onChange?.({
                  ...config,
                  maximum_digits: parseInt(e.target.value) || 128,
                })
              }
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("The maximum number of digits to fetch (max: 128)")}</p>
          </div>

          {/* Terminating Digit */}
          <div>
            <Label htmlFor="terminating_digit">{tUi("Terminating Digit")}</Label>
            <Input
              id="terminating_digit"
              type="text"
              maxLength={1}
              value={config.terminating_digit ?? "#"}
              onChange={(e) =>
                onChange?.({ ...config, terminating_digit: e.target.value })
              }
              placeholder="#"
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("Digit used to terminate input")}</p>
          </div>

          {/* Timeout */}
          <div>
            <Label htmlFor="timeout_millis">{tUi("Timeout (ms)")}</Label>
            <Input
              id="timeout_millis"
              type="number"
              value={config.timeout_millis ?? 60000}
              onChange={(e) =>
                onChange?.({
                  ...config,
                  timeout_millis: parseInt(e.target.value) || 60000,
                })
              }
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("Milliseconds to wait for DTMF response after speech ends")}</p>
          </div>

          {/* Inter-digit Timeout */}
          <div>
            <Label htmlFor="inter_digit_timeout_millis">{tUi("Inter-digit Timeout (ms)")}</Label>
            <Input
              id="inter_digit_timeout_millis"
              type="number"
              value={config.inter_digit_timeout_millis ?? 5000}
              onChange={(e) =>
                onChange?.({
                  ...config,
                  inter_digit_timeout_millis: parseInt(e.target.value) || 5000,
                })
              }
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("The number of milliseconds to wait for input between digits")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
