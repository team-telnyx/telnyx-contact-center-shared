"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { channelDefinition } from "@/lib/acd/channel-registry.mjs";
import { Bot, UserRound } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { operationalStatusLabel } from "@/lib/i18n/interaction-labels.mjs";
import styles from "./CustomerJourney.module.css";

export function eventTitle(tUi, item) {
  if (item.channel === "voice" && ["incoming", "inbound"].includes(item.direction))
    return tUi("Inbound call");
  if (item.channel === "voice" && ["outgoing", "outbound"].includes(item.direction))
    return tUi("Outbound call");
  return operationalStatusLabel(tUi, item.channel);
}

export function EventHandler({ item }) {
  const tUi = useUiText();
  const hasAi = item.ai || item.ai_id || item.ai_call || item.ai_handled;
  if (hasAi)
    return (
      <span className={styles.aiBadge}>
        <Bot size={13} />
        {item.agent ? tUi("AI + agent") : tUi("AI assistant")}
      </span>
    );
  if (item.agent)
    return (
      <span className={styles.person}>
        <UserRound size={12} />
        {item.agent}
      </span>
    );
  return null;
}

export function groupJourneyDays(items, limit, locale) {
  const groups = new Map();
  for (const item of items.slice(0, limit)) {
    const day = new Date(item.created_at ?? item.at).toLocaleDateString(locale, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(item);
  }
  return groups;
}

export function JourneyChannels({ channel, channels, setChannel, setLimit, compact }) {
  const tUi = useUiText();
  return (
    <Tabs
      value={channel}
      onValueChange={(value) => {
        setChannel(value);
        setLimit(50);
      }}
      className="min-w-0"
    >
      <TabsList
        aria-label={tUi("Communication channel")}
        className={compact ? "gap-3" : "flex-wrap gap-x-3 gap-y-0 px-4"}
      >
        {["all", ...channels].map((ch) => (
          <TabsTrigger key={ch} value={ch} className="min-h-9 pb-1.5 text-xs">
            {ch === "all" ? tUi("All channels") : tUi(channelDefinition(ch).label)}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
