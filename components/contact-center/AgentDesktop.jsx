"use client";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useState, useReducer, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useAuth } from "@/components/auth-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { interactionClock } from "@/lib/contact-center/interaction-clock.mjs";
import { activeJourneyId } from "@/lib/contact-center/active-journey-id.mjs";
import { InteractionsList } from "./InteractionsList";
import { InteractionDetail } from "./InteractionDetail";
import {TaskDetail} from "@/components/processes/AgentProcessWork";
import ChatInteractionDetail from "./ChatInteractionDetail";
import { createChatComposerStore } from "./chat-composer-store";
import EmailInteractionDetail from "./EmailInteractionDetail";
import VideoInteractionDetail from "./VideoInteractionDetail";
import { useChatInteractions } from "./useChatInteractions";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SectionRail, SECTION_RAIL_PAGE_GRID_CLASS, SECTION_RAIL_WIDTH } from "@/components/ui/section-rail";
import styles from "./AgentDesktop.module.css";
import { Info, PhoneCall } from "lucide-react";
import { notify } from "@/components/ToastNotify";
import {
  IconAddressBook,
  IconBook,
  IconChecklist,
  IconDeviceDesktop,
  IconFileText,
  IconGauge,
  IconRoute,
  IconWorld,
} from "@tabler/icons-react";
import useActiveCallStore from "@/lib/stores/active-call-store";
import {
  forgetDisconnectedInteraction,
  isRecentlyDisconnectedInteraction,
  rememberDisconnectedInteraction,
} from "@/lib/contact-center/disconnected-interaction-suppression";
import useCallsStore from "@/lib/stores/calls-store";
import { subscribeStatusStream } from "@/lib/status-stream-client";
import CampaignDispositionSheet from "./CampaignDispositionSheet";
import { AgentDashboard } from "./AgentDashboard";
import { AgentDataSources } from "./AgentDataSources";
import { isOwnedQueueTransferContinuation } from "@/lib/contact-center/queue-transfer-continuation";
import { channelDefinition, usesNativeLifecycle } from "@/lib/acd/channel-registry.mjs";
import CobrowseInteractionWorkspace from "./CobrowseInteractionWorkspace";

const AgentCustomerJourney = dynamic(() => import("./CustomerJourney").then(module => module.AgentCustomerJourney), {
  loading: () => <div className="space-y-3 p-3" aria-busy="true"><Skeleton className="h-20" /><Skeleton className="h-72" /></div>,
});

const AGENT_RAIL_ITEMS = [
  { id: "desktop", label: "Desktop", icon: IconDeviceDesktop, description: "Live interaction workspace" },
  { id: "dashboard", label: "Dashboard", icon: IconGauge, description: "Performance overview" },
  { id: "forms", label: "Forms", icon: IconFileText, description: "Queue forms" },
  { id: "web-pages", label: "Web Pages", icon: IconWorld, description: "External portals" },
  { id: "contacts", label: "Contacts", icon: IconAddressBook, description: "Search contacts" },
  { id: "customer-journey", label: "Customer Journey", icon: IconRoute, description: "Customer history" },
  { id: "tasks", label: "Tasks", icon: IconChecklist, description: "Manage tasks" },
  { id: "kb-articles", label: "KB Articles", icon: IconBook, description: "Knowledge base" },
];

const DATA_SOURCE_VIEW_LABELS = {
  contacts: "Contacts",
  "customer-journey": "Customer Journey",
  tasks: "Tasks",
  forms: "Forms",
  "web-pages": "Web Pages",
  "kb-articles": "KB Articles",
};

const END_STATUSES = new Set(["ended", "hangup", "completed", "terminated", "destroy", "failed", "idle"]);


function CampaignCountdown({ assignment }) {
  // Display only. The worker owns the progressive dial deadline.
  const now = useSyncExternalStore(interactionClock.subscribe, interactionClock.getSnapshot, () => null);
  const deadline = Date.parse(assignment.auto_dial_at);
  const seconds = now && Number.isFinite(deadline)
    ? Math.ceil((deadline - now) / 1000)
    : assignment.auto_dial_seconds ?? 0;
  return Math.max(0, seconds);
}

