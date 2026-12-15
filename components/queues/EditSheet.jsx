"use client";
import { useInputsChanged } from "../../hooks/use-inputs-changed";
import { TtsCatalogFields, useTtsCatalog } from "@/components/speech/TtsCatalogFields";

import OutboundNumberSelect from "./OutboundNumberSelect";
import ExtensionAssignment, { useExtensionAssignment } from "@/components/telephony/ExtensionAssignment";
import { useUiText } from "@/components/i18n/use-ui-text";

import { useAuth } from "@/components/auth-provider";
import SlaSettings, { useSlaSettings } from "@/components/contact-center/SlaSettings";
import ChannelUtilization, { useChannelUtilization } from "@/components/admin/ChannelUtilization";

import React from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Combobox } from "@/components/ui/combobox";
import { Skeleton } from "@/components/ui/skeleton";
import { IconEdit, IconHelpCircle } from "@tabler/icons-react";
import { notify } from "@/components/ToastNotify";
import { useHelp } from "@/components/help/HelpProvider";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { IconFileMusic, IconPlayerPlay, IconPlayerStop, IconStar, IconStarFilled } from "@tabler/icons-react";

// Helper functions for language filtering


const ROUTING_STRATEGIES = [
  { value: "FIFO", label: "FIFO" },
  { value: "Skill-based", label: "Skill-based" },
  { value: "Priority-based", label: "Priority-based" },
];

const OVERFLOW_ACTIONS = [
  { value: "transfer", label: "Transfer" },
  { value: "voicemail", label: "Voicemail" },
  { value: "hangup", label: "Hangup" },
];

const POSITION_INTERVALS = [
  { value: 30, label: "30 seconds" },
  { value: 60, label: "60 seconds" },
  { value: 120, label: "120 seconds" },
];


// Build voice string

// Star rating component for call priority (1-5 stars)
function StarRating({ value, onChange, maxStars = 5 }) {
  const tUi = useUiText();
  return (
    <div className="flex gap-1">
      {Array.from({ length: maxStars }, (_, i) => {
        const starValue = i + 1;
        const filled = starValue <= value;
        return (
          <button
            key={i}
            type="button"
            onClick={() => onChange(starValue)}
            className="focus:outline-none"
            aria-label={tUi("Set rating to {value0} stars", { value0: starValue })}
          >
            {filled ? (
              <IconStarFilled className="w-5 h-5 text-yellow-400" />
            ) : (
              <IconStar className="w-5 h-5 text-gray-300" />
            )}
          </button>
        );
      })}
    </div>
  );
}

