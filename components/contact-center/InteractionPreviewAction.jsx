"use client";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useState } from "react";
import { Eye, EyeOff, Sparkles } from "lucide-react";
import { usePhoneChoice } from "@/components/telephony/use-phone-choice";
import { voiceSupervisionUnavailable, VOICE_SUPERVISION_PHONE_REQUIRED } from "@/lib/telephony/voice-supervision.mjs";
import { interactionCapabilities } from "@/lib/acd/interaction-channels.mjs";
import ConversationPreview from "./ConversationPreview";
import { SupervisionModal } from "./SupervisionModal";
import VideoSupervisionModal from "./VideoSupervisionModal";
import LiveInteractionDetails from "./LiveInteractionDetails";
export default function InteractionPreviewAction({ interaction, copilot, monitorLabel = false }) {
  const tUi = useUiText();
  const phoneChoice = usePhoneChoice();
  const [open, setOpen] = useState(false),
    capabilities =
      interaction.capabilities || interactionCapabilities(interaction);
  const video = (interaction.channel || interaction.interaction_type) === "video";
  const blocked = !capabilities.conversation && capabilities.supervision && !video && voiceSupervisionUnavailable(phoneChoice);
  const label = capabilities.conversation
    ? "Preview conversation"
    : capabilities.supervision ? (video ? "Supervise video call" : "Supervise voice call") : "Preview interaction";
  const selected = copilot?.id === interaction.id;
  return (
    <div className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => { if (!blocked) setOpen(true); }}
        disabled={blocked}
        title={tUi(blocked ? VOICE_SUPERVISION_PHONE_REQUIRED : label)}
        aria-label={tUi(blocked ? `${label}: ${VOICE_SUPERVISION_PHONE_REQUIRED}` : label)}
        data-testid={
          capabilities.conversation ? "preview-conversation" : capabilities.supervision ? "supervise-call" : "preview-interaction"
        }
        data-interaction-id={interaction.workItemId || interaction.id}
        className="rounded-lg p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
      >
        {blocked ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        {monitorLabel && <span className="ml-1 text-xs font-semibold">{tUi("Monitor")}</span>}
      </button>
      {copilot && interaction.id && interaction.state !== "wrapup" && (
        <button type="button" title={tUi("Analyze with AI Copilot")} aria-label={tUi("Analyze with AI Copilot")}
          data-testid="interaction-copilot" data-interaction-id={interaction.id} aria-pressed={selected}
          onClick={() => copilot.select(interaction)}
          className="rounded-lg bg-emerald-500/10 p-2 text-emerald-700 hover:bg-emerald-500/20 aria-pressed:bg-emerald-500 aria-pressed:text-black dark:text-emerald-400 dark:aria-pressed:text-black">
          <Sparkles className="size-4" />
        </button>
      )}
      {capabilities.conversation ? (
        <ConversationPreview
          open={open}
          onOpenChange={setOpen}
          interaction={interaction}
        />
      ) : capabilities.supervision && video ? (
        open && <VideoSupervisionModal open={open} onOpenChange={setOpen} interaction={interaction} />
      ) : capabilities.supervision ? (
        <SupervisionModal
          open={open}
          onOpenChange={setOpen}
          call={interaction}
        />
      ) : (
        <LiveInteractionDetails open={open} onOpenChange={setOpen} interaction={interaction} />
      )}
    </div>
  );
}
