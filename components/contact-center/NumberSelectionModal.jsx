"use client";
import { scheduleLoad } from "../../lib/schedule-load.mjs";
import useDialStore from "@/lib/stores/dial-store";
import { voiceFetch, voiceEndpointRegistration } from "@/lib/telephony/endpoint-client";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { statusLabel } from "@/lib/i18n/status-labels.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Phone,
  Users,
  UserCircle,
  CheckCircle2,
  UserCheck,
  Smartphone,
  Building2,
  Home,
  Network,
  Bot,
  UsersRound,
  Clock,
  PhoneCall,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  STATUS_ICON_MAP,
  STATUS_NAME_ICON_FALLBACK,
  DEFAULT_STATUS_ICON,
} from "@/config/status-icons";

// Prevent hydration mismatch by only rendering Select components after mount
// Radix UI generates random IDs that differ between server and client renders
const subscribeMounted = () => () => {};
function ClientOnlySelect({ children, ...props }) {
  const tUi = useUiText();
  const mounted = useSyncExternalStore(subscribeMounted, () => true, () => false);

  if (!mounted) {
    // Return a placeholder that matches SelectTrigger styling
    return (
      <div className="border-input data-placeholder:text-muted-foreground flex h-9 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs">
        <span className="text-muted-foreground">{tUi("Loading...")}</span>
      </div>
    );
  }

  return <Select {...props}>{children}</Select>;
}

/**
 * Extract all available phone numbers from a customer or patient record
 */
function extractPhoneNumbers(record, recordType) {
  const numbers = [];
  const phoneFields = [
    { key: "phone", label: "Phone", icon: Phone, color: "text-blue-500" },
    {
      key: "mobile",
      label: "Mobile",
      icon: Smartphone,
      color: "text-green-500",
    },
    {
      key: "business_phone_1",
      label: "Business Phone 1",
      icon: Building2,
      color: "text-purple-500",
    },
    {
      key: "business_phone_2",
      label: "Business Phone 2",
      icon: Building2,
      color: "text-purple-500",
    },
    {
      key: "home_phone_1",
      label: "Home Phone 1",
      icon: Home,
      color: "text-orange-500",
    },
    {
      key: "home_phone_2",
      label: "Home Phone 2",
      icon: Home,
      color: "text-orange-500",
    },
    { key: "sip_uri", label: "SIP URI", icon: Network, color: "text-cyan-500" },
  ];

  for (const field of phoneFields) {
    const value = record[field.key];
    if (value && String(value).trim() !== "") {
      numbers.push({
        value: String(value).trim(),
        label: field.label,
        type: field.key === "sip_uri" ? "sip" : "phone",
        icon: field.icon,
        iconColor: field.color,
      });
    }
  }

  return numbers;
}