// Star rating component for queue priority (1-5 stars, minimum 1 star)
function QueuePriorityStarRating({ value = 1, onChange, maxStars = 5 }) {
  const tUi = useUiText();
  const currentValue = value && value >= 1 ? value : 1; // Ensure minimum is 1
  return (
    <div className="flex gap-1 items-center">
      {Array.from({ length: maxStars }, (_, i) => {
        const starValue = i + 1;
        const filled = starValue <= currentValue;
        return (
          <button
            key={i}
            type="button"
            onClick={() => {
              // Set to clicked star value (minimum is 1, cannot go below)
              onChange(starValue);
            }}
            className="focus:outline-none"
            aria-label={tUi("Set priority to {value0} stars", { value0: starValue })}
          >
            {filled ? (
              <IconStarFilled className="w-4 h-4 text-yellow-400" />
            ) : (
              <IconStar className="w-4 h-4 text-gray-300" />
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Edit sheet component for Queues
 * @param {object} props
 * @param {boolean} props.open - Whether the sheet is open
 * @param {function} props.onOpenChange - Callback when sheet open state changes
 * @param {string} props.queueId - Queue ID to edit
 * @param {function} props.onSaveComplete - Callback when save is complete
 */
export default function EditSheet({
  open,
  onOpenChange,
  queueId,
  onSaveComplete,
}) {
  const tUi = useUiText();
  const { openHelp, registerHelpPortalContainer } = useHelp();
  const [outboundNumberId, setOutboundNumberId] = React.useState("");
  const [outboundNumber, setOutboundNumber] = React.useState("");
  const [name, setName] = React.useState("");
  const [displayName, setDisplayName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [routingStrategy, setRoutingStrategy] = React.useState("FIFO");
  const [maxWaitTimeSecs, setMaxWaitTimeSecs] = React.useState(600);
  const [maxSize, setMaxSize] = React.useState(100);
  const [timeoutSecs, setTimeoutSecs] = React.useState(300);
  const [agentAnswerTimeoutSecs, setAgentAnswerTimeoutSecs] =
    React.useState("");
  const [overflowQueueId, setOverflowQueueId] = React.useState("");
  const [overflowAction, setOverflowAction] = React.useState("transfer");
  const [enabled, setEnabled] = React.useState(true);
  const [active, setActive] = React.useState(true);
  const [skillRequirements, setSkillRequirements] = React.useState({});
  const [priorityRules, setPriorityRules] = React.useState([]);
  const [assignedUserIds, setAssignedUserIds] = React.useState([]); // Array of user IDs
  const [availableQueues, setAvailableQueues] = React.useState([]);
  const [availableUsers, setAvailableUsers] = React.useState([]);
  const [availableWrapupCodes, setAvailableWrapupCodes] = React.useState([]);
  const [selectedWrapupCodes, setSelectedWrapupCodes] = React.useState([]);
  const [saving, setSaving] = React.useState(false);
  const [loading, setLoading] = React.useState(false);

  // Queue Audio Settings
  const [queueAudioMediaName, setQueueAudioMediaName] = React.useState("");
  const [queueAudioEnablePosition, setQueueAudioEnablePosition] =
    React.useState(false);
  const [queueAudioPositionInterval, setQueueAudioPositionInterval] =
    React.useState(60);
  const [queueAudioTtsVoice, setQueueAudioTtsVoice] =
    React.useState("AWS.Polly.Joanna");
  const [queueAudioTtsVoiceApiKeyRef, setQueueAudioTtsVoiceApiKeyRef] =
    React.useState("");
  const [mediaFiles, setMediaFiles] = React.useState([]);

  // Debug: Track mediaFiles changes
  React.useEffect(() => {
    console.log(
      "[Queue EditSheet] mediaFiles state changed:",
      mediaFiles.length,
      "files",
    );
    if (mediaFiles.length > 0) {
      console.log(
        "[Queue EditSheet] Media file names:",
        mediaFiles.map((f) => f.media_name),
      );
    }
  }, [mediaFiles]);

  const ttsCatalog = useTtsCatalog("standalone", open);
  const [isPlayingMedia, setIsPlayingMedia] = React.useState(false);
  const audioRef = React.useRef(null);

  // New routing engine fields
  const [queuePriority, setQueuePriority] = React.useState(1); // Queue priority 1-5 stars
  const [defaultCallPriority, setDefaultCallPriority] = React.useState(3);
  const [skillRelaxationEnabled, setSkillRelaxationEnabled] =
    React.useState(false);
  const [skillRelaxationAfterSeconds, setSkillRelaxationAfterSeconds] =
    React.useState(60);
  const [skillRelaxationStrategy, setSkillRelaxationStrategy] =
    React.useState("progressive");
  const [userAssignmentsWithCapacity, setUserAssignmentsWithCapacity] =
    React.useState({}); // { userId: { priority } }

  // Load queue data when queueId changes
  React.useEffect(() => {
    async function loadQueue() {
      if (!queueId || !open) {
        // Reset form for new queue
        if (open && !queueId) {
          setName("");
          setOutboundNumberId(""); setOutboundNumber("");
          setDisplayName("");
          setDescription("");
          setRoutingStrategy("FIFO");
          setMaxWaitTimeSecs(600);
          setMaxSize(100);
          setTimeoutSecs(300);
          setAgentAnswerTimeoutSecs("");
          setOverflowQueueId("");
          setOverflowAction("transfer");
          setEnabled(true);
          setActive(true);
          setSkillRequirements({});
          setPriorityRules([]);
          setAssignedUserIds([]);
          setSelectedWrapupCodes([]);
          setQueueAudioMediaName("");
          setQueueAudioEnablePosition(false);
          setQueueAudioPositionInterval(60);
          setQueueAudioTtsVoice("AWS.Polly.Joanna");
          setQueueAudioTtsVoiceApiKeyRef("");
          setQueuePriority(1);
          setDefaultCallPriority(3);
          setSkillRelaxationEnabled(false);
          setSkillRelaxationAfterSeconds(60);
          setSkillRelaxationStrategy("progressive");
          setUserAssignmentsWithCapacity({});
        }
        return;
      }

      setLoading(true);
      try {
        const r = await fetch(
          `/api/admin/queues/${encodeURIComponent(queueId)}`,
          {
            cache: "no-store",
          },
        );
        const d = await r.json();
        if (r.ok) {
          setName(d.name || "");
          setOutboundNumberId(d.outbound_number_id || ""); setOutboundNumber(d.outbound_number || "");
          setDisplayName(d.display_name || "");
          setDescription(d.description || "");
          setRoutingStrategy(d.routing_strategy || "FIFO");
          setMaxWaitTimeSecs(d.max_wait_time_secs || 600);
          setMaxSize(d.max_size || 100);
          setTimeoutSecs(d.timeout_secs || 300);
          setAgentAnswerTimeoutSecs(d.agent_answer_timeout_secs ?? "");
          setOverflowQueueId(d.overflow_queue_id || "");
          setOverflowAction(d.overflow_action || "transfer");
          setEnabled(d.enabled !== undefined ? d.enabled : true);
          setActive(d.active !== undefined ? Boolean(d.active) : true);
          // Load queue priority (1-5, default 1 if 0 or not set)
          const loadedPriority =
            d.priority !== undefined &&
            d.priority !== null &&
            d.priority >= 1 &&
            d.priority <= 5
              ? d.priority
              : 1;
          setQueuePriority(loadedPriority);
          setSkillRequirements(
            typeof d.skill_requirements === "string"
              ? JSON.parse(d.skill_requirements)
              : d.skill_requirements || {},
          );
          setPriorityRules(
            typeof d.priority_rules === "string"
              ? JSON.parse(d.priority_rules)
              : d.priority_rules || [],
          );
          // Extract user IDs from assignments and store capacity overrides
          const assignments = (d.userAssignments || []).filter(
            (ua) => ua.enabled !== false,
          );
          setAssignedUserIds(
            assignments.map((ua) => ua.user_id).filter(Boolean),
          );

          // Store assignment details (priority 1-5, default 1)
          const assignmentsMap = {};
          assignments.forEach((ua) => {
            if (ua.user_id) {
              const priority =
                ua.priority !== undefined &&
                ua.priority !== null &&
                ua.priority >= 1
                  ? ua.priority
                  : 1;
              assignmentsMap[ua.user_id] = {
                priority: priority,
              };
            }
          });
          setUserAssignmentsWithCapacity(assignmentsMap);

          // Load new routing engine fields
          setDefaultCallPriority(d.default_call_priority || 3);
          setSkillRelaxationEnabled(d.skill_relaxation_enabled || false);
          setSkillRelaxationAfterSeconds(
            d.skill_relaxation_after_seconds || 60,
          );
          setSkillRelaxationStrategy(
            d.skill_relaxation_strategy || "progressive",
          );
          setSelectedWrapupCodes(
            (d.wrapupCodes || [])
              .map((code) => code.wrapup_code_id)
              .filter(Boolean),
          );

          // Load queue audio settings
          setQueueAudioMediaName(d.queue_audio_media_name || "");
          setQueueAudioEnablePosition(d.queue_audio_enable_position || false);
          setQueueAudioPositionInterval(
            d.queue_audio_position_interval_secs || 60,
          );
          setQueueAudioTtsVoice(d.queue_audio_tts_voice || "AWS.Polly.Joanna");
          setQueueAudioTtsVoiceApiKeyRef(
            d.queue_audio_tts_voice_api_key_ref || "",
          );

        } else {
          notify({
            title: "Failed to load queue",
            description: d?.error || "",
            variant: "error",
          });
        }
      } catch (err) {
        notify({
          title: "Failed to load queue",
          description: String(err.message || err),
          variant: "error",
        });
      } finally {
        setLoading(false);
      }
    }

    if (open && queueId) {
      loadQueue();
    }
  }, [queueId, open]);

  // Load available queues and users
  React.useEffect(() => {
    async function loadData() {
      if (!open) return;

      try {
        // Load queues for overflow selection
        const queuesRes = await fetch("/api/admin/queues?pageSize=1000", {
          cache: "no-store",
        });
        if (queuesRes.ok) {
          const queuesData = await queuesRes.json();
          setAvailableQueues(
            (queuesData.rows || []).filter((q) => q.id !== queueId),
          );
        }

        const wrapupRes = await fetch(
          "/api/admin/wrapup-codes?pageSize=1000&active=true",
          {
            cache: "no-store",
          },
        );
        if (wrapupRes.ok) {
          const wrapupData = await wrapupRes.json();
          setAvailableWrapupCodes(wrapupData.items || []);
        }

        // Load users for assignments
        const usersRes = await fetch("/api/admin/users?pageSize=1000", {
          cache: "no-store",
        });
        if (usersRes.ok) {
          const usersData = await usersRes.json();
          setAvailableUsers(usersData.rows || []);
        }

        // Load media files for queue audio
        try {
          const mediaRes = await fetch(
            "/api/admin/media-library?pageSize=1000",
            {
              cache: "no-store",
            },
          );
          if (mediaRes.ok) {
            const mediaData = await mediaRes.json();
            console.log("[Queue EditSheet] Media files response:", {
              itemsCount: mediaData.items?.length || 0,
              total: mediaData.total,
              sampleItems: mediaData.items?.slice(0, 3).map((item) => ({
                media_name: item.media_name,
                content_type: item.content_type,
              })),
            });
            const files = (mediaData.items || []).filter(
              (file) => file && file.media_name,
            );
            console.log(
              "[Queue EditSheet] Setting mediaFiles state with:",
              files.length,
              "files",
              files.map((f) => f.media_name),
            );
            if (files.length > 0) {
              setMediaFiles(files);
            } else {
              console.warn(
                "[Queue EditSheet] No valid media files after filtering",
              );
              setMediaFiles([]);
            }

            // Debug: Log after state update attempt
            setTimeout(() => {
              console.log(
                "[Queue EditSheet] mediaFiles state check (after setState):",
                files.length,
              );
            }, 100);
            if (mediaData.items && mediaData.items.length === 0) {
              console.warn(
                "[Queue EditSheet] No media files found. Check if files are uploaded and have audio content type or extension.",
              );
            }
          } else {
            const errorData = await mediaRes.json().catch(() => ({}));
            console.error(
              "[Queue EditSheet] Failed to load media files:",
              errorData.error || mediaRes.statusText,
            );
          }
        } catch (err) {
          console.error("[Queue EditSheet] Error loading media files:", err);
        }

      } catch (err) {
        console.error("Failed to load data:", err);
      }
    }

    if (open) {
      loadData();
    }
  }, [open, queueId]);

  // Cleanup audio on unmount or when media changes
  React.useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      setIsPlayingMedia(false);
    };
  }, []);

  // Stop audio when media name changes
  React.useEffect(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
  }, [queueAudioMediaName]);
  if (useInputsChanged([queueAudioMediaName])) setIsPlayingMedia(false);

  function toggleWrapupCode(codeId) {
    setSelectedWrapupCodes((prev) => {
      if (prev.includes(codeId)) {
        return prev.filter((id) => id !== codeId);
      }
      return [...prev, codeId];
    });
  }

  function toggleAllWrapupCodes() {
    const allSelected =
      availableWrapupCodes.length > 0 &&
      availableWrapupCodes.every((code) =>
        selectedWrapupCodes.includes(code.id),
      );
    if (allSelected) {
      // Deselect all
      setSelectedWrapupCodes([]);
    } else {
      // Select all
      setSelectedWrapupCodes(availableWrapupCodes.map((code) => code.id));
    }
  }

  const { can } = useAuth();
  const canReadSla = can("system_settings:read");
  const canEditSla = canReadSla && can("system_settings:update");
  const sla = useSlaSettings(queueId, Boolean(queueId && open && canReadSla));
  const utilization = useChannelUtilization("queue", queueId, open);

  const extension = useExtensionAssignment("queue", queueId, open, { createMode: !queueId });

  async function onSave() {
    if (saving || !utilization.ready || !extension.ready) return;
    if (!name.trim()) {
      notify({
        title: "Queue name is required",
        variant: "error",
      });
      return;
    }

    setSaving(true);
    try {
      const payload = {
        extensionAssignment: extension.payload,
        utilization: utilization.payload,
        sla: canEditSla ? sla.payload : undefined,
        outboundNumberId: outboundNumberId || null,
        name: name.trim(),
        displayName: displayName.trim() || null,
        description: description.trim() || null,
        routingStrategy,
        maxWaitTimeSecs: Number(maxWaitTimeSecs),
        maxSize: Number(maxSize),
        timeoutSecs: Number(timeoutSecs),
        agentAnswerTimeoutSecs:
          agentAnswerTimeoutSecs === "" ? null : Number(agentAnswerTimeoutSecs),
        overflowQueueId: overflowQueueId || null,
        overflowAction,
        enabled,
        active,
        skillRequirements,
        priorityRules,
        wrapupCodes: selectedWrapupCodes,
        userAssignments: assignedUserIds.map((userId) => {
          const priority = userAssignmentsWithCapacity[userId]?.priority;
          return {
            userId,
            priority:
              priority !== undefined && priority !== null && priority >= 1
                ? priority
                : 1,
            enabled: true,
          };
        }),
        priority: queuePriority, // Queue priority 1-5 stars
        defaultCallPriority,
        skillRelaxationEnabled,
        skillRelaxationAfterSeconds,
        skillRelaxationStrategy,
        ...(!queueId && { slaAnswerThresholdSeconds: 20, slaTargetPercentage: 80 }),
        queueAudioMediaName: queueAudioMediaName || null,
        queueAudioEnablePosition: queueAudioEnablePosition,
        queueAudioPositionIntervalSecs: Number(queueAudioPositionInterval),
        queueAudioTtsVoice: queueAudioTtsVoice || null,
        queueAudioTtsVoiceApiKeyRef: queueAudioTtsVoiceApiKeyRef || null,
      };

      let r;
      if (queueId) {
        // Update existing queue
        r = await fetch(`/api/admin/queues/${encodeURIComponent(queueId)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } else {
        // Create new queue
        r = await fetch(`/api/admin/queues`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      }

      if (r.ok) {
        notify({
          title: "Queue updated",
          description: "The queue has been updated successfully",
          variant: "success",
        });
        onOpenChange(false);
        onSaveComplete && onSaveComplete();
      } else {
        const d = await r.json().catch(() => ({}));
        if (d.field === "sla") sla.setError(d.error);
        notify({
          title: "Failed to update queue",
          description: d?.error || "",
          variant: "error",
        });
      }
    } catch (err) {
      notify({
        title: "Failed to update queue",
        description: String(err.message || err),
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        ref={registerHelpPortalContainer}
        side="end"
        data-context-help-host="true"
        className="w-full sm:max-w-xl overflow-hidden flex flex-col p-0"
      >
        <SheetHeader className="border-b px-6 py-4 pr-12">
          <div className="flex items-center justify-between gap-3">
            <SheetTitle className="flex items-center gap-2 text-xl font-bold text-telnyx-green">
              <IconEdit className="size-5" />
              {queueId ? tUi("Edit Queue") : tUi("Create Queue")}
            </SheetTitle>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-controls="context-help-sheet"
              aria-keyshortcuts="F1"
              title={tUi("Help for the focused field (F1)")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => openHelp()}
            >
              <IconHelpCircle aria-hidden="true" />{tUi("Help")}</Button>
          </div>
        </SheetHeader>

        {/* Scrollable Content Section */}
        <div className="flex-1 overflow-y-auto">
          <div className="space-y-4">
              {loading ? (
                <>
                  <Skeleton className="h-4 w-40 mb-3" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </>
              ) : (
                <>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Queue Settings */}
                  <ExtensionAssignment assignment={extension} disabled={saving} />
                  <OutboundNumberSelect value={outboundNumberId} number={outboundNumber} onChange={setOutboundNumberId} />
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Queue Settings")}</h3>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <Label className="text-sm font-medium">{tUi("Enabled")}</Label>
                        <Switch
                          checked={enabled}
                          onCheckedChange={(v) => setEnabled(Boolean(v))}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <Label htmlFor="active" className="text-sm font-medium">{tUi("Active")}</Label>
                        <Switch
                          checked={active}
                          onCheckedChange={(v) => setActive(Boolean(v))}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="border-t" />

                  {/* Basic Information */}
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Basic Information")}</h3>
                    <div className="space-y-3">
                      <div
                        className="grid gap-2"
                        data-help-id="admin.queues.form.name"
                      >
                        <Label className="text-sm">{tUi("Name *")}</Label>
                        <Input
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder={tUi("queue-name")}
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label className="text-sm">{tUi("Display Name")}</Label>
                        <Input
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder={tUi("Queue Display Name")}
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label className="text-sm">{tUi("Description")}</Label>
                        <Input
                          value={description}
                          onChange={(e) => setDescription(e.target.value)}
                          placeholder={tUi("Queue description")}
                        />
                      </div>
                    </div>
                  </div>

                  </CardContent></Card>
                  <ChannelUtilization scope="queue" form={utilization} disabled={saving} />
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Routing Settings */}
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Routing Settings")}</h3>
                    <div className="space-y-3">
                      <div
                        className="grid gap-2"
                        data-help-id="admin.queues.form.routing-strategy"
                      >
                        <Label className="text-sm">{tUi("Routing Strategy")}</Label>
                        <Combobox
                          value={routingStrategy}
                          onChange={(v) => setRoutingStrategy(v)}
                          options={ROUTING_STRATEGIES}
                          placeholder={tUi("Select routing strategy")}
                          searchable={false}
                        />
                      </div>
                      <div className="grid gap-3 grid-cols-2">
                        <div
                          className="grid gap-2"
                          data-help-id="admin.queues.form.max-wait-time"
                        >
                          <Label className="text-sm">{tUi("Max Wait Time (secs)")}</Label>
                          <Input
                            type="number"
                            value={maxWaitTimeSecs}
                            onChange={(e) =>
                              setMaxWaitTimeSecs(Number(e.target.value))
                            }
                          />
                        </div>
                        <div
                          className="grid gap-2"
                          data-help-id="admin.queues.form.max-size"
                        >
                          <Label className="text-sm">{tUi("Max Size")}</Label>
                          <Input
                            type="number"
                            value={maxSize}
                            onChange={(e) => setMaxSize(Number(e.target.value))}
                          />
                        </div>
                      </div>
                      <div className="grid gap-2">
                        <Label className="text-sm">{tUi("Timeout (secs)")}</Label>
                        <Input
                          type="number"
                          value={timeoutSecs}
                          onChange={(e) =>
                            setTimeoutSecs(Number(e.target.value))
                          }
                        />
                      </div>
                      <div
                        className="grid gap-2"
                        data-help-id="admin.queues.form.agent-answer-timeout"
                      >
                        <Label className="text-sm">{tUi("Agent Answer Timeout (secs)")}</Label>
                        <Input
                          type="number"
                          min="1"
                          value={agentAnswerTimeoutSecs}
                          placeholder={tUi("Inherit global setting")}
                          onChange={(e) => setAgentAnswerTimeoutSecs(
                            e.target.value === "" ? "" : Number(e.target.value),
                          )}
                        />
                        <p className="text-xs text-muted-foreground">{tUi("Leave blank to inherit the global Agent lifecycle setting. If not answered in time, the call will be re-enqueued and agent status will be set to \"Agent Not Answering\".")}</p>
                      </div>
                    </div>
                  </div>

                  </CardContent></Card>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Queue Priority Settings */}
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Queue Priority Settings")}</h3>
                    <div className="space-y-3">
                      <div
                        className="grid gap-2"
                        data-help-id="admin.queues.form.queue-priority"
                      >
                        <Label className="text-sm">{tUi("Queue Priority")}</Label>
                        <div className="flex items-center gap-3">
                          <StarRating
                            value={
                              queuePriority >= 1 && queuePriority <= 5
                                ? queuePriority
                                : 1
                            }
                            onChange={setQueuePriority}
                            maxStars={5}
                          />
                          <span className="text-sm text-muted-foreground">
                            {queuePriority === 1 && tUi("Low")}
                            {queuePriority === 2 && tUi("Below Normal")}
                            {queuePriority === 3 && tUi("Normal")}
                            {queuePriority === 4 && tUi("Above Normal")}
                            {queuePriority === 5 && tUi("High")}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">{tUi("Queue-level priority for routing (★=Low, ★★★=Normal, ★★★★★=High). Higher priority queues are routed first.")}</p>
                      </div>
                    </div>
                  </div>

                  </CardContent></Card>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Call Priority Settings */}
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Call Priority Settings")}</h3>
                    <div className="space-y-3">
                      <div className="grid gap-2">
                        <Label className="text-sm">{tUi("Default Call Priority")}</Label>
                        <div className="flex items-center gap-3">
                          <StarRating
                            value={defaultCallPriority}
                            onChange={setDefaultCallPriority}
                            maxStars={5}
                          />
                          <span className="text-sm text-muted-foreground">
                            {defaultCallPriority === 1 && tUi("Low")}
                            {defaultCallPriority === 2 && tUi("Below Normal")}
                            {defaultCallPriority === 3 && tUi("Normal")}
                            {defaultCallPriority === 4 && tUi("Above Normal")}
                            {defaultCallPriority === 5 && tUi("High")}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">{tUi("Default priority for calls entering this queue (★=Low, ★★★=Normal, ★★★★★=High)")}</p>
                      </div>
                    </div>
                  </div>

                  </CardContent></Card>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Skill Relaxation Settings (only for Skill-based routing) */}
                  {routingStrategy === "Skill-based" && (
                    <>
                      <div>
                        <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Skill Relaxation Settings")}</h3>
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <div>
                              <Label className="text-sm font-medium">{tUi("Enable Skill Relaxation")}</Label>
                              <p className="text-xs text-muted-foreground">{tUi("Gradually reduce skill requirements for calls waiting beyond threshold")}</p>
                            </div>
                            <Switch
                              checked={skillRelaxationEnabled}
                              onCheckedChange={setSkillRelaxationEnabled}
                            />
                          </div>
                          {skillRelaxationEnabled && (
                            <>
                              <div className="grid gap-2">
                                <Label className="text-sm">{tUi("Relaxation After (seconds)")}</Label>
                                <Input
                                  type="number"
                                  min="0"
                                  value={skillRelaxationAfterSeconds}
                                  onChange={(e) =>
                                    setSkillRelaxationAfterSeconds(
                                      Number(e.target.value),
                                    )
                                  }
                                />
                                <p className="text-xs text-muted-foreground">{tUi("Wait time threshold before skill relaxation begins")}</p>
                              </div>
                              <div className="grid gap-2">
                                <Label className="text-sm">{tUi("Relaxation Strategy")}</Label>
                                <Select
                                  value={skillRelaxationStrategy}
                                  onValueChange={setSkillRelaxationStrategy}
                                >
                                  <SelectTrigger>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="progressive">{tUi("Progressive")}</SelectItem>
                                    <SelectItem value="fallback">{tUi("Fallback")}</SelectItem>
                                  </SelectContent>
                                </Select>
                                <p className="text-xs text-muted-foreground">
                                  {skillRelaxationStrategy === "fallback" ? (
                                    <>{tUi("Fallback: Drop skills above 3 stars to 3 stars (intermediate level) immediately after threshold. Skills at or below 3 stars remain unchanged.")}</>
                                  ) : (
                                    <>{tUi("Progressive: Reduce by 1 star every 30 seconds (minimum 1 star)")}</>
                                  )}
                                </p>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="border-t" />
                    </>
                  )}

                  {queueId ? (canReadSla && <SlaSettings queueId={queueId} controller={sla} disabled={saving || !canEditSla} />) : <p className="text-xs text-muted-foreground">{tUi("Save the queue to configure channel SLA policies.")}</p>}

                  </CardContent></Card>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Overflow Settings */}
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Overflow Settings")}</h3>
                    <div className="space-y-3">
                      <div className="grid gap-2">
                        <Label className="text-sm">{tUi("Overflow Queue")}</Label>
                        <Combobox
                          value={overflowQueueId}
                          onChange={(v) => setOverflowQueueId(v)}
                          options={[
                            { value: "", label: tUi("None") },
                            ...availableQueues.map((q) => ({
                              value: q.id,
                              label: q.display_name || q.name,
                            })),
                          ]}
                          placeholder={tUi("Select overflow queue")}
                          searchable={false}
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label className="text-sm">{tUi("Overflow Action")}</Label>
                        <Combobox
                          value={overflowAction}
                          onChange={(v) => setOverflowAction(v)}
                          options={OVERFLOW_ACTIONS}
                          placeholder={tUi("Select overflow action")}
                          searchable={false}
                        />
                      </div>
                    </div>
                  </div>

                  </CardContent></Card>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Wrapup Codes */}
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-semibold text-muted-foreground">{tUi("Wrapup Codes")}</h3>
                      {availableWrapupCodes.length > 0 && (
                        <label className="flex items-center gap-2 text-sm cursor-pointer">
                          <Checkbox
                            checked={
                              availableWrapupCodes.length > 0 &&
                              availableWrapupCodes.every((code) =>
                                selectedWrapupCodes.includes(code.id),
                              )
                            }
                            onCheckedChange={toggleAllWrapupCodes}
                          />
                          <span className="text-xs text-muted-foreground">{tUi("Select All")}</span>
                        </label>
                      )}
                    </div>
                    {availableWrapupCodes.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{tUi("No wrapup codes available.")}</p>
                    ) : (
                      <div className="rounded border overflow-hidden">
                        <ScrollArea className="h-[300px]">
                          <div className="p-3 space-y-2">
                            {availableWrapupCodes.map((code) => (
                              <label
                                key={code.id}
                                className="flex items-start gap-2 text-sm"
                              >
                                <Checkbox
                                  checked={selectedWrapupCodes.includes(
                                    code.id,
                                  )}
                                  onCheckedChange={() =>
                                    toggleWrapupCode(code.id)
                                  }
                                />
                                <span className="leading-tight">
                                  <span className="font-medium">
                                    {code.name}
                                  </span>
                                  {code.description ? (
                                    <span className="block text-xs text-muted-foreground">
                                      {code.description}
                                    </span>
                                  ) : null}
                                </span>
                              </label>
                            ))}
                          </div>
                        </ScrollArea>
                      </div>
                    )}
                  </div>

                  </CardContent></Card>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* Queue Audio Settings */}
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("Queue Audio")}</h3>
                    <div className="space-y-3">
                      {/* Media File Selection */}
                      <div className="grid gap-2">
                        <Label className="text-sm">{tUi("Queue Hold Music")}</Label>
                        <div className="flex items-center gap-2">
                          <Select
                            key={`media-select-${mediaFiles.length}`}
                            value={queueAudioMediaName || "__none__"}
                            onValueChange={(value) => {
                              const actualValue =
                                value === "__none__" ? "" : value;
                              setQueueAudioMediaName(actualValue);
                              // Enable position announcements when media is selected
                              if (actualValue && !queueAudioEnablePosition) {
                                setQueueAudioEnablePosition(true);
                              }
                            }}
                          >
                            <SelectTrigger className="flex-1">
                              <SelectValue placeholder={tUi("Select media file (optional)")} />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none__">{tUi("None")}</SelectItem>
                              {mediaFiles.length > 0 ? (
                                mediaFiles
                                  .filter((file) => file && file.media_name)
                                  .map((file) => (
                                    <SelectItem
                                      key={file.media_name}
                                      value={file.media_name}
                                    >
                                      <div className="flex items-center gap-2">
                                        <IconFileMusic className="size-4 text-telnyx-green" />
                                        {file.media_name}
                                      </div>
                                    </SelectItem>
                                  ))
                              ) : (
                                <SelectItem value="__loading__" disabled>
                                  {loading
                                    ? tUi("Loading media files...")
                                    : tUi("No media files available")}
                                </SelectItem>
                              )}
                            </SelectContent>
                          </Select>
                          {queueAudioMediaName && (
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="h-9 w-9 shrink-0"
                              onClick={async () => {
                                if (isPlayingMedia) {
                                  // Stop playback
                                  setIsPlayingMedia(false);
                                  if (audioRef.current) {
                                    audioRef.current.pause();
                                    audioRef.current.currentTime = 0;
                                    audioRef.current = null;
                                  }
                                } else {
                                  // Start playback
                                  try {
                                    setIsPlayingMedia(true);
                                    const streamUrl = `/api/admin/media-library/${encodeURIComponent(
                                      queueAudioMediaName,
                                    )}/stream`;
                                    const audio = new Audio(streamUrl);
                                    audio.loop = true;
                                    audio.play().catch((err) => {
                                      console.error(
                                        "Failed to play audio:",
                                        err,
                                      );
                                      setIsPlayingMedia(false);
                                    });
                                    audio.addEventListener("ended", () => {
                                      setIsPlayingMedia(false);
                                    });
                                    audio.addEventListener("error", () => {
                                      setIsPlayingMedia(false);
                                    });
                                    audioRef.current = audio;
                                  } catch (err) {
                                    console.error("Error playing audio:", err);
                                    setIsPlayingMedia(false);
                                  }
                                }
                              }}
                            >
                              {isPlayingMedia ? (
                                <IconPlayerStop className="size-4" />
                              ) : (
                                <IconPlayerPlay className="size-4" />
                              )}
                            </Button>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">{tUi("Audio file to play on loop while call is waiting in queue")}</p>
                      </div>

                      {/* Position Announcements */}
                      {queueAudioMediaName && (
                        <>
                          <div className="flex items-center justify-between">
                            <div>
                              <Label className="text-sm font-medium">{tUi("Queue Position Announcements")}</Label>
                              <p className="text-xs text-muted-foreground">{tUi("Announce caller's position in queue using TTS")}</p>
                            </div>
                            <Switch
                              checked={queueAudioEnablePosition}
                              onCheckedChange={setQueueAudioEnablePosition}
                            />
                          </div>

                          {queueAudioEnablePosition && (
                            <>
                              {/* Position Announcement Interval */}
                              <div className="grid gap-2">
                                <Label className="text-sm">{tUi("Announcement Interval")}</Label>
                                <Select
                                  value={String(queueAudioPositionInterval)}
                                  onValueChange={(value) =>
                                    setQueueAudioPositionInterval(Number(value))
                                  }
                                >
                                  <SelectTrigger className="w-full">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {POSITION_INTERVALS.map((interval) => (
                                      <SelectItem
                                        key={interval.value}
                                        value={String(interval.value)}
                                      >
                                        {tUi(interval.label)}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <p className="text-xs text-muted-foreground">{tUi("How often to announce position in queue")}</p>
                              </div>

                              {/* TTS Voice */}
                              <div className="space-y-3 pt-2 border-t">
                                <Label className="text-sm font-medium">{tUi("TTS Voice")}</Label>

                                <TtsCatalogFields idPrefix="queue-tts" catalog={ttsCatalog} value={queueAudioTtsVoice}
                                  onChange={(voice, language, ref) => { setQueueAudioTtsVoice(voice.id); setQueueAudioTtsVoiceApiKeyRef(ref); }}
                                  voiceApiKeyRef={queueAudioTtsVoiceApiKeyRef} onVoiceApiKeyRefChange={setQueueAudioTtsVoiceApiKeyRef} />
                              </div>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  </CardContent></Card>
                  <Card className="mx-5 my-4"><CardContent className="space-y-4 p-6">
                  {/* User Assignments */}
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3">{tUi("User Assignments")}</h3>
                    {loading ? (
                      <div className="space-y-2">
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {availableUsers.length === 0 ? (
                          <p className="text-sm text-muted-foreground">{tUi("No users available.")}</p>
                        ) : (
                          <div className="rounded border overflow-hidden">
                            <div className="p-3 max-h-[300px] overflow-y-auto">
                              <div className="grid grid-cols-2 gap-4">
                                {/* Header row */}
                                <div className="font-semibold text-sm text-muted-foreground pb-2 border-b">{tUi("User")}</div>
                                <div className="font-semibold text-sm text-muted-foreground pb-2 border-b">{tUi("Priority")}</div>

                                {/* User rows */}
                                {availableUsers.map((user) => {
                                  const isAssigned = assignedUserIds.includes(
                                    user.id,
                                  );
                                  const userName =
                                    [user.first_name, user.last_name]
                                      .filter(Boolean)
                                      .join(" ") || user.username;
                                  const assignment =
                                    userAssignmentsWithCapacity[user.id] || {};
                                  const priority =
                                    assignment.priority !== undefined &&
                                    assignment.priority !== null &&
                                    assignment.priority >= 1
                                      ? assignment.priority
                                      : 1;

                                  return (
                                    <React.Fragment key={user.id}>
                                      {/* User name column */}
                                      <div className="flex items-center gap-2 py-2">
                                        <Checkbox
                                          checked={isAssigned}
                                          onCheckedChange={(checked) => {
                                            if (checked) {
                                              setAssignedUserIds([
                                                ...assignedUserIds,
                                                user.id,
                                              ]);
                                              // Initialize assignment with defaults (priority 1 = minimum 1 star)
                                              setUserAssignmentsWithCapacity(
                                                (prev) => ({
                                                  ...prev,
                                                  [user.id]: {
                                                    priority: 1,
                                                  },
                                                }),
                                              );
                                            } else {
                                              setAssignedUserIds(
                                                assignedUserIds.filter(
                                                  (id) => id !== user.id,
                                                ),
                                              );
                                              // Remove assignment
                                              setUserAssignmentsWithCapacity(
                                                (prev) => {
                                                  const next = { ...prev };
                                                  delete next[user.id];
                                                  return next;
                                                },
                                              );
                                            }
                                          }}
                                          className="shrink-0"
                                        />
                                        <label
                                          htmlFor={`user-${user.id}`}
                                          className="text-sm font-medium cursor-pointer flex-1"
                                        >
                                          {userName}
                                        </label>
                                      </div>

                                      {/* Priority stars column */}
                                      <div className="flex items-center py-2">
                                        {isAssigned ? (
                                          <QueuePriorityStarRating
                                            value={priority}
                                            onChange={(newPriority) => {
                                              setUserAssignmentsWithCapacity(
                                                (prev) => ({
                                                  ...prev,
                                                  [user.id]: {
                                                    ...prev[user.id],
                                                    priority: newPriority,
                                                  },
                                                }),
                                              );
                                            }}
                                            maxStars={5}
                                          />
                                        ) : (
                                          <span className="text-xs text-muted-foreground">{tUi("Not assigned")}</span>
                                        )}
                                      </div>
                                    </React.Fragment>
                                  );
                                })}
                              </div>
                              <p className="text-xs text-muted-foreground mt-3 pt-3 border-t">{tUi("Click stars to set agent priority within this queue (1-5 stars). Higher priority agents are routed calls first. Minimum is 1 star.")}</p>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  </CardContent></Card>
                </>
              )}
          </div>
        </div>

        {/* Fixed Footer */}
        <SheetFooter className="px-6 py-4 border-t flex flex-row justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >{tUi("Cancel")}</Button>
          <Button onClick={onSave} disabled={saving || loading || !utilization.ready || !extension.ready}>
            {saving ? tUi("Saving...") : tUi("Save Changes")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
