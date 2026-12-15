"use client";
import { useInputsChanged } from "../../hooks/use-inputs-changed";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { IconPlayerPause, IconPlayerPlay, IconPlayerStop } from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { campaignModeBadgeClass } from "@/lib/outbound-dialer/agent-campaigns-view-model";
import { notify } from "@/components/ToastNotify";
import { subscribeStatusStream } from "@/lib/status-stream-client";

const CAMPAIGN_MODE_LABELS = {
  preview: "Preview",
  progressive: "Progressive",
};

function CampaignStatusIcon({ status }) {
  const tUi = useUiText();
  const value = String(status || "").toLowerCase();
  if (value === "running") return <IconPlayerPlay className="h-3.5 w-3.5 text-emerald-500" aria-label={tUi("Running")} />;
  if (value === "paused") return <IconPlayerPause className="h-3.5 w-3.5 text-amber-500" aria-label={tUi("Paused")} />;
  return <IconPlayerStop className="h-3.5 w-3.5 text-rose-500" aria-label={tUi("Stopped")} />;
}

function campaignModeLabel(tUi, mode) {
  const value = String(mode || "").toLowerCase();
  return CAMPAIGN_MODE_LABELS[value] ? tUi(CAMPAIGN_MODE_LABELS[value]) : value.toUpperCase();
}

export function CampaignActivationSelector({ campaigns = [], onUpdate }) {
  const tUi = useUiText();
  const [saving, setSaving] = useState(false);
  const [localCampaigns, setLocalCampaigns] = useState(campaigns);

  if (useInputsChanged([JSON.stringify(campaigns)])) {
    setLocalCampaigns(campaigns);
  }

  useEffect(() => {
    if (!onUpdate) return undefined;
    return subscribeStatusStream("campaign_changed", (data) => {
      if (
        data?.type === "campaign_status_changed" ||
        data?.type === "campaign_activation_changed" ||
        data?.type === "campaign_updated"
      ) {
        onUpdate();
      }
    });
  }, [onUpdate]);

  const activeCampaigns = useMemo(
    () => localCampaigns.filter((campaign) => campaign.activated),
    [localCampaigns],
  );
  const campaignIds = useMemo(() => activeCampaigns.map((campaign) => campaign.id), [activeCampaigns]);
  const label = tUi("Campaigns {value0}/{value1}", { value0: activeCampaigns.length, value1: localCampaigns.length });

  const updateCampaignIds = async (nextCampaignIds) => {
    setSaving(true);
    try {
      const res = await fetch("/api/contact-center/agent/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignIds: nextCampaignIds }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to activate campaign");
      setLocalCampaigns(data.campaigns || []);
      if (onUpdate) await onUpdate();
    } catch (err) {
      notify({ title: "Campaign activation failed", description: err.message || "Failed to activate campaign", variant: "error" });
      setLocalCampaigns(campaigns);
    } finally {
      setSaving(false);
    }
  };

  const toggleCampaign = (campaignId, checked) => {
    const next = checked
      ? [...new Set([...campaignIds, campaignId])]
      : campaignIds.filter((id) => id !== campaignId);
    updateCampaignIds(next);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button data-testid="campaign-activation" variant="outline" className="w-[240px] justify-between" disabled={saving}>
          <span className="truncate">{label}</span>
          {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <ChevronDown className="ml-2 h-4 w-4 opacity-60" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[28rem] max-w-[calc(100vw-2rem)]"
      >
        <div className="space-y-3">
          <div className="font-semibold">{tUi("Campaign Activation")}</div>
          {localCampaigns.length === 0 ? (
            <div className="py-4 text-center text-sm text-muted-foreground">{tUi("No campaigns available")}</div>
          ) : (
            localCampaigns.map((campaign) => {
              const checkboxId = `campaign-activation-${campaign.id}`;
              return (
                <div key={campaign.id} className="flex min-w-0 items-center justify-between gap-3">
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <Checkbox
                      id={checkboxId}
                      checked={campaignIds.includes(campaign.id)}
                      onCheckedChange={(checked) => toggleCampaign(campaign.id, checked === true)}
                      disabled={saving}
                    />
                    <label
                      htmlFor={checkboxId}
                      className="min-w-0 flex-1 cursor-pointer truncate whitespace-nowrap text-sm font-medium"
                      title={campaign.name}
                    >
                      {campaign.name}
                    </label>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <CampaignStatusIcon status={campaign.status} />
                    <Badge variant="outline" className={`text-xs uppercase ${campaignModeBadgeClass(campaign.mode)}`}>
                      {campaignModeLabel(tUi, campaign.mode)}
                    </Badge>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
