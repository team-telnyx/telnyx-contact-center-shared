"use client";
import { TtsCatalogFields, useTtsCatalog } from "@/components/speech/TtsCatalogFields";

import {assistantVoiceUsage, parseVoiceString} from "@/lib/speech/voice-catalog.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { SelectContent } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { IconInfoCircle } from "@tabler/icons-react";

// Workflow overrides use the same catalog and credential as assistant-level speech.
export default function WorkflowVoicePicker({ assistantModel, value, onChange }) {
  const tUi = useUiText();
  const voice = value?.voice || "";
  const voice_speed = value?.voice_speed ?? 1;
  const catalog = useTtsCatalog(assistantVoiceUsage(assistantModel));
  const {provider, model} = parseVoiceString(voice, catalog.providers);

  function emit(next) {
    onChange?.({
      voice: next.voice ?? voice,
      voice_speed: next.voice_speed ?? voice_speed,
      voice_api_key_ref: next.voice_api_key_ref ?? value?.voice_api_key_ref,
      elevenlabs_settings: value?.elevenlabs_settings,
      language_boost: value?.language_boost,
      expressive_mode: next.expressive_mode ?? value?.expressive_mode,
      pronunciation_dict_id: value?.pronunciation_dict_id,
    });
  }

  function handleSpeed(next) {
    emit({ voice_speed: next });
  }

  const isTelnyx = provider.toLowerCase() === "telnyx";
  const modelLower = model.toLowerCase();
  const supportsSpeed =
    isTelnyx && (modelLower === "natural" || modelLower === "naturalhd" || modelLower === "ultra");
  const supportsExpressive = isTelnyx && modelLower === "ultra";

  return (
    <div className="space-y-3">
      <TtsCatalogFields catalog={catalog} value={voice} voiceApiKeyRef={value?.voice_api_key_ref} onVoiceApiKeyRefChange={ref => emit({voice_api_key_ref:ref})} onChange={(v, language, ref) => emit({voice:v.id, voice_api_key_ref:ref})} />

      {supportsSpeed && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs">{tUi("Voice Speed")}</label>
            <Badge variant="secondary" className="text-xs">
              {voice_speed.toFixed(2)}{tUi("x")}</Badge>
          </div>
          <div className="relative pt-2">
            <Slider
              min={0.25}
              max={2}
              step={0.05}
              value={[voice_speed]}
              onValueChange={(vals) => handleSpeed(Number(vals[0].toFixed(2)))}
            />
            <div className="mt-2 flex justify-between text-xs text-muted-foreground">
              <span>0.25</span>
              <span>2.0</span>
            </div>
          </div>
        </div>
      )}

      {supportsExpressive && (
        <div className="mt-2 flex items-center gap-3">
          <Switch
            id="workflow-expressive-mode"
            checked={value?.expressive_mode ?? false}
            onCheckedChange={(checked) => emit({ expressive_mode: checked })}
          />
          <div className="flex items-center gap-1.5">
            <label htmlFor="workflow-expressive-mode" className="cursor-pointer text-sm font-medium">{tUi("Expressive Mode")}</label>
            <Tooltip>
              <TooltipTrigger asChild>
                <IconInfoCircle className="size-4 cursor-help text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent>
                <p>{tUi("Enables emotionally expressive speech using SSML emotion tags.")}<br />{tUi("Only supported for Telnyx Ultra voices.")}</p>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      )}
    </div>
  );
}