function OutboundCampaignRecord({ assignment, dialing, onDial }) {
  const tUi = useUiText();
  if (!assignment) return null;
  const record = assignment.contact_record || {};
  const previewFields = Object.entries(record).filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "").slice(0, 12);
  const isProgressive = assignment.campaign_mode === "progressive";
  return (
    <details data-testid="campaign-record" data-attempt-id={assignment.id} className="group rounded-xl border border-border bg-card text-card-foreground shadow-sm dark:border-zinc-800 dark:bg-black dark:text-zinc-100" open={false}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-4 py-3 transition hover:bg-muted/60 dark:hover:bg-zinc-900 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground dark:text-zinc-400">{tUi("Outbound Campaign Record")}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="truncate text-base font-semibold text-foreground dark:text-zinc-50">{assignment.campaign_name || tUi("Campaign")}</h3>
            <span className="font-mono text-sm text-muted-foreground dark:text-zinc-300">{assignment.to_number || tUi("No phone number")}</span>
            <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-semibold uppercase text-muted-foreground dark:border-zinc-700 dark:text-zinc-400">{assignment.campaign_mode}</span>
            {isProgressive ? <span className="font-mono text-sm font-semibold text-foreground dark:text-zinc-200">{tUi("Auto dial in ")}<CampaignCountdown assignment={assignment} />{tUi("s")}</span> : null}
          </div>
        </div>
        <button
          type="button"
          className="shrink-0 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
          data-testid="campaign-dial"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onDial?.();
          }}
          disabled={dialing || !assignment.to_number}
        >
          {dialing ? tUi("Starting outbound call...") : tUi("Start outbound call")}
        </button>
      </summary>
      <div className="border-t border-border px-4 pb-4 pt-3 dark:border-zinc-800">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {previewFields.map(([key, value]) => (
            <div key={key} className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-950/70">
              <div className="text-[11px] uppercase text-muted-foreground dark:text-zinc-500">{key.replace(/_/g, " ")}</div>
              <div className="font-medium text-foreground dark:text-zinc-100">{String(value)}</div>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}

const subscribeToHydration = () => () => {};

export function AgentDesktop(props) {
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  return ready ? <DesktopWorkspace {...props} /> : (
    <div className="flex min-h-0 flex-1 gap-3" aria-busy="true">
      <Skeleton className="w-24 rounded-2xl" />
      <Skeleton className="w-1/4 rounded-2xl" />
      <Skeleton className="flex-1 rounded-2xl" />
    </div>
  );
}

function storedPreference(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function initialView() {
  if (new URLSearchParams(window.location.search).get("section") === "dashboard") return "dashboard";
  const saved = storedPreference("agent-desktop.activeView");
  return AGENT_RAIL_ITEMS.some(item => item.id === saved) ? saved : "desktop";
}

function isActiveVoice(item, status) {
  if (usesNativeLifecycle(item.channel) || usesNativeLifecycle(item.interaction_type)) return false;
  if (status === "Agent Not Answering" && item.state === "ringing") return false;
  if (item.metadata?.timeout_re_enqueued === true) return false;
  return item.state !== "queued" || Boolean(item.agent_username || item.agentUsername);
}

function buildInteractionsWithStore(
  dbInteractions = [],
  currentAgentStatus = null,
  isQueueTransferContinuation = () => false,
  disconnectedKeys = new Map(),
) {
  const calls = useCallsStore.getState().calls;
  const callInteractionId = useActiveCallStore.getState().contactCenter?.interactionId;
  const allCalls = Object.values(calls);
  const activeCalls = allCalls.filter(
    (call) =>
      call.status !== "completed" &&
      call.status !== "abandoned" &&
      call.status !== "ended" &&
      call.status !== "hangup" &&
      call.status !== "idle" &&
      call.status !== "terminated" &&
      !call.disconnectedTime &&
      (call.interactionId || call.originalCallControlId || call.queueName),
  );
  const storeCallMap = new Map();
  activeCalls.forEach((call) => {
    if (call.interactionId) {
      storeCallMap.set(call.interactionId, call);
    }
    if (call.callControlId) {
      storeCallMap.set(call.callControlId, call);
    }
    if (call.originalCallControlId) {
      storeCallMap.set(call.originalCallControlId, call);
    }
    if (call.callSessionId) {
      storeCallMap.set(call.callSessionId, call);
    }
    if (call.originalCallSessionId) {
      storeCallMap.set(call.originalCallSessionId, call);
    }
    (call.callControlIds || []).forEach((id) => {
      if (id) storeCallMap.set(id, call);
    });
  });

  const enhancedInteractions = dbInteractions.map((interaction) => {
    const metadata = interaction.metadata || {};
    const storeCall =
      storeCallMap.get(interaction.id) ||
      storeCallMap.get(interaction.call_control_id) ||
      storeCallMap.get(interaction.call_session_id) ||
      storeCallMap.get(metadata.original_call_control_id) ||
      storeCallMap.get(metadata.agent_call_control_id);
    if (storeCall) {
      return {
        ...interaction,
        call_control_id:
          interaction.call_control_id || storeCall.callControlId || null,
        call_session_id:
          interaction.call_session_id ||
          storeCall.callSessionId ||
          storeCall.originalCallSessionId ||
          null,
        metadata: {
          ...(interaction.metadata || {}),
          ...(storeCall.metadata || {}),
          ...(storeCall.aiCallControlId
            ? { ai_call_control_id: storeCall.aiCallControlId }
            : {}),
        },
        ai_call_control_id:
          interaction.ai_call_control_id ||
          storeCall.aiCallControlId ||
          null,
        from_name:
          interaction.from_name ||
          storeCall.callerName ||
          storeCall.fromName,
        // Always prioritize database value for from_number - it's the source of truth
        from_number:
          interaction.from_number ||
          interaction.from ||
          (storeCall.callerNumber && storeCall.callerNumber.trim() !== ""
            ? storeCall.callerNumber
            : storeCall.fromNumber && storeCall.fromNumber.trim() !== ""
              ? storeCall.fromNumber
              : null),
        queue_name: storeCall.queueName || interaction.queue_name,
        state: interaction.state || storeCall.status,
      };
    }
    return interaction;
  });

  const storeOnlyInteractions = activeCalls
    .filter((call) => {
      if (
        !isQueueTransferContinuation(call) &&
        isRecentlyDisconnectedInteraction(
          disconnectedKeys,
          call,
        )
      ) {
        return false;
      }
      const matchKeys = new Set([
        call.interactionId,
        call.callControlId,
        call.originalCallControlId,
        call.callSessionId,
        call.originalCallSessionId,
        ...(call.callControlIds || []),
      ]);
      matchKeys.delete(undefined);
      matchKeys.delete(null);
      matchKeys.delete("");

      const hasDbMatch = dbInteractions.some((interaction) => {
        const metadata = interaction.metadata || {};
        const interactionKeys = new Set([
          interaction.id,
          interaction.call_control_id,
          interaction.call_session_id,
          metadata.original_call_control_id,
          metadata.agent_call_control_id,
        ]);
        for (const key of interactionKeys) {
          if (key && matchKeys.has(key)) return true;
        }
        return false;
      });

      if (hasDbMatch) return false;

      // Store-only calls are allowed only during the short SSE -> DB race or
      // when they are the exact currently active WebRTC interaction. A Busy
      // status belongs to one call and must never resurrect every orphan
      // retained from earlier calls.
      const startedAt = call.callStartTime || call.createdAt || call.startedAt;
      const startedMs = startedAt ? new Date(startedAt).getTime() : 0;
      const isRecentlyCreated = startedMs && Date.now() - startedMs < 5000;
      const isCurrentWebRtcInteraction = Boolean(
        callInteractionId &&
          call.interactionId &&
          String(callInteractionId) === String(call.interactionId),
      );
      if (!isRecentlyCreated && !isCurrentWebRtcInteraction) {
        console.log(
          `[AgentDesktop] Suppressing stale store-only call ${
            call.callControlId || call.interactionId || call.callSessionId
          } because it has no active DB or WebRTC interaction`,
        );
        return false;
      }

      return true;
    })
    .map((call) => ({
      id: call.interactionId || `temp-${call.callControlId}`,
      call_control_id: call.callControlId,
      call_session_id: call.callSessionId,
      direction: call.direction || "inbound",
      state: call.status || "ringing",
      original_call_control_id: call.originalCallControlId || null,
      from_number: call.callerNumber || call.fromNumber || "",
      to_number: call.toNumber || "",
      from_name: call.callerName || call.fromName || null,
      queue_name: call.queueName || "",
      interaction_type: "voice",
      is_contact_center: true,
      created_at: new Date(call.callStartTime || Date.now()).toISOString(),
      assigned_at: call.assignedAt || null,
      queued_at: call.queuedAt || null,
      // Use full metadata from call (includes agent_assist_config from SSE)
      metadata: call.metadata || (call.aiCallControlId
        ? { ai_call_control_id: call.aiCallControlId }
        : {}),
      ai_call_control_id: call.aiCallControlId || null,
    }));

  const merged = [...enhancedInteractions, ...storeOnlyInteractions];
  const seen = new Set();
  return merged.filter((interaction) => {
    const key = interaction.call_control_id || interaction.id;
    if (!key || seen.has(key)) return false;
    if (!isActiveVoice(interaction, currentAgentStatus)) return false;
    seen.add(key);
    return true;
  });
}

const incomingStates = new Set(["ringing", "new", "alerting", "trying"]);

function sameInteraction(item, selection) {
  return selection && (item.id === selection.id ||
    Boolean(item.call_control_id && item.call_control_id === selection.call_control_id));
}

function DesktopWorkspace({ dashboardActions }) {
  const { user: dashboardUser, canScreen, can, loaded: accessLoaded } = useAuth();
  const journeyAllowed = canScreen("agent.desktop.customer-journey") && can("agent:self") && can("contacts:read") && can("interactions:read");
  const tUi = useUiText();
  const [chatComposerStore]=useState(createChatComposerStore);
  const [cobrowseFocusId, setCobrowseFocusId] = useState(null);
  const [voiceInteractions, setVoiceInteractions] = useState(buildInteractionsWithStore);
  const [voiceLoaded, setVoiceLoaded] = useState(false);
  const chat = useChatInteractions();
  useEffect(()=>{
    chatComposerStore.retain(chat.interactions.filter(item=>channelDefinition(item.channel).viewer==="messages").map(item=>item.id));
  },[chat.interactions,chatComposerStore]);
  const interactions = useMemo(() => [...voiceInteractions, ...chat.interactions], [voiceInteractions, chat.interactions]);
  const currentUsername = dashboardUser?.email ?? null;
  const [agentForms, setAgentForms] = useState([]);
  const [selectedAgentFormId, setSelectedAgentFormId] = useState("");
  const [campaignAssignment, setCampaignAssignment] = useState(null);
  const [campaignDispositionAssignment, setCampaignDispositionAssignment] = useState(null);
  const [campaignDialing, setCampaignDialing] = useState(false);
  const campaignDialedAttemptRef = useRef(null);
  const pendingCampaignDispositionRef = useRef(null);
  const campaignCallStartedRef = useRef(false);
  const lastStatusRef = useRef(null);
  const lastDisconnectedTimeRef = useRef(null);
  const disconnectedInteractionKeysRef = useRef(new Map());
  const queueTransferContinuationsRef = useRef(new Map());
  const latestDbInteractionsRef = useRef([]);
  const agentStatusRef = useRef(null);

  const isQueueTransferContinuation = useCallback((interaction = {}) => {
    const interactionId =
      interaction.id || interaction.interactionId || interaction.interaction_id;
    if (!interactionId) return false;
    const key = String(interactionId);
    const marker = queueTransferContinuationsRef.current.get(key);
    if (!marker || marker.expiresAt <= Date.now()) {
      queueTransferContinuationsRef.current.delete(key);
      return false;
    }
    const owned = isOwnedQueueTransferContinuation(interaction, currentUsername, marker);
    if (owned) forgetDisconnectedInteraction(disconnectedInteractionKeysRef.current, interaction);
    return owned;
  }, [currentUsername]);

  // Get WebRTC call state for real-time updates (hold, mute, status)
  // Use selectors to ensure re-renders when these specific values change
  const callStatus = useActiveCallStore((state) => state.status);
  const disconnectedTime = useActiveCallStore(
    (state) => state.disconnectedTime,
  );

  // Reconcile at the source of each change. Transfer and disconnect markers
  // are mutable, so consume them in event handlers, never during rendering.
  const refreshVoice = useCallback(() => {
    setVoiceInteractions(buildInteractionsWithStore(
      latestDbInteractionsRef.current,
      agentStatusRef.current,
      isQueueTransferContinuation,
      disconnectedInteractionKeysRef.current,
    ));
  }, [isQueueTransferContinuation]);

  useEffect(() => {
    const unsubscribeCalls = useCallsStore.subscribe((next, prev) => {
      if (next.calls !== prev.calls) refreshVoice();
    });
    const unsubscribeActive = useActiveCallStore.subscribe((next, prev) => {
      if (next.contactCenter?.interactionId !== prev.contactCenter?.interactionId) refreshVoice();
    });
    return () => {
      unsubscribeCalls();
      unsubscribeActive();
    };
  }, [refreshVoice]);

  // Load interactions from database on mount and via SSE-triggered refreshes
  // No polling - SSE handles all real-time updates
  useEffect(() => {
    let disposed = false;
    let readSequence = 0;
    const loadInteractions = async () => {
      const sequence = ++readSequence;
      try {
        const res = await fetch(
          "/api/contact-center/agent/interactions?limit=50&activeOnly=true",
          { cache: "no-store" },
        );
        const data = await res.json();
        if (disposed || sequence !== readSequence) return;
        if (data.ok && Array.isArray(data.interactions)) {
          latestDbInteractionsRef.current = data.interactions.filter(item =>
            isActiveVoice(item, agentStatusRef.current)
          );
          refreshVoice();
        }
      } catch (err) {
        // Failed to load interactions
        console.error("[AgentDesktop] Failed to load interactions:", err);
      } finally {
        if (!disposed && sequence === readSequence) setVoiceLoaded(true);
      }
    };

    // Initial load on mount
    loadInteractions();

    // Listen to SSE events to trigger immediate refresh when interactions change
    const handleSSEEvent = () => {
      loadInteractions();
    };

    const handleQueueTransferAccepted = (event) => {
      const { interactionId } = event.detail || {};
      if (!interactionId) return;

      // A queue transfer keeps the durable work item and interaction ID. The
      // source WebRTC leg disconnects, but the same interaction can be offered
      // back to this browser immediately from the target queue. Mark it as a
      // continuation so the normal stale-disconnect tombstone cannot hide the
      // new ringing card and Agent Assist view.
      queueTransferContinuationsRef.current.set(
        String(interactionId),
        { expiresAt: Date.now() + 60_000, assignedAt: latestDbInteractionsRef.current.find(item => String(item.id) === String(interactionId))?.assigned_at || null },
      );
      loadInteractions();
    };

    // Listen for custom events from ContactCenterStreamProvider
    window.addEventListener(
      "contact-center:refresh-interactions",
      handleSSEEvent,
    );

    // SDK disconnect means this browser's leg ended, not the assigned work item.
    // Only the authoritative activeOnly response may remove a server-owned row.
    // Tombstones apply solely to optimistic SDK-only entries until reconciliation.
    const handleCallDisconnected = (event) => {
      const { interactionId, callControlId, rejectedBeforeAnswer, wasAnswered } = event.detail || {};
      if (!rejectedBeforeAnswer && wasAnswered !== false) {
        rememberDisconnectedInteraction(disconnectedInteractionKeysRef.current, { interactionId, callControlId });
      }
      if (callControlId) useCallsStore.getState().removeCall(callControlId);
      if (interactionId) useCallsStore.getState().removeCall(interactionId);
      void loadInteractions();
    };

    window.addEventListener(
      "contact-center:call-disconnected",
      handleCallDisconnected,
    );
    window.addEventListener(
      "contact-center:queue-transfer-accepted",
      handleQueueTransferAccepted,
    );

    return () => {
      disposed = true;
      readSequence++;
      window.removeEventListener(
        "contact-center:refresh-interactions",
        handleSSEEvent,
      );
      window.removeEventListener(
        "contact-center:call-disconnected",
        handleCallDisconnected,
      );
      window.removeEventListener(
        "contact-center:queue-transfer-accepted",
        handleQueueTransferAccepted,
      );
    };
  }, [refreshVoice]);

  useEffect(() => {
    const controller = new AbortController();
    let refreshTimer;
    const updateStatus = (status) => {
      agentStatusRef.current = status;
      if (status === "Agent Not Answering") {
        latestDbInteractionsRef.current = latestDbInteractionsRef.current.filter(item => item.state !== "ringing");
      }
      refreshVoice();
    };
    fetch("/api/user/profile", { signal: controller.signal })
      .then(res => res.json())
      .then(profile => {
        if (!controller.signal.aborted && profile.ok && profile.data?.status) updateStatus(profile.data.status);
      })
      .catch(() => { /* Status updates can still arrive over SSE. */ });

    // Listen for status changes via the shared SSE client (one connection for
    // the whole app, see lib/status-stream-client).
    const unsubscribeStatus = subscribeStatusStream("status_changed", (data) => {
      if (!data?.status) return;
      // A late profile response must not overwrite a newer stream event.
      controller.abort();
      updateStatus(data.status);
      if (data.status !== "Agent Not Answering") return;
      const active = useActiveCallStore.getState();
      if (active.call || active.status !== "idle") active.clearActiveCall();
      const store = useCallsStore.getState();
      for (const call of Object.values(store.calls)) {
        if (["ringing", "alerting", "trying"].includes(call.status)) {
          store.removeCall(call.callControlId || call.interactionId);
        }
      }
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        window.dispatchEvent(new CustomEvent("contact-center:refresh-interactions"));
      }, 100);
    });

    return () => {
      controller.abort();
      clearTimeout(refreshTimer);
      unsubscribeStatus();
    };
  }, [refreshVoice]);

  const { setDesktopVisible, requestedInteractionId, loading: interactionsLoading, clearRequestedInteraction } = chat;
  const [activeView, setActiveView] = useState(initialView);
  const [selection, setSelectedInteraction] = useState(() => {
    const id = storedPreference("agent-desktop.selectedInteractionId");
    return id ? { id, call_control_id: id } : null;
  });
  const feedsReady = voiceLoaded && !interactionsLoading;
  const [previous, setPrevious] = useState({ interactions: [], request: null, feedsReady: false });
  const requested = requestedInteractionId && interactions.find(item => String(item.id) === requestedInteractionId);
  const current = interactions.find(item => sameInteraction(item, selection));

  // Resolve the selection against the latest feed before rendering detail children.
  // Never unmount an active chat just because the server returned a new object.
  if (previous.interactions !== interactions || previous.request !== requestedInteractionId ||
      previous.feedsReady !== feedsReady) {
    setPrevious({ interactions, request: requestedInteractionId, feedsReady });
    const incoming = interactions.find(item => incomingStates.has(item.state) &&
      !previous.interactions.some(old => sameInteraction(old, item)));
    const becameIncoming = current && incomingStates.has(current.state) &&
      !previous.interactions.some(old => sameInteraction(old, current) && old.state === current.state);
    if (requestedInteractionId || incoming || becameIncoming) setActiveView("desktop");

    if (requested) {
      setSelectedInteraction(requested);
    } else if (incoming && !usesNativeLifecycle(current?.channel) && !incomingStates.has(current?.state)) {
      setSelectedInteraction(incoming);
    } else if (current) {
      setSelectedInteraction(current);
    } else if (!selection || feedsReady || previous.interactions.some(item => sameInteraction(item, selection))) {
      setSelectedInteraction(voiceInteractions[0] ?? null);
    }
  }

  useEffect(() => {
    if (requestedInteractionId && (requested || feedsReady)) clearRequestedInteraction();
  }, [requestedInteractionId, requested, feedsReady, clearRequestedInteraction]);

  const selectedId = selection?.id;
  useEffect(() => {
    try {
      if (selectedId) localStorage.setItem("agent-desktop.selectedInteractionId", selectedId);
      else localStorage.removeItem("agent-desktop.selectedInteractionId");
    } catch { /* Storage is optional. */ }
  }, [selectedId]);

  // A number lookup can enrich the selected call, but cannot overwrite fresh
  // SSE metadata or bring back a call that has already left the active list.
  const [caller, setCaller] = useState(null);
  const interactionId = current?.id;
  const callControlId = current?.call_control_id;
  const fromNumber = current?.from_number;
  useEffect(() => {
    if (!callControlId || fromNumber?.trim()) return;
    const controller = new AbortController();
    fetch(`/api/contact-center/interactions/by-call-control-id?callControlId=${encodeURIComponent(callControlId)}`, {
      signal: controller.signal,
    })
      .then(res => res.json())
      .then(data => {
        const item = data.interaction;
        if (!controller.signal.aborted && data.ok && item?.from_number &&
            (item.id === interactionId || item.call_control_id === callControlId)) {
          setCaller({ interactionId, callControlId, number: item.from_number });
        }
      })
      .catch(() => { /* The live feed may still supply the number. */ });
    return () => controller.abort();
  }, [interactionId, callControlId, fromNumber]);
  const selectedInteraction = useMemo(() => {
    if (current && !current.from_number?.trim() && caller?.interactionId === current.id &&
        caller?.callControlId === current.call_control_id) return { ...current, from_number: caller.number };
    return current ?? null;
  }, [current, caller]);

  useEffect(() => {
    const isEnded = END_STATUSES.has(callStatus);
    const wasActive = lastStatusRef.current && lastStatusRef.current !== "idle";
    const isCleared = callStatus === "idle" && wasActive;
    const wasDisconnected =
      disconnectedTime &&
      disconnectedTime > 0 &&
      disconnectedTime !== lastDisconnectedTimeRef.current;
    lastStatusRef.current = callStatus;
    if (wasDisconnected) {
      lastDisconnectedTimeRef.current = disconnectedTime;

      // When call disconnects, refresh interactions list to remove it
      // This ensures timeout re-enqueued calls are immediately removed
      setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent("contact-center:refresh-interactions"),
        );
      }, 300);
    }

    // Trigger wrapup/disposition check if call ended, cleared, or disconnected
    if (!isEnded && !isCleared && !wasDisconnected) {
      return;
    }

    // Campaign disposition follows the same timing as wrap-up: only after WebRTC hangup/clear.
    if (pendingCampaignDispositionRef.current && campaignCallStartedRef.current) {
      setCampaignDispositionAssignment(pendingCampaignDispositionRef.current);
      pendingCampaignDispositionRef.current = null;
      campaignCallStartedRef.current = false;
    }

    // GlobalWrapupSheet is the sole owner of wrap-up presentation. AgentDesktop
    // only reacts to the disconnect for campaign disposition and list refresh.
  }, [callStatus, disconnectedTime]);

  const dashboardView = activeView === "dashboard";
  const dashboardDraft = useRef(null);
  const [directoryContactId, setDirectoryContactId] = useState(null);
  const directoryJourney = activeView === "customer-journey" && Boolean(directoryContactId);
  const selectRailView = useCallback(view => {
    setDirectoryContactId(null);
    setActiveView(view);
  }, []);
  useEffect(() => {
    const openCobrowse = (event) => {
      if (!event.detail?.open) return;
      const interaction = interactions.find((item) => String(item.id) === String(event.detail.workItemId));
      if (!interaction) return;
      setSelectedInteraction(interaction);
      setCobrowseFocusId(interaction.id);
      setActiveView("desktop");
    };
    window.addEventListener("contact-center:cobrowse-changed", openCobrowse);
    return () => window.removeEventListener("contact-center:cobrowse-changed", openCobrowse);
  }, [interactions]);

  // Save state to localStorage when activeView changes
  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.get("section") === "dashboard" || dashboardView) {
          if (dashboardView) url.searchParams.set("section", "dashboard");
          else url.searchParams.delete("section");
          url.searchParams.delete("edit");
          window.history.replaceState(window.history.state, "", url);
        }
        localStorage.setItem("agent-desktop.activeView", directoryJourney ? "contacts" : activeView);
      } catch (_) {}
    }
  }, [activeView, directoryJourney, dashboardView]);

  // The persistent portal provider owns notifications; report the actual rail view.
  useEffect(() => {
    setDesktopVisible(activeView === "desktop");
    return () => setDesktopVisible(false);
  }, [activeView, setDesktopVisible]);

  const [campaignRevision, refreshCampaignAssignment] = useReducer(value => value + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const res = await fetch("/api/contact-center/agent/campaigns/next", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await res.json();
        if (!controller.signal.aborted && res.ok && data.ok) {
          setCampaignAssignment(data.assignment || null);
          if (data.assignment?.id) campaignDialedAttemptRef.current = null;
        }
      } catch {
        // Retry on the next poll.
      } finally {
        pending = false;
      }
    }
    void refresh();
    const interval = setInterval(refresh, 10000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [campaignRevision]);

  const dialCampaignAssignment = useCallback(async (assignment = campaignAssignment) => {
    if (!assignment?.id || campaignDialing) return;
    setCampaignDialing(true);
    try {
      const res = await fetch("/api/contact-center/agent/campaigns/dial", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attemptId: assignment.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || data.execution?.reason || "Failed to prepare outbound call");
      campaignDialedAttemptRef.current = assignment.id;
      pendingCampaignDispositionRef.current = null;
      campaignCallStartedRef.current = false;
      // Core originates on the server and then delivers the agent leg through
      // the normal incoming-call UI. The browser never dials a second leg.
      notify({ title: "Outbound call scheduled", description: "The agent call will ring here when the contact answers." });
      setCampaignAssignment(null);
      setActiveView("desktop");
    } catch (err) {
      pendingCampaignDispositionRef.current = null;
      campaignCallStartedRef.current = false;
      notify({ title: "Outbound call failed", description: err.message || "Failed to start outbound call", variant: "error" });
    } finally {
      setCampaignDialing(false);
    }
  }, [campaignAssignment, campaignDialing]);

  const campaignPreviewInteraction = campaignAssignment ? {
    id: `campaign-preview-${campaignAssignment.id}`,
    direction: "outbound",
    state: "preview",
    interaction_type: "voice",
    is_contact_center: true,
    from_number: campaignAssignment.from_number || campaignAssignment.caller_id || "",
    to_number: campaignAssignment.to_number || "",
    from_name: campaignAssignment.campaign_name || "Campaign",
    metadata: {
      outbound_attempt_id: campaignAssignment.id,
      outbound_campaign_id: campaignAssignment.campaign_id,
      outbound_campaign_name: campaignAssignment.campaign_name,
      preview_only: true,
      agent_assist_config: campaignAssignment.agent_assist_config,
      contact_record: campaignAssignment.contact_record || {},
    },
  } : null;

  const journeyId = activeJourneyId(interactions.find(item => item.id === selectedInteraction?.id));
  const journeyUrl = !journeyAllowed || (directoryJourney && !canScreen("agent.desktop.contacts")) ? null
    : directoryJourney ? "/api/contact-center/agent/contacts/" + encodeURIComponent(directoryContactId) + "/customer-journey"
    : journeyId ? "/api/contact-center/agent/interactions/" + encodeURIComponent(journeyId) + "/customer-journey"
    : null;
  const sourceView = directoryJourney && canScreen("agent.desktop.contacts") ? "contacts" :
    activeView !== "customer-journey" && DATA_SOURCE_VIEW_LABELS[activeView] ? activeView : null;
  const [videoHeaderTarget, setVideoHeaderTarget] = useState(null);
  const videoSelected = activeView === "desktop" && selectedInteraction && channelDefinition(selectedInteraction.channel || selectedInteraction.interaction_type || "voice").viewer === "video";
  const detailTitle =
    activeView === "desktop"
      ? videoSelected ? "Video call" : "Interaction Details"
      : DATA_SOURCE_VIEW_LABELS[activeView] || "Interaction Details";
  const DetailIcon =
    AGENT_RAIL_ITEMS.find((item) => item.id === activeView)?.icon || Info;
  const selectedDefinition = selectedInteraction
    ? channelDefinition(selectedInteraction.channel || selectedInteraction.interaction_type || "voice")
    : null;

  return (
    <>
    <div
      className={`${SECTION_RAIL_PAGE_GRID_CLASS} ${styles.workspace}`}
      style={{ "--section-rail-width": SECTION_RAIL_WIDTH }}
      data-view={activeView}
    >
      <SectionRail
        className={styles.rail}
        items={AGENT_RAIL_ITEMS}
        activeId={activeView}
        onSelect={selectRailView}
        ariaLabel={tUi("Agent workspace sections")}
        screenGroup="agent.desktop"
      />

      <Card className={`${styles.interactions} flex h-full min-h-0 flex-col overflow-hidden`}>
        {chat.error && <p role="alert" className="px-3 py-2 text-xs text-destructive">{chat.error}</p>}
        <InteractionsList
          onChanged={chat.refresh}
          interactions={Array.isArray(interactions) ? interactions.filter(Boolean) : []}
          selectedId={selectedInteraction?.id}
          onOpenJourney={journeyAllowed ? (interaction) => {
            setDirectoryContactId(null);
            setSelectedInteraction(interaction);
            setCobrowseFocusId(null);
            setActiveView("customer-journey");
          } : undefined}
          onSelect={(interaction) => {
            setSelectedInteraction(interaction);
            setCobrowseFocusId(null);
            setActiveView("desktop");
          }}
          webrtcCallState={useActiveCallStore()}
          currentUsername={currentUsername}
        />
      </Card>

      {dashboardView ? (
        accessLoaded && canScreen("agent.desktop.dashboard")
          ? <AgentDashboard
              key={dashboardUser?.id}
              actions={dashboardActions}
              draftRef={dashboardDraft}
              refreshKey={interactions.map(item => `${item.id}:${item.state}:${item.version || 0}`).join("|")}
              onOpenInteraction={item => {
                const existing = interactions.find(row => String(row.id) === String(item.id));
                if (existing) {
                  setSelectedInteraction(existing);
                  setActiveView("desktop");
                }
              }}
            />
          : <Skeleton className="h-full" />
      ) : (
      <Card className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        <div className="px-4 py-3 bg-muted/50 border-b rounded-t-lg">
          <div className={`flex items-center justify-between gap-3 ${videoSelected ? "flex-wrap" : ""}`}>
            <div className="flex min-w-0 items-center gap-2">
              <div className="p-1.5 rounded-md bg-primary/10">
                <DetailIcon className="h-4 w-4 text-primary" />
              </div>
              <h2 className="truncate text-base font-semibold text-foreground">{tUi(detailTitle)}</h2>
              {activeView === "forms" && agentForms.length ? (
                <Select
                  value={selectedAgentFormId || undefined}
                  onValueChange={setSelectedAgentFormId}
                >
                  <SelectTrigger className="h-8 w-[240px]">
                    <SelectValue placeholder={tUi("Select form")} />
                  </SelectTrigger>
                  <SelectContent>
                    {agentForms.map((form) => (
                      <SelectItem key={form.id} value={form.id}>
                        {form.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
            </div>
            <div id="interaction-detail-header-actions" ref={setVideoHeaderTarget} className={videoSelected ? "min-w-0 flex-1" : "shrink-0"} />
          </div>
        </div>

        {activeView === "customer-journey" ? (
          <div className="min-h-0 flex-1 p-3">
            <AgentCustomerJourney key={journeyUrl || "empty"} url={journeyUrl}
              workItemId={directoryJourney ? null : journeyId}
              onBack={directoryJourney ? () => selectRailView("contacts") : undefined}
              loading={!accessLoaded || (!directoryJourney && interactionsLoading && !journeyId)} />
          </div>
        ) : activeView === "desktop" ? (
          selectedInteraction ? (selectedDefinition.capabilities?.cobrowse
            ? <CobrowseInteractionWorkspace key={selectedInteraction.id} interaction={selectedInteraction} autoOpen={cobrowseFocusId === selectedInteraction.id}>
              {selectedDefinition.viewer === "messages"
              ? <ChatInteractionDetail key={selectedInteraction.id} interaction={selectedInteraction} onChanged={chat.refresh} composeStore={chatComposerStore} />
              : selectedDefinition.viewer === "email"
                ? <EmailInteractionDetail key={selectedInteraction.id} interaction={selectedInteraction} onChanged={chat.refresh} />
                : selectedDefinition.viewer === "video"
                  ? <VideoInteractionDetail key={selectedInteraction.id} interaction={selectedInteraction} onChanged={chat.refresh} headerTarget={videoHeaderTarget} />
                  : <InteractionDetail interaction={selectedInteraction} />}
            </CobrowseInteractionWorkspace>
            : selectedDefinition.viewer === "task" ? <TaskDetail key={selectedInteraction.id} interaction={selectedInteraction} onChanged={chat.refresh}/> : selectedDefinition.viewer === "email"
              ? <EmailInteractionDetail key={selectedInteraction.id} interaction={selectedInteraction} onChanged={chat.refresh} />
              : <InteractionDetail interaction={selectedInteraction} />
          ) : !feedsReady && !campaignAssignment ? (
            <div className="space-y-3 p-4" aria-busy="true">
              <Skeleton className="h-16 rounded-xl" />
              <Skeleton className="h-48 rounded-xl" />
            </div>
          ) : campaignAssignment ? (
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <OutboundCampaignRecord
                assignment={campaignAssignment}
                dialing={campaignDialing}
                onDial={() => dialCampaignAssignment(campaignAssignment)}
              />
              {campaignPreviewInteraction ? <div className="min-h-[420px] overflow-hidden rounded-xl border bg-background"><InteractionDetail interaction={campaignPreviewInteraction} /></div> : null}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
              <PhoneCall className="h-10 w-10 text-gray-500" />
              <p>{tUi("Waiting for an interaction...")}</p>
            </div>
          )
        ) : null}
        {sourceView && (
          <div className={directoryJourney ? "hidden" : "min-h-0 flex-1"}>
            <AgentDataSources
              view={sourceView}
              onOpenContactJourney={journeyAllowed ? (contactId) => {
                setDirectoryContactId(contactId);
                setActiveView("customer-journey");
              } : undefined}
              selectedInteraction={selectedInteraction}
              selectedFormId={selectedAgentFormId}
              onSelectedFormIdChange={setSelectedAgentFormId}
              onFormsLoaded={setAgentForms}
              hideFormsHeader={activeView === "forms"}
              onBackToInteraction={() => {
                setActiveView("desktop");
              }}
            />
          </div>
        )}
      </Card>
      )}
    </div>
    <CampaignDispositionSheet
      assignment={campaignDispositionAssignment}
      open={Boolean(campaignDispositionAssignment)}
      onClose={() => setCampaignDispositionAssignment(null)}
      onSubmitted={() => {
        setCampaignDispositionAssignment(null);
        refreshCampaignAssignment();
      }}
    />
    </>
  );
}
