"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarCheck,
  Clock3,
  Flag,
  Hash,
  Layers,
  ListChecks,
  Radio,
  UserRound,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";

const icons = {
  From: [ArrowUpRight, "text-sky-700 bg-sky-500/10 dark:text-sky-300"],
  To: [ArrowDownLeft, "text-teal-700 bg-teal-500/10 dark:text-teal-300"],
  Queue: [Layers, "text-violet-700 bg-violet-500/10 dark:text-violet-300"],
  Agent: [UserRound, "text-blue-700 bg-blue-500/10 dark:text-blue-300"],
  Started: [Clock3, "text-amber-700 bg-amber-500/10 dark:text-amber-300"],
  Closed: [CalendarCheck, "text-emerald-700 bg-emerald-500/10 dark:text-emerald-300"],
  Disposition: [ListChecks, "text-rose-700 bg-rose-500/10 dark:text-rose-300"],
  Campaign: [Flag, "text-violet-700 bg-violet-500/10 dark:text-violet-300"],
  Status: [Radio, "text-emerald-700 bg-emerald-500/10 dark:text-emerald-300"],
};

export default function JourneyFactTiles({ facts }) {
  const tUi = useUiText();
  return (
    <dl className="grid grid-cols-2 gap-2">
      {facts.map(([label, value]) => {
        const [Icon, tone] = icons[label] || [Hash, "bg-muted text-muted-foreground"];
        return (
          <div key={label} className="min-w-0 rounded-xl border bg-card p-3">
            <dt className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className={`grid size-7 shrink-0 place-items-center rounded-lg ${tone}`}>
                <Icon size={15} aria-hidden="true" />
              </span>
              {tUi(label)}
            </dt>
            <dd className="mt-2 break-words text-sm font-medium">{value || "—"}</dd>
          </div>
        );
      })}
    </dl>
  );
}