export function NumberSelectionModal({
  open,
  onOpenChange,
  onSelect,
  mode = "dial", // "dial" or "transfer"
  title,
  description,
}) {
  const tUi = useUiText();
  const mounted = useSyncExternalStore(subscribeMounted, () => true, () => false);
  const [selectionType, setSelectionType] = useState("users"); // "users", "contact", "assistants", or "manual"
  const [selectedRecordId, setSelectedRecordId] = useState("");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [selectedAssistantId, setSelectedAssistantId] = useState("");
  const [selectedNumber, setSelectedNumber] = useState("");
  const [manualNumber, setManualNumber] = useState("");
  const {outboundIdentity,setOutboundIdentity} = useDialStore();
  const [identities,setIdentities] = useState(null), [identityError,setIdentityError] = useState("");
  const [extensionLookup,setExtensionLookup] = useState(null);
  const shortNumber = /^[1-9]\d{2,4}$/.test(manualNumber.trim());
  useEffect(() => scheduleLoad(() => {
    if (!open || mode !== "dial") return;
    const controller = new AbortController();
    setIdentities(null); setIdentityError("");
    fetch("/api/telephony/dial-options",{signal:controller.signal}).then(async r => {
      const data = await r.json(); if (!r.ok) throw Error(data.error);
      setIdentities(data.identities);
      setOutboundIdentity(data.selectedIdentity || "personal");
    }).catch(e => {if(!controller.signal.aborted)setIdentityError(e.message);});
    return () => controller.abort();
  }),[open,mode,setOutboundIdentity]);
  useEffect(() => {
    if (!open || !shortNumber) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/telephony/dial-options?extension=${encodeURIComponent(manualNumber.trim())}`,{signal:controller.signal})
        .then(async r => {const data=await r.json(); if(!r.ok)throw Error(data.error); setExtensionLookup({...data,query:manualNumber.trim()});})
        .catch(e => {if(!controller.signal.aborted)setExtensionLookup({error:e.message,query:manualNumber.trim()});});
    },250);
    return () => {clearTimeout(timer);controller.abort();};
  },[manualNumber,open,shortNumber]);

  const [agents, setAgents] = useState([]);
  const [agentStats, setAgentStats] = useState(null);
  const [selectedAgentNumber, setSelectedAgentNumber] = useState("");
  const [agentFullProfiles, setAgentFullProfiles] = useState(new Map());
  const [customers, setCustomers] = useState([]);
  const [patients, setPatients] = useState([]);
  const [registeredUsers, setRegisteredUsers] = useState([]);
  const [assistants, setAssistants] = useState([]);
  const [loading, setLoading] = useState(false);
  const [user, setUser] = useState(null);

  // Refs for polling intervals
  const agentStatsIntervalRef = useRef(null);

  // Ensure component is mounted before rendering to prevent hydration mismatch


  // Default title and description based on mode
  const defaultTitle =
    mode === "transfer" ? "Transfer Call" : "Select Number to Call";
  const defaultDescription =
    mode === "transfer"
      ? "Choose where to transfer this call"
      : "Choose a number from contacts, users, AI agents, or enter manually";

  const modalTitle = title || defaultTitle;
  const modalDescription = description || defaultDescription;

  // Load user info and records
  const loadUserAndRecords = async () => {
    setLoading(true);
    try {
      // Get current user
      const userRes = await fetch("/api/auth/me", { cache: "no-store" });
      const userData = await userRes.json();
      if (userData.isAuth && userData.user) {
        setUser(userData.user);

        // Fetch customers and patients for this user via server-side endpoint
        const contactsRes = await fetch("/api/user/contacts", {
          cache: "no-store",
        });
        const contactsData = await contactsRes.json();

        if (contactsData.ok) {
          setCustomers(contactsData.customers || []);
          setPatients(contactsData.patients || []);
          setRegisteredUsers(contactsData.users || []);
          setAssistants(contactsData.assistants || []);

          // Build map of user profiles by ID for quick lookup
          const profileMap = new Map();
          (contactsData.users || []).forEach((user) => {
            profileMap.set(user.id, user);
          });
          setAgentFullProfiles(profileMap);
        }

        // Load agents stats
        const agentsRes = await fetch("/api/contact-center/stats/agents", {
          cache: "no-store",
        });
        const agentsData = await agentsRes.json();
        if (agentsData.stats && Array.isArray(agentsData.stats)) {
          setAgents(agentsData.stats);
        }
      }
    } catch (err) {
      console.error("Failed to load records:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => scheduleLoad(() => {
    if (open) {
      loadUserAndRecords();
      // Reset selections when modal opens
      setSelectedRecordId("");
      setSelectedUserId("");
      setSelectedAssistantId("");
      setSelectedNumber("");
      setSelectedAgentNumber("");
      setManualNumber("");
      setSelectionType("users");
      setAgentStats(null);
    } else {
      // Clear intervals when modal closes
      if (agentStatsIntervalRef.current) {
        clearInterval(agentStatsIntervalRef.current);
        agentStatsIntervalRef.current = null;
      }
    }
  }), [open]);

  // Load agent stats when agent is selected
  const loadAgentStats = async (agentId) => {
    try {
      const res = await fetch(
        `/api/contact-center/stats/agents?userId=${encodeURIComponent(agentId)}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (data.stats && data.stats.length > 0) {
        setAgentStats(data.stats[0]);
      }
    } catch (err) {
      console.error("[NumberSelectionModal] Failed to load agent stats:", err);
    }
  };

  useEffect(() => scheduleLoad(() => {
    if (open && selectedUserId) {
      loadAgentStats(selectedUserId);
      // Set up polling for agent stats
      if (agentStatsIntervalRef.current) {
        clearInterval(agentStatsIntervalRef.current);
      }
      agentStatsIntervalRef.current = setInterval(() => {
        loadAgentStats(selectedUserId);
      }, 2000);
    } else {
      if (agentStatsIntervalRef.current) {
        clearInterval(agentStatsIntervalRef.current);
        agentStatsIntervalRef.current = null;
      }
    }

    return () => {
      if (agentStatsIntervalRef.current) {
        clearInterval(agentStatsIntervalRef.current);
      }
    };
  }), [open, selectedUserId]);



  // Get agent numbers (Softphone first, then mobile, then voice)
  const getAgentNumbers = (agentStats, fullUserProfile) => {
    const numbers = [];

    // Merge agent stats with full user profile to get telephony_user_name
    const telephonyUserName =
      fullUserProfile?.telephony_user_name ||
      agentStats?.telephonyUserName ||
      agentStats?.telephony_user_name;
    const mobile = fullUserProfile?.mobile || agentStats?.mobile;
    const voiceNumber =
      fullUserProfile?.voice_number ||
      agentStats?.voiceNumber ||
      agentStats?.voice_number;

    // First: Softphone (if telephony_user_name exists)
    const extension = fullUserProfile?.extension || agentStats?.extension;
    if (extension || (telephonyUserName && String(telephonyUserName).trim() !== "")) {
      numbers.push({
        value: extension || `sip:${telephonyUserName}@sip.telnyx.com`,
        label: extension ? tUi("Extension · {extension}", {extension}) : "Phone (internal)",
        type: "sip",
        icon: Network,
        iconColor: "text-cyan-500",
      });
    }

    // Second: Mobile
    if (mobile && String(mobile).trim() !== "") {
      numbers.push({
        value: String(mobile).trim(),
        label: "Mobile",
        type: "phone",
        icon: Smartphone,
        iconColor: "text-green-500",
      });
    }

    // Third: Voice Number
    if (voiceNumber && String(voiceNumber).trim() !== "") {
      numbers.push({
        value: String(voiceNumber).trim(),
        label: "Voice Number",
        type: "phone",
        icon: Phone,
        iconColor: "text-blue-500",
      });
    }

    return numbers;
  };

  // Get all records with their available numbers
  const recordsWithNumbers = [
    ...customers.map((c) => ({
      ...c,
      recordType: "customer",
      numbers: extractPhoneNumbers(c, "customer"),
      displayName:
        `${c.first_name || ""} ${c.last_name || ""}`.trim() ||
        c.customer_id ||
        "Unknown Customer",
    })),
    ...patients.map((p) => ({
      ...p,
      recordType: "patient",
      numbers: extractPhoneNumbers(p, "patient"),
      displayName:
        `${p.first_name || ""} ${p.last_name || ""}`.trim() ||
        p.patient_id ||
        "Unknown Patient",
    })),
  ].filter((r) => r.numbers.length > 0); // Only show records with at least one number

  // Get numbers for selected record
  const selectedRecord = recordsWithNumbers.find(
    (r) => r.id === selectedRecordId,
  );
  const availableNumbers = selectedRecord?.numbers || [];

  // Get numbers for selected user (for contacts section)
  const selectedUser = registeredUsers.find((u) => u.id === selectedUserId);
  const userNumbers = [];
  if (selectedUser) {
    if (
      selectedUser.voice_number &&
      String(selectedUser.voice_number).trim() !== ""
    ) {
      userNumbers.push({
        value: String(selectedUser.voice_number).trim(),
        label: "Voice Number",
        type: "phone",
        icon: Phone,
        iconColor: "text-blue-500",
      });
    }
    if (selectedUser.mobile && String(selectedUser.mobile).trim() !== "") {
      userNumbers.push({
        value: String(selectedUser.mobile).trim(),
        label: "Mobile",
        type: "phone",
        icon: Smartphone,
        iconColor: "text-green-500",
      });
    }
  }

  // Get agent numbers for users section
  const selectedAgent = agents.find((a) => a.userId === selectedUserId);
  const selectedAgentFullProfile = agentFullProfiles.get(selectedUserId);
  const agentNumbers = selectedAgent
    ? getAgentNumbers(selectedAgent, selectedAgentFullProfile)
    : [];

  const handleConfirm = () => {
    let numberToSelect = "";

    if (selectionType === "users" && selectedUserId && selectedAgentNumber) {
      numberToSelect = selectedAgentNumber;
    } else if (
      selectionType === "contact" &&
      selectedRecordId &&
      selectedNumber
    ) {
      numberToSelect = selectedNumber;
    } else if (selectionType === "assistants" && selectedAssistantId) {
      // Generate SIP URI for assistant: sip:user@{assistantId}.sip.telnyx.com
      numberToSelect = `sip:user@${selectedAssistantId}.sip.telnyx.com`;
    } else if (selectionType === "manual" && manualNumber.trim()) {
      numberToSelect = manualNumber.trim();
    }

    if (numberToSelect) {
      onSelect?.(numberToSelect);
      // Close modal after selection
      onOpenChange(false);
    }
  };

  const isValid = () => {
    if (selectionType === "users") {
      return selectedUserId && selectedAgentNumber;
    } else if (selectionType === "contact") {
      return selectedRecordId && selectedNumber;
    } else if (selectionType === "assistants") {
      return selectedAssistantId;
    } else if (selectionType === "manual") {
      const v = manualNumber.trim();
      return shortNumber ? extensionLookup?.query === v && !extensionLookup.error : /^\+[1-9]\d{6,14}$/.test(v) || /^sip:[^@\s]+@[^\s]+$/.test(v);
    }
    return false;
  };

  // Don't render modal content until mounted to prevent hydration mismatch
  if (!mounted) {
    return null;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px] dark:bg-zinc-900">
        <DialogHeader>
          <DialogTitle>{tUi(modalTitle)}</DialogTitle>
          <DialogDescription>{tUi(modalDescription)}</DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {mode === "dial" && <div className="space-y-2">
            <Label>{tUi("Call on behalf of")}</Label>
            {identityError ? <p role="alert" className="text-sm text-destructive">{identityError}</p> : !identities ? <Skeleton className="h-10 w-full" /> :
              <Select value={outboundIdentity} onValueChange={async identity => {
                try {
                if (voiceEndpointRegistration()) {
                  const response = await voiceFetch("/api/telephony/dial-options", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ identity }) });
                  if (!response.ok) { setIdentityError((await response.json()).error); return; }
                }
                setOutboundIdentity(identity);
                } catch { setIdentityError(tUi("Could not save calling identity.")); }
              }}>
                <SelectTrigger data-testid="outbound-identity"><SelectValue /></SelectTrigger>
                <SelectContent>{identities.map(i => <SelectItem key={i.id} value={i.id}>
                  {`${i.kind === "personal" ? tUi("My number") : i.label} · ${i.number || tUi("Not configured")}`}
                </SelectItem>)}</SelectContent>
              </Select>}
            <p className="text-xs text-muted-foreground">{tUi("Internal calls use your personal identity. External queue calls are reported against the selected queue.")}</p>
          </div>}
          <Tabs value={selectionType} onValueChange={setSelectionType}>
            <TabsList className="w-full">
              {[['users','Users',UserCheck],['contact','Contacts',Users],['assistants','AI Agents',Bot],['manual','Manual',Phone]].map(([value,label,Icon]) =>
                <TabsTrigger key={value} value={value} data-testid={value === "manual" ? "dial-manual" : undefined} className="flex-1 gap-2"><Icon className="h-4 w-4" />{tUi(label)}</TabsTrigger>)}
            </TabsList>
          </Tabs>

          {/* Users Selection */}
          {selectionType === "users" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-sm font-semibold flex items-center gap-2">
                  <UserCheck className="h-4 w-4 text-purple-600" />{tUi("Select User")}</Label>
                {loading ? (
                  <div className="text-sm text-muted-foreground flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />{tUi("Loading users...")}</div>
                ) : agents.length === 0 ? (
                  <div className="text-sm text-muted-foreground">{tUi("No users found")}</div>
                ) : (
                  <ClientOnlySelect
                    value={selectedUserId}
                    onValueChange={(value) => {
                      setSelectedUserId(value);
                      setSelectedAgentNumber("");
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={tUi("Choose a user")} />
                    </SelectTrigger>
                    <SelectContent>
                      {agents.map((agent) => {
                        const displayName =
                          `${agent.firstName || ""} ${agent.lastName || ""}`.trim() ||
                          agent.username ||
                          tUi("Unknown User");
                        // Get status icon (will fetch status metadata later if needed)
                        const StatusIcon =
                          STATUS_NAME_ICON_FALLBACK[agent.status] ||
                          STATUS_ICON_MAP[DEFAULT_STATUS_ICON];
                        const statusColor =
                          agent.status === "Available"
                            ? "text-green-600"
                            : agent.status === "Busy"
                              ? "text-orange-600"
                              : agent.status === "Away"
                                ? "text-yellow-600"
                                : "text-gray-600";
                        return (
                          <SelectItem key={agent.userId} value={agent.userId}>
                            <div className="flex items-center gap-2">
                              <StatusIcon
                                className={cn("h-4 w-4", statusColor)}
                              />
                              <span className="font-medium">{displayName}</span>
                              <span className={cn("text-xs", statusColor)}>
                                ({statusLabel(tUi, agent.status)})
                              </span>
                            </div>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </ClientOnlySelect>
                )}
              </div>

              {selectedAgent && (
                <div className="space-y-3 p-4 bg-muted rounded-lg">
                  {agentStats ? (
                    <>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <Label className="text-xs text-muted-foreground">{tUi("Status")}</Label>
                          <div className="flex items-center gap-2 mt-1">
                            {(() => {
                              const StatusIcon =
                                STATUS_NAME_ICON_FALLBACK[agentStats.status] ||
                                STATUS_ICON_MAP[DEFAULT_STATUS_ICON];
                              const statusColor =
                                agentStats.status === "Available"
                                  ? "text-green-600"
                                  : agentStats.status === "Busy"
                                    ? "text-orange-600"
                                    : agentStats.status === "Away"
                                      ? "text-yellow-600"
                                      : "text-gray-600";
                              return (
                                <>
                                  <StatusIcon
                                    className={cn("h-4 w-4", statusColor)}
                                  />
                                  <span
                                    className={cn(
                                      "text-sm font-medium",
                                      statusColor,
                                    )}
                                  >
                                    {agentStats.status || tUi("Unknown")}
                                  </span>
                                </>
                              );
                            })()}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground">{tUi("On Call")}</Label>
                          <div className="mt-1">
                            {(() => {
                              const currentCallsCount =
                                typeof agentStats.currentCalls === "number"
                                  ? agentStats.currentCalls
                                  : agentStats.currentCalls?.length || 0;
                              const isOnCall = currentCallsCount > 0;
                              return (
                                <Badge
                                  className={cn(
                                    "text-xs",
                                    isOnCall
                                      ? "bg-green-500 text-white"
                                      : "bg-gray-500 text-white",
                                  )}
                                >
                                  {isOnCall ? tUi("Yes") : tUi("No")}
                                </Badge>
                              );
                            })()}
                          </div>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="text-sm text-muted-foreground flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />{tUi("Loading user statistics...")}</div>
                  )}
                </div>
              )}

              {selectedAgent && agentNumbers.length > 0 && (
                <div className="space-y-2">
                  <Label className="text-sm font-semibold flex items-center gap-2">
                    <Phone className="h-4 w-4 text-green-600" />{tUi("Select Number")}</Label>
                  <ClientOnlySelect
                    value={selectedAgentNumber}
                    onValueChange={setSelectedAgentNumber}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={tUi("Choose a number")} />
                    </SelectTrigger>
                    <SelectContent>
                      {agentNumbers.map((num, idx) => {
                        const IconComponent = num.icon || Phone;
                        return (
                          <SelectItem key={idx} value={num.value}>
                            <div className="flex items-center gap-2">
                              <IconComponent
                                className={cn(
                                  "h-4 w-4",
                                  num.iconColor || "text-gray-500",
                                )}
                              />
                              <span className="font-medium">
                                {num.type === "sip" ? num.label : num.value}
                              </span>
                              {num.type !== "sip" && (
                                <span className="text-xs text-muted-foreground">
                                  ({num.label})
                                </span>
                              )}
                            </div>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </ClientOnlySelect>
                </div>
              )}
            </div>
          )}

          {/* Contact Selection */}
          {selectionType === "contact" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-sm font-semibold flex items-center gap-2">
                  <Users className="h-4 w-4 text-blue-600" />{tUi("Select Contact")}</Label>
                {loading ? (
                  <div className="text-sm text-muted-foreground">{tUi("Loading contacts...")}</div>
                ) : recordsWithNumbers.length === 0 ? (
                  <div className="text-sm text-muted-foreground">{tUi("No contacts with phone numbers found")}</div>
                ) : (
                  <ClientOnlySelect
                    value={selectedRecordId}
                    onValueChange={setSelectedRecordId}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={tUi("Choose a contact")} />
                    </SelectTrigger>
                    <SelectContent>
                      {recordsWithNumbers.map((record) => (
                        <SelectItem key={record.id} value={record.id}>
                          <div className="flex items-center gap-2">
                            {record.recordType === "customer" ? (
                              <UserCircle className="h-4 w-4 text-blue-500" />
                            ) : (
                              <UserCircle className="h-4 w-4 text-purple-500" />
                            )}
                            <span className="font-medium">
                              {record.displayName}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              (
                              {record.recordType === "customer"
                                ? tUi("Customer")
                                : tUi("Patient")}
                              )
                            </span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </ClientOnlySelect>
                )}
              </div>

              {selectedRecord && availableNumbers.length > 0 && (
                <div className="space-y-2">
                  <Label className="text-sm font-semibold flex items-center gap-2">
                    <Phone className="h-4 w-4 text-green-600" />{tUi("Select Number")}</Label>
                  <ClientOnlySelect
                    value={selectedNumber}
                    onValueChange={setSelectedNumber}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={tUi("Choose a number")} />
                    </SelectTrigger>
                    <SelectContent>
                      {availableNumbers.map((num, idx) => {
                        const IconComponent = num.icon || Phone;
                        return (
                          <SelectItem key={idx} value={num.value}>
                            <div className="flex items-center gap-2">
                              <IconComponent
                                className={cn(
                                  "h-4 w-4",
                                  num.iconColor || "text-gray-500",
                                )}
                              />
                              <span className="font-medium">{num.value}</span>
                              <span className="text-xs text-muted-foreground">
                                ({num.label})
                              </span>
                            </div>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </ClientOnlySelect>
                </div>
              )}
            </div>
          )}

          {/* AI Agents Selection */}
          {selectionType === "assistants" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-sm font-semibold flex items-center gap-2">
                  <Bot className="h-4 w-4 text-indigo-600" />{tUi("Select AI Agent")}</Label>
                {loading ? (
                  <div className="text-sm text-muted-foreground">{tUi("Loading AI agents...")}</div>
                ) : assistants.length === 0 ? (
                  <div className="text-sm text-muted-foreground">{tUi("No AI agents found")}</div>
                ) : (
                  <ClientOnlySelect
                    value={selectedAssistantId}
                    onValueChange={setSelectedAssistantId}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={tUi("Choose an AI agent")} />
                    </SelectTrigger>
                    <SelectContent>
                      {assistants.map((assistant) => (
                        <SelectItem key={assistant.id} value={assistant.id}>
                          <div className="flex items-center gap-2">
                            <Bot className="h-4 w-4 text-indigo-500" />
                            <span className="font-medium">
                              {assistant.name || assistant.id}
                            </span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </ClientOnlySelect>
                )}
                {selectedAssistantId && (
                  <p className="text-xs text-muted-foreground">
                    {mode === "transfer" ? tUi("Will transfer to") : tUi("Will call")}{tUi(": sip:user@")}{selectedAssistantId}{tUi(".sip.telnyx.com")}</p>
                )}
              </div>
            </div>
          )}

          {/* Manual Entry */}
          {selectionType === "manual" && (
            <div className="space-y-2">
              <Label className="text-sm font-semibold flex items-center gap-2">
                <Phone className="h-4 w-4 text-green-600" />{tUi("Phone Number or SIP URI")}</Label>
              <Input
                type="tel"
                data-testid="dial-number" placeholder={tUi("Extension, +1234567890 or sip:user@domain.com")}
                value={manualNumber}
                onChange={(e) => setManualNumber(e.target.value)}
                className="w-full"
              />
              {shortNumber && (!extensionLookup || extensionLookup.query !== manualNumber.trim() ? <Skeleton className="h-12 w-full" /> :
                extensionLookup.error ? <p role="alert" className="text-sm text-destructive">{extensionLookup.error}</p> :
                <div data-testid="extension-match" className="flex items-center gap-3 rounded-lg border bg-muted/40 p-3">
                  {extensionLookup.type === "user" ? <UserCheck className="h-5 w-5 text-violet-500" /> : extensionLookup.type === "queue" ? <Users className="h-5 w-5 text-emerald-500" /> : <Phone className="h-5 w-5 text-sky-500" />}
                  <div><p className="font-medium">{extensionLookup.label}</p><p className="text-xs text-muted-foreground">{extensionLookup.type} · {extensionLookup.extension}</p></div>
                </div>)}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex justify-end gap-2 pt-4 border-t">
            <Button variant="outline" onClick={() => onOpenChange(false)}>{tUi("Cancel")}</Button>
            <Button
              data-testid="dial-number-confirm" onClick={handleConfirm}
              disabled={!isValid() || loading}
              className="min-w-[120px]"
            >
              {mode === "transfer" ? tUi("Transfer") : tUi("Select")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
