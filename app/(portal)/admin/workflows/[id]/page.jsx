"use client";
import { sourceText } from "@/lib/i18n/source-text.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useRouter, useParams } from "next/navigation";
import { AdminPageContent, AdminPageHeader, AdminPageShell } from "@/components/contact-center/WorkspacePageLayout";
import { CHIT_CHAT_INTENT, DEFAULT_TURN_ANALYSIS, dictionaryLabels, isChitChat, validateTurnAnalysis } from "@/lib/agent-assist/turn-analysis-config.mjs";
import { identifierRules, validMask, withIdentifierMask } from "@/lib/agent-assist/identifier-format.mjs";
import SlotMcpBindingEditor from "@/components/admin/SlotMcpBindingEditor";
import { AutomationsSectionPage } from "@/components/admin/AutomationsSectionNav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import AIModels from "@/components/assistants/AIModels";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  IconDeviceFloppy,
  IconLock,
  IconGitBranch,
  IconLoader2,
  IconPlus,
  IconTrash,
  IconEdit,
  IconGripVertical,
  IconChevronRight,
  IconCheck,
  IconX,
  IconRobot,
  IconTestPipe2,
  IconRefresh,
  IconCircleDashed,
  IconCircleX,
} from "@tabler/icons-react";
import CreateAgentSheet from "@/components/workflows/CreateAgentSheet";
import { notify } from "@/components/ToastNotify";
import { cn } from "@/lib/utils";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

const WORKFLOW_CATEGORIES = [
  "Sales",
  "Support",
  "Onboarding",
  "Fulfillment",
  "Operations",
  "HR",
  "Other",
];

function flowNodes(flow = {}) {
  if (Array.isArray(flow.nodes)) return flow.nodes;
  if (typeof flow.nodes === "string") {
    try { return JSON.parse(flow.nodes); } catch { return []; }
  }
  return [];
}

function isFormSubmitFlow(flow = {}) {
  const textFields = [flow.initiator, flow.trigger, flow.trigger_type, flow.triggerType, flow.metadata?.initiator, flow.metadata?.trigger, flow.metadata?.trigger_type, flow.metadata?.triggerType]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase().replace(/[\s-]+/g, "_"));
  return textFields.includes("form_submit") || flowNodes(flow).some((node) => node?.data?.nodeType === "form_submit" || node?.type === "form_submit");
}

function dataActionTitle(flow = {}, tUi = sourceText) {
  return flow.name || flow.display_name || flow.displayName || tUi("Untitled data action");
}

export default function WorkflowEditorPage() {
  const tUi = useUiText();
  const router = useRouter();
  const params = useParams();
  const workflowId = params.id;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [workflow, setWorkflow] = useState(null);
  const [stages, setStages] = useState([]);
  // Slot names across the workflow, so the MCP binding editor can hint at the
  // slots a tool result may be written into.
  const allSlotNames = useMemo(
    () =>
      stages
        .flatMap((stage) => stage.items || [])
        .filter((item) => item?.type === "slot" && item.slot_name)
        .map((item) => item.slot_name),
    [stages],
  );
  const [selectedStageId, setSelectedStageId] = useState(null);
  const [selectedItemId, setSelectedItemId] = useState(null);
  const [itemEditorDirty, setItemEditorDirty] = useState(false);
  const [showExitDialog, setShowExitDialog] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState(null);
  const navigationConfirmedRef = useRef(false);

  // Edit states
  const [editingWorkflow, setWorkflowEditorOpen] = useState(false);
  const [workflowForm, setWorkflowForm] = useState({
    name: "",
    description: "",
    category: "",
    is_active: false,
    llm_model: "", // empty = inherit the Admin → AI Copilot "Workflow analysis" model
    llm_fallback_model: "", // optional; empty = no fallback model
    llm_reasoning_enabled: false,
    llm_max_output_tokens: 1200,
    llm_confidence_threshold: 0.95,
    data_action_buttons: [],
    turn_analysis: DEFAULT_TURN_ANALYSIS,
  });
  const [dataActions, setDataActions] = useState([]);
  const [dataActionsLoading, setDataActionsLoading] = useState(false);
  
  // LLM models
  const [llmModels, setLlmModels] = useState([]);
  const [inheritedModel, setInheritedModel] = useState(null); // AI Copilot "Workflow analysis" default {model, source}
  const [loadingModels, setLoadingModels] = useState(false);
  
  // AI Agent
  const [showCreateAgentSheet, setShowCreateAgentSheet] = useState(false);
  const [updatingAssistant, setUpdatingAssistant] = useState(false);
  const [assistantExists, setAssistantExists] = useState(true);
  const [showUpdateConfirmDialog, setShowUpdateConfirmDialog] = useState(false);
  const [showDeleteAgentDialog, setShowDeleteAgentDialog] = useState(false);
  const [deletingAgent, setDeletingAgent] = useState(false);
  const [deletionSteps, setDeletionSteps] = useState([
    { id: "assistant", label: "Delete AI Assistant", status: "pending" },
    { id: "insights", label: "Delete Insight Templates", status: "pending" },
    { id: "group", label: "Delete Insight Group", status: "pending" },
    { id: "cleanup", label: "Clear Workflow References", status: "pending" },
  ]);
  const [deletionComplete, setDeletionComplete] = useState(false);
  
  // Update progress tracking
  const [updateSteps, setUpdateSteps] = useState([
    { id: "instructions", label: "Update Assistant Instructions", status: "pending" },
    { id: "insights", label: "Sync Insight Templates", status: "pending" },
    { id: "group", label: "Update Insight Group", status: "pending" },
  ]);
  const [updateComplete, setUpdateComplete] = useState(false);

  // New stage dialog
  const [showNewStageDialog, setShowNewStageDialog] = useState(false);
  const [newStageName, setNewStageName] = useState("");
  const [savingStage, setSavingStage] = useState(false);

  // New item dialog
  const [showNewItemDialog, setShowNewItemDialog] = useState(false);
  const [newItemForm, setNewItemForm] = useState({ label: "", description: "" });
  const [savingItem, setSavingItem] = useState(false);

  // Editing stage
  const [editingStageId, setEditingStageId] = useState(null);
  const [editingStageName, setEditingStageName] = useState("");

  // DnD sensors
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Handle stage reorder via drag & drop
  async function handleStageReorder(event) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = stages.findIndex((s) => s.id === active.id);
    const newIndex = stages.findIndex((s) => s.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    const reorderedStages = arrayMove(stages, oldIndex, newIndex);
    setStages(reorderedStages);

    // Persist order to backend
    try {
      const updates = reorderedStages.map((s, idx) => ({
        id: s.id,
        order_index: idx,
      }));
      for (const update of updates) {
        await fetch(
          `/api/admin/workflows/${workflowId}/stages/${update.id}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ order_index: update.order_index }),
          }
        );
      }
    } catch (err) {
      notify({
        title: "Reorder failed",
        description: String(err.message || err),
        variant: "error",
      });
      loadWorkflow();
    }
  }

  // Handle item reorder via drag & drop
  async function handleItemReorder(event) {
    const { active, over } = event;
    if (!over || active.id === over.id || !selectedStageId) return;

    const currentItems = stages.find((s) => s.id === selectedStageId)?.items || [];
    const oldIndex = currentItems.findIndex((i) => i.id === active.id);
    const newIndex = currentItems.findIndex((i) => i.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    const reorderedItems = arrayMove(currentItems, oldIndex, newIndex);

    // Update local state
    setStages(
      stages.map((s) =>
        s.id === selectedStageId ? { ...s, items: reorderedItems } : s
      )
    );

    // Persist order to backend
    try {
      const updates = reorderedItems.map((item, idx) => ({
        id: item.id,
        order_index: idx,
      }));
      for (const update of updates) {
        await fetch(
          `/api/admin/workflows/${workflowId}/items/${update.id}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ order_index: update.order_index }),
          }
        );
      }
    } catch (err) {
      notify({
        title: "Reorder failed",
        description: String(err.message || err),
        variant: "error",
      });
      loadWorkflow();
    }
  }

  // Load workflow
  const loadWorkflow = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/workflows/${workflowId}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to load workflow");

      setWorkflow(data.workflow);
      setWorkflowForm({
        name: data.workflow.name,
        description: data.workflow.description || "",
        category: data.workflow.category || "",
        is_active: data.workflow.is_active,
        llm_model: data.workflow.llm_model || "",
        llm_fallback_model: data.workflow.llm_fallback_model || "",
        llm_reasoning_enabled: data.workflow.llm_reasoning_enabled === true,
        llm_max_output_tokens: data.workflow.llm_max_output_tokens ?? 1200,
        llm_confidence_threshold: data.workflow.llm_confidence_threshold ?? 0.95,
        turn_analysis: { ...DEFAULT_TURN_ANALYSIS, ...data.workflow.turn_analysis },
        data_action_buttons: Array.isArray(data.workflow.data_action_buttons) ? data.workflow.data_action_buttons : [],
      });
      const workflowStages = data.workflow.stages || data.stages || [];
      setStages(workflowStages);

      // Select first stage if none selected
      if (!selectedStageId && workflowStages.length > 0) {
        setSelectedStageId(workflowStages[0].id);
      }
    } catch (err) {
      notify({
        title: "Load failed",
        description: String(err.message || err),
        variant: "error",
      });
      router.push("/admin/workflows");
    } finally {
      setLoading(false);
    }
  }, [workflowId, selectedStageId, router]);

  async function loadDataActions() {
    setDataActionsLoading(true);
    try {
      const res = await fetch("/api/voice/flows?pageSize=100", { cache: "no-store" });
      const data = await res.json();
      if (data.ok) setDataActions((data.items || []).filter(isFormSubmitFlow));
    } catch {
      setDataActions([]);
    } finally {
      setDataActionsLoading(false);
    }
  }

  useEffect(() => {
    if (editingWorkflow && !dataActions.length) loadDataActions().catch(() => {});
  }, [editingWorkflow, dataActions.length]);

  function updateDataActionButton(index, patch) {
    setWorkflowForm((current) => {
      const nextButtons = [...(current.data_action_buttons || [])];
      nextButtons[index] = { ...nextButtons[index], ...patch };
      return { ...current, data_action_buttons: nextButtons };
    });
  }

  function addDataActionButton() {
    setWorkflowForm((current) => ({
      ...current,
      data_action_buttons: [
        ...(current.data_action_buttons || []),
        { id: `data-action-${Date.now()}`, label: "Data action", data_action_flow_id: "", data_action_label: "", variant: "secondary", one_click: false },
      ],
    }));
  }

  function removeDataActionButton(index) {
    setWorkflowForm((current) => ({
      ...current,
      data_action_buttons: (current.data_action_buttons || []).filter((_, idx) => idx !== index),
    }));
  }

  useEffect(() => {
    loadWorkflow();
  }, [loadWorkflow]);

  // Verify the linked assistant without mutating the workflow on a failed read.
  useEffect(() => {
    if (!workflow?.ai_assistant_id) {
      setAssistantExists(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/ai/assistants/${workflow.ai_assistant_id}`, {
          cache: "no-store",
        });
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data.ok) {
          if (res.status === 404) {
            setAssistantExists(false);
            notify({
              title: "AI Assistant Unavailable",
              description: "The linked assistant could not be found with the configured account. The workflow binding has been preserved.",
              variant: "info",
            });
          }
        } else {
          setAssistantExists(true);
        }
      } catch (err) {
        if (!cancelled) setAssistantExists(true);
      }
    })();
    return () => { cancelled = true; };
  }, [workflow?.ai_assistant_id, workflowId]);
  
  // Load available LLM models
  useEffect(() => {
    async function fetchModels() {
      setLoadingModels(true);
      try {
        const res = await fetch("/api/ai/models");
        const data = await res.json();
        if (data.ok && data.models) {
          setLlmModels(data.models);
        }
        // The model used when this workflow has none of its own.
        const inherited = await fetch(`/api/admin/workflows/${workflowId}/model-catalog`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        if (inherited?.inherited?.analysis) setInheritedModel(inherited.inherited.analysis);
      } catch (err) {
        console.error("Failed to load models:", err);
      } finally {
        setLoadingModels(false);
      }
    }
    fetchModels();
  }, [workflowId]);

  // Get selected stage and its items
  const selectedStage = stages.find((s) => s.id === selectedStageId);
  const stageItems = selectedStage?.items || [];
  const selectedItem = stageItems.find((i) => i.id === selectedItemId);

  // Helper to update update step status
  const updateUpdateStep = (stepId, status, error = null) => {
    setUpdateSteps((prev) =>
      prev.map((step) =>
        step.id === stepId ? { ...step, status, error } : step
      )
    );
  };

  // Reset update steps
  const resetUpdateSteps = () => {
    setUpdateSteps([
      { id: "instructions", label: "Update Assistant Instructions", status: "pending" },
      { id: "insights", label: "Sync Insight Templates", status: "pending" },
      { id: "group", label: "Update Insight Group", status: "pending" },
    ]);
    setUpdateComplete(false);
  };

  // Update AI Agent handler with step-by-step progress
  async function handleUpdateAgent() {
    setUpdatingAssistant(true);
    setUpdateComplete(false);
    
    // Reset steps
    setUpdateSteps([
      { id: "instructions", label: "Update Assistant Instructions", status: "pending" },
      { id: "insights", label: "Sync Insight Templates", status: "pending" },
      { id: "group", label: "Update Insight Group", status: "pending" },
    ]);

    try {
      // Step 1: Update Assistant Instructions
      updateUpdateStep("instructions", "running");
      try {
        const res = await fetch(
          `/api/admin/workflows/${workflowId}/update-assistant?step=instructions`,
          { method: "POST" }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to update instructions");
        }
        updateUpdateStep("instructions", "success");
      } catch (err) {
        updateUpdateStep("instructions", "error", err.message);
        setUpdateComplete(true);
        setUpdatingAssistant(false);
        return; // Stop if instructions fail
      }

      // Small delay for visual feedback
      await new Promise(r => setTimeout(r, 300));

      // Step 2: Sync Insight Templates
      updateUpdateStep("insights", "running");
      try {
        const res = await fetch(
          `/api/admin/workflows/${workflowId}/update-assistant?step=insights`,
          { method: "POST" }
        );
        const data = await res.json();
        if (!res.ok && res.status !== 400) {
          throw new Error(data.error || "Failed to sync insights");
        }
        if (data.skipped) {
          updateUpdateStep("insights", "skipped");
        } else {
          updateUpdateStep("insights", "success");
        }
      } catch (err) {
        updateUpdateStep("insights", "error", err.message);
      }

      await new Promise(r => setTimeout(r, 300));

      // Step 3: Update Insight Group assignment
      updateUpdateStep("group", "running");
      try {
        const res = await fetch(
          `/api/admin/workflows/${workflowId}/update-assistant?step=group`,
          { method: "POST" }
        );
        const data = await res.json();
        if (!res.ok && res.status !== 400) {
          throw new Error(data.error || "Failed to update insight group");
        }
        if (data.skipped) {
          updateUpdateStep("group", "skipped");
        } else {
          updateUpdateStep("group", "success");
        }
      } catch (err) {
        updateUpdateStep("group", "error", err.message);
      }
      
      setUpdateComplete(true);
      
    } catch (err) {
      setUpdateSteps((prev) =>
        prev.map((step) =>
          step.status === "running" ? { ...step, status: "error", error: err.message } : step
        )
      );
      setUpdateComplete(true);
    } finally {
      setUpdatingAssistant(false);
    }
  }

  // Helper to update deletion step status
  const updateDeletionStep = (stepId, status, error = null) => {
    setDeletionSteps((prev) =>
      prev.map((step) =>
        step.id === stepId ? { ...step, status, error } : step
      )
    );
  };

  // Reset deletion steps when dialog opens
  const resetDeletionSteps = () => {
    setDeletionSteps([
      { id: "assistant", label: "Delete AI Assistant", status: "pending" },
      { id: "insights", label: "Delete Insight Templates", status: "pending" },
      { id: "group", label: "Delete Insight Group", status: "pending" },
      { id: "cleanup", label: "Clear Workflow References", status: "pending" },
    ]);
    setDeletionComplete(false);
  };

  // Delete AI Agent handler with step-by-step progress
  async function handleDeleteAgent() {
    setDeletingAgent(true);
    setDeletionComplete(false);
    
    // Reset steps
    setDeletionSteps([
      { id: "assistant", label: "Delete AI Assistant", status: "pending" },
      { id: "insights", label: "Delete Insight Templates", status: "pending" },
      { id: "group", label: "Delete Insight Group", status: "pending" },
      { id: "cleanup", label: "Clear Workflow References", status: "pending" },
    ]);

    let hasErrors = false;

    try {
      // Step 1: Delete AI Assistant
      updateDeletionStep("assistant", "running");
      try {
        const res = await fetch(
          `/api/admin/workflows/${workflowId}/delete-assistant?step=assistant`,
          { method: "DELETE" }
        );
        const data = await res.json();
        if (!res.ok && res.status !== 404) {
          throw new Error(data.error || "Failed to delete assistant");
        }
        updateDeletionStep("assistant", "success");
      } catch (err) {
        updateDeletionStep("assistant", "error", err.message);
        hasErrors = true;
      }

      // Small delay for visual feedback
      await new Promise(r => setTimeout(r, 300));

      // Step 2: Delete Insight Templates
      updateDeletionStep("insights", "running");
      try {
        const res = await fetch(
          `/api/admin/workflows/${workflowId}/delete-assistant?step=insights`,
          { method: "DELETE" }
        );
        const data = await res.json();
        if (!res.ok && res.status !== 404) {
          throw new Error(data.error || "Failed to delete insights");
        }
        if (data.skipped) {
          updateDeletionStep("insights", "skipped");
        } else {
          updateDeletionStep("insights", "success");
        }
      } catch (err) {
        updateDeletionStep("insights", "error", err.message);
        hasErrors = true;
      }

      await new Promise(r => setTimeout(r, 300));

      // Step 3: Delete Insight Group
      updateDeletionStep("group", "running");
      try {
        const res = await fetch(
          `/api/admin/workflows/${workflowId}/delete-assistant?step=group`,
          { method: "DELETE" }
        );
        const data = await res.json();
        if (!res.ok && res.status !== 404) {
          throw new Error(data.error || "Failed to delete insight group");
        }
        if (data.skipped) {
          updateDeletionStep("group", "skipped");
        } else {
          updateDeletionStep("group", "success");
        }
      } catch (err) {
        updateDeletionStep("group", "error", err.message);
        hasErrors = true;
      }

      await new Promise(r => setTimeout(r, 300));

      // Step 4: Clear workflow references
      updateDeletionStep("cleanup", "running");
      try {
        const res = await fetch(
          `/api/admin/workflows/${workflowId}/delete-assistant?step=cleanup`,
          { method: "DELETE" }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to clear references");
        }
        updateDeletionStep("cleanup", "success");
      } catch (err) {
        updateDeletionStep("cleanup", "error", err.message);
        hasErrors = true;
      }
      
      // Update local state
      setWorkflow((prev) => prev ? { 
        ...prev, 
        ai_assistant_id: null,
        insight_group_id: null,
        insight_slots_id: null,
        insight_summary_id: null,
        insight_sentiment_id: null,
      } : prev);
      
      setDeletionComplete(true);
      
    } catch (err) {
      // Unexpected error
      setDeletionSteps((prev) =>
        prev.map((step) =>
          step.status === "running" ? { ...step, status: "error", error: err.message } : step
        )
      );
      setDeletionComplete(true);
    } finally {
      setDeletingAgent(false);
    }
  }

  function setEditingWorkflow(open) {
    setWorkflowEditorOpen(open);
    if (!open) setWorkflowForm(f => ({...f, turn_analysis: {...DEFAULT_TURN_ANALYSIS, ...workflow.turn_analysis}}));
  }

  // Save workflow details
  async function saveWorkflow() {
    setSaving(true);
    try {
      if (workflowForm.llm_confidence_threshold === null || workflowForm.llm_confidence_threshold === "") {
        throw new Error("LLM confidence threshold must be a number between 0 and 1.");
      }
      const confidenceThreshold = Number(workflowForm.llm_confidence_threshold);
      if (!Number.isFinite(confidenceThreshold) || confidenceThreshold < 0 || confidenceThreshold > 1) {
        throw new Error("LLM confidence threshold must be a number between 0 and 1.");
      }
      const outputCap = Number(workflowForm.llm_max_output_tokens);
      if (!Number.isInteger(outputCap) || outputCap < 512 || outputCap > 1200) {
        throw new Error("Slot filling output cap must be an integer between 512 and 1200 tokens.");
      }
      const fallbackModel = typeof workflowForm.llm_fallback_model === "string"
        ? workflowForm.llm_fallback_model.trim()
        : "";
      const workflowPayload = {
        ...workflowForm,
        turn_analysis: validateTurnAnalysis(workflowForm.turn_analysis),
        // An empty model is stored as NULL: the workflow inherits AI Copilot.
        llm_model: typeof workflowForm.llm_model === "string" && workflowForm.llm_model.trim() ? workflowForm.llm_model.trim() : null,
        llm_fallback_model: fallbackModel || null,
        llm_confidence_threshold: Math.round(confidenceThreshold * 100) / 100,
        llm_max_output_tokens: outputCap,
      };

      const res = await fetch(`/api/admin/workflows/${workflowId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(workflowPayload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to save workflow");

      setWorkflow(data.workflow);
      setWorkflowForm(f => ({...f, turn_analysis: {...DEFAULT_TURN_ANALYSIS, ...data.workflow.turn_analysis}}));
      setWorkflowEditorOpen(false);
      notify({
        title: "Workflow saved",
        description: "Changes have been saved successfully.",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Save failed",
        description: String(err.message || err),
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  }

  const workflowDetailsDirty = Boolean(
    workflow && (
      workflowForm.name !== (workflow.name || "") ||
      workflowForm.description !== (workflow.description || "") ||
      workflowForm.category !== (workflow.category || "") ||
      workflowForm.is_active !== Boolean(workflow.is_active) ||
      workflowForm.llm_model !== (workflow.llm_model || "") ||
      workflowForm.llm_fallback_model !== (workflow.llm_fallback_model || "") ||
      workflowForm.llm_reasoning_enabled !== Boolean(workflow.llm_reasoning_enabled) ||
      Number(workflowForm.llm_max_output_tokens) !== Number(workflow.llm_max_output_tokens ?? 1200) ||
      Number(workflowForm.llm_confidence_threshold) !== Number(workflow.llm_confidence_threshold ?? 0.95) ||
      JSON.stringify(workflowForm.turn_analysis) !== JSON.stringify({...DEFAULT_TURN_ANALYSIS, ...workflow.turn_analysis}) ||
      JSON.stringify(workflowForm.data_action_buttons || []) !== JSON.stringify(workflow.data_action_buttons || [])
    )
  );
  const editedStage = stages.find((stage) => stage.id === editingStageId);
  const hasUnsavedChanges = Boolean(
    workflowDetailsDirty ||
    itemEditorDirty ||
    (editedStage && editingStageName !== editedStage.name) ||
    (showNewStageDialog && newStageName.trim()) ||
    (showNewItemDialog && Object.values(newItemForm).some((value) => String(value || "").trim()))
  );

  useEffect(() => {
    const beforeUnload = (event) => {
      if (!hasUnsavedChanges || navigationConfirmedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [hasUnsavedChanges]);

  useEffect(() => {
    const handleDocumentNavigation = (event) => {
      if (!hasUnsavedChanges || navigationConfirmedRef.current) return;
      const anchor = event.target?.closest?.("a[href]");
      if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:")) return;
      event.preventDefault();
      setPendingNavigation(href);
      setShowExitDialog(true);
    };
    document.addEventListener("click", handleDocumentNavigation, true);
    return () => document.removeEventListener("click", handleDocumentNavigation, true);
  }, [hasUnsavedChanges]);

  const requestNavigation = useCallback((href) => {
    if (hasUnsavedChanges && !navigationConfirmedRef.current) {
      setPendingNavigation(href);
      setShowExitDialog(true);
      return;
    }
    router.push(href);
  }, [hasUnsavedChanges, router]);

  const confirmExit = useCallback(() => {
    const target = pendingNavigation || "/admin/workflows";
    navigationConfirmedRef.current = true;
    setShowExitDialog(false);
    setPendingNavigation(null);
    if (/^https?:\/\//.test(target)) window.location.href = target;
    else router.push(target);
  }, [pendingNavigation, router]);

  const cancelExit = useCallback(() => {
    setShowExitDialog(false);
    setPendingNavigation(null);
  }, []);

  // Add new stage
  async function addStage() {
    if (!newStageName.trim()) return;

    setSavingStage(true);
    try {
      const res = await fetch(`/api/admin/workflows/${workflowId}/stages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newStageName.trim(),
          sort_order: stages.length,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to create stage");

      // Add new stage to list with empty items array
      const newStage = { ...data.stage, items: [] };
      setStages([...stages, newStage]);
      setSelectedStageId(data.stage.id);
      setNewStageName("");
      setShowNewStageDialog(false);
      notify({
        title: "Stage created",
        description: "New stage has been added.",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Create failed",
        description: String(err.message || err),
        variant: "error",
      });
    } finally {
      setSavingStage(false);
    }
  }

  // Update stage name
  async function updateStageName(stageId, name) {
    if (!name.trim()) return;

    try {
      const res = await fetch(
        `/api/admin/workflows/${workflowId}/stages/${stageId}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: name.trim() }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to update stage");

      setStages(
        stages.map((s) =>
          s.id === stageId ? { ...s, name: name.trim() } : s
        )
      );
      setEditingStageId(null);
    } catch (err) {
      notify({
        title: "Update failed",
        description: String(err.message || err),
        variant: "error",
      });
    }
  }

  // Delete stage
  async function deleteStage(stageId) {
    try {
      const res = await fetch(
        `/api/admin/workflows/${workflowId}/stages/${stageId}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || "Failed to delete stage");
      }

      const newStages = stages.filter((s) => s.id !== stageId);
      setStages(newStages);
      if (selectedStageId === stageId) {
        setSelectedStageId(newStages[0]?.id || null);
        setSelectedItemId(null);
      }
      notify({
        title: "Stage deleted",
        description: "Stage and its items have been deleted.",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Delete failed",
        description: String(err.message || err),
        variant: "error",
      });
    }
  }

  // Add new item
  async function addItem() {
    if (!newItemForm.label.trim() || !selectedStageId) return;

    setSavingItem(true);
    try {
      const res = await fetch(
        `/api/admin/workflows/${workflowId}/stages/${selectedStageId}/items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            label: newItemForm.label.trim(),
            description: newItemForm.description.trim(),
            sort_order: stageItems.length,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to create item");

      // Update stages with new item
      setStages(
        stages.map((s) =>
          s.id === selectedStageId
            ? { ...s, items: [...(s.items || []), data.item] }
            : s
        )
      );
      setSelectedItemId(data.item.id);
      setNewItemForm({ label: "", description: "" });
      setShowNewItemDialog(false);
      notify({
        title: "Item created",
        description: "New item has been added to the stage.",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Create failed",
        description: String(err.message || err),
        variant: "error",
      });
    } finally {
      setSavingItem(false);
    }
  }

  // Update item
  async function updateItem(itemId, updates) {
    try {
      const res = await fetch(
        `/api/admin/workflows/${workflowId}/items/${itemId}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to update item");

      // Update stages with updated item
      setStages(
        stages.map((s) =>
          s.id === selectedStageId
            ? {
                ...s,
                items: s.items.map((i) =>
                  i.id === itemId ? { ...i, ...updates } : i
                ),
              }
            : s
        )
      );
      notify({
        title: "Item updated",
        description: "Changes have been saved.",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Update failed",
        description: String(err.message || err),
        variant: "error",
      });
    }
  }

  // Delete item
  async function deleteItem(itemId) {
    try {
      const res = await fetch(
        `/api/admin/workflows/${workflowId}/items/${itemId}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || "Failed to delete item");
      }

      // Update stages
      setStages(
        stages.map((s) =>
          s.id === selectedStageId
            ? { ...s, items: s.items.filter((i) => i.id !== itemId) }
            : s
        )
      );
      if (selectedItemId === itemId) {
        setSelectedItemId(null);
      }
      notify({
        title: "Item deleted",
        description: "Item has been deleted.",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Delete failed",
        description: String(err.message || err),
        variant: "error",
      });
    }
  }

  // Move stage (reorder)
  async function moveStage(stageId, direction) {
    const currentIndex = stages.findIndex((s) => s.id === stageId);
    if (currentIndex === -1) return;

    const newIndex =
      direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (newIndex < 0 || newIndex >= stages.length) return;

    const newStages = [...stages];
    [newStages[currentIndex], newStages[newIndex]] = [
      newStages[newIndex],
      newStages[currentIndex],
    ];

    // Update sort_order for affected stages
    const updates = newStages.map((s, idx) => ({
      id: s.id,
      sort_order: idx,
    }));

    setStages(newStages);

    // Persist to backend
    try {
      for (const update of updates) {
        await fetch(
          `/api/admin/workflows/${workflowId}/stages/${update.id}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sort_order: update.sort_order }),
          }
        );
      }
    } catch (err) {
      notify({
        title: "Reorder failed",
        description: String(err.message || err),
        variant: "error",
      });
      loadWorkflow(); // Reload to get correct order
    }
  }

  if (loading) {
    return (
      <AdminPageShell>
        <AdminPageHeader title={tUi("Workflow Editor")} badges={<Badge variant="secondary">{tUi("Loading")}</Badge>} />
        <AutomationsSectionPage activeId="workflows">
          <AdminPageContent>
            <div className="space-y-4">
              <Skeleton className="h-8 w-48" />
              <div className="grid grid-cols-3 gap-4">
                <Skeleton className="h-[600px]" />
                <Skeleton className="h-[600px]" />
                <Skeleton className="h-[600px]" />
              </div>
            </div>
          </AdminPageContent>
        </AutomationsSectionPage>
      </AdminPageShell>
    );
  }

  const workflowActions = (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setEditingWorkflow(true)}
      >
        <IconEdit className="size-4 mr-1" />{tUi("Edit Details")}</Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setShowCreateAgentSheet(true)}
        disabled={!!workflow?.ai_assistant_id && assistantExists}
        title={
          workflow?.ai_assistant_id && assistantExists
            ? tUi("AI Agent already created")
            : tUi("Create AI Agent")
        }
      >
        <IconRobot className="size-4 mr-1" />{tUi("Create AI Agent")}</Button>
      {workflow?.ai_assistant_id && assistantExists && (
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowUpdateConfirmDialog(true)}
            disabled={updatingAssistant}
            title={tUi("Sync assistant instructions with current workflow")}
          >
            {updatingAssistant ? (
              <IconLoader2 className="size-4 mr-1 animate-spin" />
            ) : (
              <IconRefresh className="size-4 mr-1" />
            )}{tUi("Update AI Agent")}</Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowDeleteAgentDialog(true)}
            disabled={deletingAgent}
            className="text-red-600 hover:text-red-700 hover:bg-red-50"
            title={tUi("Delete AI Agent and associated insights")}
          >
            {deletingAgent ? (
              <IconLoader2 className="size-4 mr-1 animate-spin" />
            ) : (
              <IconTrash className="size-4 mr-1" />
            )}{tUi("Delete AI Agent")}</Button>
        </>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => requestNavigation(`/admin/workflows/${workflowId}/test`)}
        disabled={!workflow?.ai_assistant_id || !assistantExists}
        title={
          !workflow?.ai_assistant_id || !assistantExists
            ? tUi("Create an AI Agent first")
            : tUi("Test AI Agent")
        }
      >
        <IconTestPipe2 className="size-4 mr-1" />{tUi("Test AI Agent")}</Button>
    </>
  );

  return (
    <AdminPageShell>
      <AdminPageHeader
        title={workflow?.name || tUi("Workflow Editor")}
        badges={<>
          {workflow?.is_active ? (
            <Badge className="border-green-500 text-green-600" variant="outline">{tUi("Active")}</Badge>
          ) : (
            <Badge className="border-gray-400 text-gray-500" variant="outline">{tUi("Inactive")}</Badge>
          )}
          {hasUnsavedChanges ? (
            <Badge variant="outline" className="border-orange-500 text-orange-700 dark:text-orange-300">{tUi("Unsaved")}</Badge>
          ) : null}
        </>}
        actions={workflowActions}
      />
      <AlertDialog open={showExitDialog} onOpenChange={setShowExitDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tUi("Unsaved Changes")}</AlertDialogTitle>
            <AlertDialogDescription>{tUi("You have unsaved changes. Are you sure you want to leave? All unsaved changes will be lost.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={cancelExit}>{tUi("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmExit}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >{tUi("Leave without saving")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AutomationsSectionPage activeId="workflows" onNavigate={requestNavigation}>
        <div className="flex h-full min-h-0 flex-col">

      {/* Main Content - 3 Column Layout (equal widths) */}
      <div className="grid grid-cols-3 gap-4 flex-1 min-h-0">
        {/* Left Panel: Stages */}
        <div className="min-h-0 h-full">
          <Card className="h-full flex flex-col overflow-hidden">
            <CardHeader className="py-3 px-4 border-b flex-shrink-0 h-14">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <IconGitBranch className="size-4" />{tUi("Stages")}</CardTitle>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowNewStageDialog(true)}
                >
                  <IconPlus className="size-4" />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-2 flex-1 overflow-auto">
              {stages.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center text-muted-foreground">
                  <p className="text-sm">{tUi("No stages yet")}</p>
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => setShowNewStageDialog(true)}
                  >{tUi("Add your first stage")}</Button>
                </div>
              ) : (
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={handleStageReorder}
                >
                  <SortableContext
                    items={stages.map((s) => s.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    <div className="space-y-1">
                      {stages.map((stage) => (
                        <SortableStage
                          key={stage.id}
                          stage={stage}
                          isSelected={selectedStageId === stage.id}
                          isEditing={editingStageId === stage.id}
                          editingStageName={editingStageName}
                          setEditingStageName={setEditingStageName}
                          onSelect={() => {
                            setSelectedStageId(stage.id);
                            setSelectedItemId(null);
                          }}
                          onEdit={() => {
                            setEditingStageId(stage.id);
                            setEditingStageName(stage.name);
                          }}
                          onCancelEdit={() => setEditingStageId(null)}
                          onSaveName={() => updateStageName(stage.id, editingStageName)}
                          onDelete={() => deleteStage(stage.id)}
                        />
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Center Panel: Items */}
        <div className="min-h-0 h-full">
          <Card className="h-full flex flex-col overflow-hidden">
            <CardHeader className="py-3 px-4 border-b flex-shrink-0 h-14">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <IconCheck className="size-4" />
                  {selectedStage ? tUi("Items in \"{value0}\"", { value0: selectedStage.name }) : tUi("Items")}
                </CardTitle>
                {selectedStageId && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowNewItemDialog(true)}
                  >
                    <IconPlus className="size-4" />
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="p-2 flex-1 overflow-auto">
              {!selectedStageId ? (
                <div className="flex items-center justify-center h-full text-center text-muted-foreground">
                  <p className="text-sm">{tUi("Select a stage to view items")}</p>
                </div>
              ) : stageItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center text-muted-foreground">
                  <p className="text-sm">{tUi("No items in this stage")}</p>
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => setShowNewItemDialog(true)}
                  >{tUi("Add your first item")}</Button>
                </div>
              ) : (
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={handleItemReorder}
                >
                  <SortableContext
                    items={stageItems.map((i) => i.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    <div className="space-y-1">
                      {stageItems.map((item) => (
                        <SortableItem
                          key={item.id}
                          item={item}
                          isSelected={selectedItemId === item.id}
                          onSelect={() => setSelectedItemId(item.id)}
                          onDelete={() => deleteItem(item.id)}
                        />
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Panel: Item Editor */}
        <div className="min-h-0 h-full">
          <Card className="h-full flex flex-col overflow-hidden">
            <CardHeader className="py-3 px-4 border-b flex-shrink-0 h-14">
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <IconEdit className="size-4" />
                {selectedItem ? tUi("Edit Item") : tUi("Item Details")}
              </CardTitle>
            </CardHeader>
            {!selectedItem ? (
              <CardContent className="flex-1 flex items-center justify-center text-center text-muted-foreground">
                <p className="text-sm">{tUi("Select an item to edit")}</p>
              </CardContent>
            ) : (
              <div className="flex-1 min-h-0 overflow-hidden">
                <ItemEditor
                  item={selectedItem}
                  availableSlotNames={allSlotNames}
                  onSave={(updates) => updateItem(selectedItem.id, updates)}
                  onDirtyChange={setItemEditorDirty}
                />
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* Edit Workflow Sheet */}
      <Sheet open={editingWorkflow} onOpenChange={setEditingWorkflow}>
        <SheetContent
          side="end"
          className="w-full sm:max-w-xl overflow-hidden flex flex-col p-0"
        >
          <SheetHeader className="px-6 py-4 border-b">
            <SheetTitle className="text-xl font-bold text-telnyx-green flex items-center gap-2">
              <IconEdit className="size-5" />{tUi("Edit Workflow")}</SheetTitle>
            <SheetDescription>{tUi("Update the workflow name, description, and settings.")}</SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto">
            <Card className="mx-5 my-4">
              <CardContent className="p-4 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="edit-name">{tUi("Name")}</Label>
              <Input
                id="edit-name"
                value={workflowForm.name}
                onChange={(e) =>
                  setWorkflowForm((f) => ({ ...f, name: e.target.value }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-description">{tUi("Description")}</Label>
              <Textarea
                id="edit-description"
                value={workflowForm.description}
                onChange={(e) =>
                  setWorkflowForm((f) => ({ ...f, description: e.target.value }))
                }
                rows={3}
              />
            </div>
            <div className="flex items-end gap-4">
              <div className="min-w-0 flex-1 space-y-2">
                <Label htmlFor="edit-category">{tUi("Category")}</Label>
                <Select
                  value={workflowForm.category}
                  onValueChange={(category) => setWorkflowForm(f => ({ ...f, category }))}
                >
                  <SelectTrigger id="edit-category" className="w-full min-w-0">
                    <SelectValue placeholder={tUi("Select a category...")} />
                  </SelectTrigger>
                  <SelectContent>
                    {WORKFLOW_CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>{tUi(cat)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex h-9 shrink-0 items-center gap-2">
                <Label htmlFor="edit-active">{tUi("Active")}</Label>
                <Switch
                  id="edit-active"
                  checked={workflowForm.is_active}
                  onCheckedChange={is_active => setWorkflowForm(f => ({ ...f, is_active }))}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-llm-model">{tUi("LLM Model")}</Label>
              <AIModels
                id="edit-llm-model"
                value={workflowForm.llm_model}
                onValueChange={(value) =>
                  setWorkflowForm((f) => ({ ...f, llm_model: value }))
                }
                models={llmModels}
                placeholder={loadingModels
                  ? tUi("Loading models...")
                  : inheritedModel?.model
                    ? tUi("AI Copilot default · {value0}", { value0: inheritedModel.model })
                    : tUi("AI Copilot default")}
                searchable
                disabled={loadingModels}
                triggerClassName="w-full border bg-background"
                contentClassName="w-[450px]"
                emptyMessage={loadingModels ? tUi("Loading models...") : tUi("No Telnyx models found.")}
              />
              <p className="text-xs text-muted-foreground">{tUi("Slot filling, intent and suggestions. Leave empty to use the Admin → AI Copilot default; a model chosen here overrides it for this workflow.")}</p>
              {workflowForm.llm_model && (
                <button
                  type="button"
                  className="text-xs text-primary underline-offset-2 hover:underline"
                  onClick={() => setWorkflowForm((f) => ({ ...f, llm_model: "" }))}
                >
                  {tUi("Use AI Copilot default")}
                </button>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-llm-fallback-model">{tUi("Slot filling fallback model")}</Label>
              <AIModels
                id="edit-llm-fallback-model"
                value={workflowForm.llm_fallback_model}
                onValueChange={(value) =>
                  setWorkflowForm((f) => ({ ...f, llm_fallback_model: value }))
                }
                models={llmModels}
                placeholder={loadingModels ? tUi("Loading models...") : tUi("No fallback model")}
                searchable
                disabled={loadingModels}
                triggerClassName="w-full border bg-background"
                contentClassName="w-[450px]"
                emptyMessage={loadingModels ? tUi("Loading models...") : tUi("No Telnyx models found.")}
              />
              <p className="text-xs text-muted-foreground">{tUi("Optional. Used only if the primary slot-filling request fails or times out. Leave empty for no fallback.")}</p>
              {workflowForm.llm_fallback_model && (
                <button
                  type="button"
                  className="text-xs text-primary underline-offset-2 hover:underline"
                  onClick={() => setWorkflowForm((f) => ({ ...f, llm_fallback_model: "" }))}
                >
                  {tUi("No fallback model")}
                </button>
              )}
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div className="space-y-1">
                <Label htmlFor="edit-llm-reasoning-enabled">{tUi("Reasoning enabled")}</Label>
                <p className="text-xs text-muted-foreground">{tUi("Optional for complex workflows. Disabled by default to keep slot filling fast and predictable.")}</p>
              </div>
              <Switch
                id="edit-llm-reasoning-enabled"
                checked={workflowForm.llm_reasoning_enabled === true}
                onCheckedChange={(checked) =>
                  setWorkflowForm((f) => ({ ...f, llm_reasoning_enabled: checked }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-llm-max-output-tokens">{tUi("Slot filling output cap")}</Label>
              <Input
                id="edit-llm-max-output-tokens"
                type="number"
                min="512"
                max="1200"
                step="100"
                value={workflowForm.llm_max_output_tokens}
                onChange={(e) =>
                  setWorkflowForm((f) => ({ ...f, llm_max_output_tokens: e.target.value }))
                }
                onBlur={() =>
                  setWorkflowForm((f) => {
                    if (f.llm_max_output_tokens === "") return f;
                    const value = Number(f.llm_max_output_tokens);
                    if (!Number.isFinite(value)) return { ...f, llm_max_output_tokens: 1200 };
                    return {
                      ...f,
                      llm_max_output_tokens: Math.min(1200, Math.max(512, Math.round(value))),
                    };
                  })
                }
              />
              <p className="text-xs text-muted-foreground">{tUi("Default: 1,200. Use 800 for simple workflows; keep 1,200 for complex or multi-slot intake. Lower values reduce latency but may truncate unusually large responses.")}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-llm-confidence-threshold">{tUi("LLM Confidence Threshold")}</Label>
              <Input
                id="edit-llm-confidence-threshold"
                type="number"
                min="0"
                max="1"
                step="0.01"
                value={workflowForm.llm_confidence_threshold}
                onChange={(e) =>
                  setWorkflowForm((f) => ({
                    ...f,
                    llm_confidence_threshold: e.target.value,
                  }))
                }
                onBlur={() =>
                  setWorkflowForm((f) => {
                    if (f.llm_confidence_threshold === "") return f;
                    const value = Number(f.llm_confidence_threshold);
                    if (!Number.isFinite(value)) return { ...f, llm_confidence_threshold: 0.95 };
                    return {
                      ...f,
                      llm_confidence_threshold: Math.min(1, Math.max(0, Math.round(value * 100) / 100)),
                    };
                  })
                }
              />
              <p className="text-xs text-muted-foreground">{tUi("Default: 0.95. Auto-filled LLM slots below this threshold stay red until the agent confirms or edits them.")}</p>
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div className="space-y-1">
                <Label htmlFor="adaptive-assist">{tUi("Adaptive slot filling and guidance")}</Label>
                <p className="text-xs text-muted-foreground">{tUi("Follow the active group and recognize direct typed answers locally. Applies to new sessions. Test your workflow before enabling.")}</p>
              </div>
              <Switch id="adaptive-assist" checked={workflowForm.turn_analysis?.adaptive_assist === true}
                onCheckedChange={enabled => setWorkflowForm(f => ({ ...f, turn_analysis: { ...f.turn_analysis, adaptive_assist: enabled } }))} />
            </div>
            <TurnAnalysisSection
              config={workflowForm.turn_analysis}
              stages={stages}
              onChange={config => setWorkflowForm(f => ({...f, turn_analysis: config}))}
            />
            <div className="space-y-3 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <Label>{tUi("Data Action Buttons")}</Label>
                  <p className="text-xs text-muted-foreground">{tUi("Optional Form Submit call flows shown on the agent desktop workflow footer.")}</p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={addDataActionButton}>
                  <IconPlus className="size-4 mr-1" />{tUi("Add Button")}</Button>
              </div>
              {dataActionsLoading ? <p className="text-xs text-muted-foreground">{tUi("Loading Form Submit flows...")}</p> : null}
              {(workflowForm.data_action_buttons || []).map((button, index) => (
                <div key={button.id || index} className="space-y-3 rounded-md border bg-muted/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <Input
                      value={button.label || ""}
                      onChange={(e) => updateDataActionButton(index, { label: e.target.value })}
                      placeholder={tUi("Button label")}
                    />
                    <Button type="button" variant="ghost" size="icon" onClick={() => removeDataActionButton(index)}>
                      <IconTrash className="size-4" />
                    </Button>
                  </div>
                  <Select value={button.data_action_flow_id || "none"} onValueChange={(value) => {
                    if (value === "none") updateDataActionButton(index, { data_action_flow_id: "", data_action_label: "" });
                    else {
                      const action = dataActions.find((item) => String(item.id) === String(value));
                      updateDataActionButton(index, { data_action_flow_id: value, data_action_label: action ? dataActionTitle(action, tUi) : "" });
                    }
                  }}>
                    <SelectTrigger><SelectValue placeholder={tUi("Select Form Submit flow")} /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{tUi("No data action")}</SelectItem>
                      {dataActions.map((action) => <SelectItem key={action.id} value={String(action.id)}>{dataActionTitle(action, tUi)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <div className="flex items-center justify-between">
                    <div>
                      <Label>{tUi("One-click")}</Label>
                      <p className="text-xs text-muted-foreground">{tUi("Disable this button after a successful data action during the same call.")}</p>
                    </div>
                    <Switch checked={button.one_click === true} onCheckedChange={(checked) => updateDataActionButton(index, { one_click: checked })} />
                  </div>
                </div>
              ))}
              {!dataActionsLoading && !(workflowForm.data_action_buttons || []).length ? (
                <p className="text-xs text-muted-foreground">{tUi("No workflow data action buttons configured.")}</p>
              ) : null}
            </div>
            </CardContent>
            </Card>
          </div>
          <SheetFooter className="px-6 py-4 border-t flex flex-row justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => setEditingWorkflow(false)}
              disabled={saving}
            >{tUi("Cancel")}</Button>
            <Button onClick={saveWorkflow} disabled={saving}>
              {saving ? (
                <>
                  <IconLoader2 className="size-4 mr-1 animate-spin" />{tUi("Saving...")}</>
              ) : (
                <>
                  <IconDeviceFloppy className="size-4 mr-1" />{tUi("Save")}</>
              )}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* New Stage Dialog */}
      <Dialog open={showNewStageDialog} onOpenChange={setShowNewStageDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tUi("Add Stage")}</DialogTitle>
            <DialogDescription>{tUi("Create a new stage for this workflow.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label htmlFor="new-stage-name">{tUi("Stage Name")}</Label>
              <Input
                id="new-stage-name"
                value={newStageName}
                onChange={(e) => setNewStageName(e.target.value)}
                placeholder={tUi("e.g., New Leads, In Progress, Completed")}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addStage();
                }}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-4">
            <Button
              variant="outline"
              onClick={() => {
                setShowNewStageDialog(false);
                setNewStageName("");
              }}
              disabled={savingStage}
            >{tUi("Cancel")}</Button>
            <Button onClick={addStage} disabled={savingStage || !newStageName.trim()}>
              {savingStage ? (
                <>
                  <IconLoader2 className="size-4 mr-1 animate-spin" />{tUi("Creating...")}</>
              ) : (
                tUi("Create Stage")
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* New Item Dialog */}
      <Dialog open={showNewItemDialog} onOpenChange={setShowNewItemDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tUi("Add Item")}</DialogTitle>
            <DialogDescription>{tUi("Create a new item in the \"")}{selectedStage?.name}{tUi("\" stage.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label htmlFor="new-item-label">{tUi("Item Label")}</Label>
              <Input
                id="new-item-label"
                value={newItemForm.label}
                onChange={(e) =>
                  setNewItemForm((f) => ({ ...f, label: e.target.value }))
                }
                placeholder={tUi("Enter item label...")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-item-description">{tUi("Description (optional)")}</Label>
              <Textarea
                id="new-item-description"
                value={newItemForm.description}
                onChange={(e) =>
                  setNewItemForm((f) => ({ ...f, description: e.target.value }))
                }
                placeholder={tUi("Enter item description...")}
                rows={3}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-4">
            <Button
              variant="outline"
              onClick={() => {
                setShowNewItemDialog(false);
                setNewItemForm({ label: "", description: "" });
              }}
              disabled={savingItem}
            >{tUi("Cancel")}</Button>
            <Button
              onClick={addItem}
              disabled={savingItem || !newItemForm.label.trim()}
            >
              {savingItem ? (
                <>
                  <IconLoader2 className="size-4 mr-1 animate-spin" />{tUi("Creating...")}</>
              ) : (
                tUi("Create Item")
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      
      {/* Create AI Agent Sheet */}
      <CreateAgentSheet
        open={showCreateAgentSheet}
        onOpenChange={setShowCreateAgentSheet}
        workflow={workflow}
        stages={stages}
        onAgentCreated={(agentId) => {
          // Refresh workflow to get updated ai_assistant_id
          setWorkflow(prev => prev ? { ...prev, ai_assistant_id: agentId } : prev);
          notify({ title: "Success", description: "AI Agent created successfully!", variant: "success" });
        }}
      />

      {/* Update AI Agent Confirmation Dialog */}
      <Dialog 
        open={showUpdateConfirmDialog} 
        onOpenChange={(open) => {
          if (!open && !updatingAssistant) {
            resetUpdateSteps();
          }
          setShowUpdateConfirmDialog(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tUi("Update AI Agent")}</DialogTitle>
            <DialogDescription>
              {updatingAssistant || updateComplete
                ? tUi("Updating AI agent with current workflow configuration...")
                : tUi("This will sync the AI assistant with the current workflow configuration.")}
            </DialogDescription>
          </DialogHeader>
          
          {/* Show progress steps when updating or complete */}
          {(updatingAssistant || updateComplete) ? (
            <div className="py-4 space-y-3">
              {updateSteps.map((step) => (
                <div
                  key={step.id}
                  className="flex items-start gap-3 p-3 rounded-lg border bg-card"
                >
                  {/* Step Icon */}
                  <div className="mt-0.5">
                    {step.status === "pending" && (
                      <IconCircleDashed className="size-5 text-muted-foreground" />
                    )}
                    {step.status === "running" && (
                      <IconLoader2 className="size-5 text-blue-500 animate-spin" />
                    )}
                    {step.status === "success" && (
                      <IconCheck className="size-5 text-green-500" />
                    )}
                    {step.status === "error" && (
                      <IconCircleX className="size-5 text-red-500" />
                    )}
                    {step.status === "skipped" && (
                      <IconCircleDashed className="size-5 text-muted-foreground/50" />
                    )}
                  </div>
                  
                  {/* Step Content */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`text-sm font-medium ${
                        step.status === "skipped" ? "text-muted-foreground" : ""
                      }`}>
                        {step.label}
                      </span>
                      {step.status === "skipped" && (
                        <Badge variant="secondary" className="text-xs">{tUi("Skipped")}</Badge>
                      )}
                    </div>
                    {step.error && (
                      <p className="text-xs text-red-500 mt-1">{step.error}</p>
                    )}
                  </div>
                </div>
              ))}
              
              {/* Completion message */}
              {updateComplete && (
                <div className="pt-2 text-center">
                  {updateSteps.some(s => s.status === "error") ? (
                    <p className="text-sm text-red-600 font-medium">{tUi("Update failed. Please check the errors above.")}</p>
                  ) : (
                    <p className="text-sm text-green-600 font-medium">{tUi("AI Agent updated successfully!")}</p>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Initial confirmation view */
            <div className="py-4 space-y-4">
              {/* Warning about overwriting */}
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                <p className="text-sm text-amber-800 dark:text-amber-200 font-medium">{tUi("⚠️ Warning: Manual changes will be overwritten")}</p>
                <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">{tUi("Any changes made directly to the AI assistant in Telnyx Portal will be replaced with the workflow configuration.")}</p>
              </div>
              
              <div>
                <p className="text-sm text-muted-foreground">{tUi("The following will be updated:")}</p>
                <ul className="mt-2 space-y-1 text-sm list-disc list-inside">
                  <li>{tUi("Assistant instructions (from workflow stages)")}</li>
                  <li>{tUi("Insight templates (slot extraction, summary, sentiment)")}</li>
                  <li>{tUi("Insight group assignment")}</li>
                </ul>
              </div>
            </div>
          )}
          
          <div className="flex justify-end gap-2">
            {updateComplete ? (
              <Button
                onClick={() => {
                  setShowUpdateConfirmDialog(false);
                  resetUpdateSteps();
                }}
              >{tUi("Close")}</Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => setShowUpdateConfirmDialog(false)}
                  disabled={updatingAssistant}
                >{tUi("Cancel")}</Button>
                <Button
                  onClick={handleUpdateAgent}
                  disabled={updatingAssistant}
                >
                  {updatingAssistant ? (
                    <>
                      <IconLoader2 className="size-4 mr-1 animate-spin" />{tUi("Updating...")}</>
                  ) : (
                    <>
                      <IconRefresh className="size-4 mr-1" />{tUi("Update Agent")}</>
                  )}
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete AI Agent Confirmation Dialog */}
      <Dialog 
        open={showDeleteAgentDialog} 
        onOpenChange={(open) => {
          if (!open && !deletingAgent) {
            resetDeletionSteps();
          }
          setShowDeleteAgentDialog(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-red-600">{tUi("Delete AI Agent")}</DialogTitle>
            <DialogDescription>
              {deletingAgent || deletionComplete
                ? tUi("Deleting AI agent and associated resources...")
                : tUi("Are you sure you want to delete this AI agent? This action cannot be undone.")}
            </DialogDescription>
          </DialogHeader>
          
          {/* Show progress steps when deleting or complete */}
          {(deletingAgent || deletionComplete) ? (
            <div className="py-4 space-y-3">
              {deletionSteps.map((step) => (
                <div
                  key={step.id}
                  className="flex items-start gap-3 p-3 rounded-lg border bg-card"
                >
                  {/* Step Icon */}
                  <div className="mt-0.5">
                    {step.status === "pending" && (
                      <IconCircleDashed className="size-5 text-muted-foreground" />
                    )}
                    {step.status === "running" && (
                      <IconLoader2 className="size-5 text-blue-500 animate-spin" />
                    )}
                    {step.status === "success" && (
                      <IconCheck className="size-5 text-green-500" />
                    )}
                    {step.status === "error" && (
                      <IconCircleX className="size-5 text-red-500" />
                    )}
                    {step.status === "skipped" && (
                      <IconCircleDashed className="size-5 text-muted-foreground/50" />
                    )}
                  </div>
                  
                  {/* Step Content */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`text-sm font-medium ${
                        step.status === "skipped" ? "text-muted-foreground" : ""
                      }`}>
                        {step.label}
                      </span>
                      {step.status === "skipped" && (
                        <Badge variant="secondary" className="text-xs">{tUi("Skipped")}</Badge>
                      )}
                    </div>
                    {step.error && (
                      <p className="text-xs text-red-500 mt-1">{step.error}</p>
                    )}
                  </div>
                </div>
              ))}
              
              {/* Completion message */}
              {deletionComplete && (
                <div className="pt-2 text-center">
                  {deletionSteps.every(s => s.status === "success" || s.status === "skipped") ? (
                    <p className="text-sm text-green-600 font-medium">{tUi("All resources deleted successfully!")}</p>
                  ) : deletionSteps.some(s => s.status === "error") ? (
                    <p className="text-sm text-amber-600 font-medium">{tUi("Completed with some errors. Workflow references have been cleared.")}</p>
                  ) : null}
                </div>
              )}
            </div>
          ) : (
            /* Initial confirmation view */
            <div className="py-4 space-y-4">
              {/* Warning box */}
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
                <p className="text-sm text-red-800 dark:text-red-200 font-medium">{tUi("⚠️ Warning: This action cannot be undone")}</p>
                <p className="text-xs text-red-700 dark:text-red-300 mt-1">{tUi("All resources will be permanently deleted from Telnyx. The workflow definition will remain intact.")}</p>
              </div>
              
              {/* Items to be deleted */}
              <div>
                <p className="text-sm text-muted-foreground mb-2">{tUi("The following will be permanently deleted:")}</p>
                <ul className="space-y-1 text-sm list-disc list-inside text-red-600">
                  <li>{tUi("AI Assistant on Telnyx")}</li>
                  <li>{tUi("Insight Templates (slots, summary, sentiment)")}</li>
                  <li>{tUi("Insight Group")}</li>
                </ul>
              </div>
            </div>
          )}
          
          <div className="flex justify-end gap-2">
            {deletionComplete ? (
              <Button
                onClick={() => {
                  setShowDeleteAgentDialog(false);
                  resetDeletionSteps();
                }}
              >{tUi("Close")}</Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => setShowDeleteAgentDialog(false)}
                  disabled={deletingAgent}
                >{tUi("Cancel")}</Button>
                <Button
                  variant="destructive"
                  onClick={handleDeleteAgent}
                  disabled={deletingAgent}
                >
                  {deletingAgent ? (
                    <>
                      <IconLoader2 className="size-4 mr-1 animate-spin" />{tUi("Deleting...")}</>
                  ) : (
                    <>
                      <IconTrash className="size-4 mr-1" />{tUi("Delete Agent")}</>
                  )}
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
        </div>
      </AutomationsSectionPage>
    </AdminPageShell>
  );
}

const SLOT_TYPES = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "select", label: "Select (options)" },
  { value: "boolean", label: "Yes/No" },
];

const ITEM_TYPES = [
  { value: "action", label: "Action", description: "Agent must perform this action" },
  { value: "question", label: "Question", description: "Agent must ask this question" },
  { value: "topic", label: "Topic", description: "Topic to cover in conversation" },
  { value: "slot", label: "Data Slot", description: "Data to collect from customer" },
];

const COMPLETION_TRIGGERS = [
  { value: "agent", label: "Agent", description: "Completed when agent addresses it" },
  { value: "customer", label: "Customer", description: "Completed when customer responds" },
  { value: "either", label: "Either", description: "Completed when either party addresses it" },
];

// Predefined hint colors for variety (border + text only, no background)
const HINT_COLORS = [
  { border: "border-blue-500", text: "text-blue-500" },
  { border: "border-green-500", text: "text-green-500" },
  { border: "border-purple-500", text: "text-purple-500" },
  { border: "border-orange-500", text: "text-orange-500" },
  { border: "border-pink-500", text: "text-pink-500" },
  { border: "border-cyan-500", text: "text-cyan-500" },
  { border: "border-amber-500", text: "text-amber-500" },
  { border: "border-indigo-500", text: "text-indigo-500" },
];

function getHintColor(index) {
  return HINT_COLORS[index % HINT_COLORS.length];
}

function OptionBadges({options, onChange, validate}) {
  const tUi = useUiText();
  const [draft, setDraft] = useState("");
  function add() {
    const value = draft.trim();
    if (!value) return;
    if (options.includes(value)) {
      notify({title: "Duplicate option", description: "This option already exists", variant: "error"});
      return;
    }
    const next = [...options, value];
    try {
      validate?.(next);
      onChange(next);
      setDraft("");
    } catch (error) {
      notify({title: "Invalid option", description: error.message, variant: "error"});
    }
  }
  return <>
    {options.length > 0 && <div className="flex flex-wrap gap-2">
      {options.map((option, index) => {
        const color = getHintColor(index);
        return <Badge key={option} variant="outline" className={cn("flex max-w-full items-center gap-1 pr-1 border-2", color.border, color.text)}>
          <span className="whitespace-normal break-words min-w-0">{option}</span>
          {onChange && <button type="button" aria-label={tUi("Remove {value0}", {value0: option})}
            className={cn("ml-1 rounded-full p-0.5 transition-colors hover:bg-destructive hover:text-destructive-foreground", color.text)}
            onClick={() => onChange(options.filter(v => v !== option))}><IconX className="size-3" /></button>}
        </Badge>;
      })}
    </div>}
    {onChange && <div className="flex items-center gap-2">
      <Input aria-label={tUi("Add an option...")} placeholder={tUi("Add an option...")} value={draft}
        onChange={e => setDraft(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); }
        }} />
      <Button type="button" aria-label={tUi("Add option")} variant="outline" size="sm"
        onClick={add} disabled={!draft.trim()}><IconPlus className="size-4" /></Button>
    </div>}
  </>;
}

function TurnAnalysisSection({config, stages, onChange}) {
  const tUi = useUiText();
  const slots = stages.flatMap(stage => (stage.items || [])
    .filter(item => item.type === "slot" && item.slot_type === "select")
    .map(item => ({...item, stageName: stage.name})));
  const linked = slots.find(item => item.id === config.slot_item_id);
  const closed = config.intent_source !== "open";
  const sourceLabels = config.intent_source === "slot" ? linked?.slot_options : config.intents;
  const editableLabels = Array.isArray(sourceLabels) ? sourceLabels.filter(label => !isChitChat(label)) : [];
  const patch = values => onChange({...config, ...values});
  let error;
  if (closed) {
    try {
      dictionaryLabels(config.intent_source === "manual" ? config.intents : linked?.slot_options, config.use_decision_model);
    } catch (e) { error = e.message; }
  }
  return <section aria-labelledby="turn-analysis-heading" className="space-y-4 rounded-lg border p-3">
    <div>
      <h3 id="turn-analysis-heading" className="text-sm font-semibold">{tUi("Turn analysis")}</h3>
      <p className="text-xs text-muted-foreground">{tUi("Applies to message bubbles when intent recognition or sentiment analysis is enabled in the Agent Assist node.")}</p>
    </div>
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-1">
        <Label htmlFor="turn-decision">{tUi("Use Decision Flash")}</Label>
        <p className="text-xs text-muted-foreground">{tUi("Use Decision Flash for sentiment, its 0–100 polarity score and dictionary intents. Free-form intents use the workflow LLM.")}</p>
      </div>
      <Switch id="turn-decision" checked={config.use_decision_model} onCheckedChange={value => patch({use_decision_model:value})} />
    </div>
    <div className="flex items-center justify-between gap-4">
      <Label htmlFor="turn-dictionary">{tUi("Use an intent dictionary")}</Label>
      <Switch id="turn-dictionary" checked={closed} onCheckedChange={enabled => {
        if (enabled) patch({intent_source: config.slot_item_id ? "slot" : "manual"});
        else patch({intent_source: "open", ...(config.intent_source === "manual" ? {slot_item_id: null} : {intents: []})});
      }} />
    </div>
    {closed && <>
      <div className="space-y-2">
        <Label htmlFor="turn-source">{tUi("Dictionary source")}</Label>
        <Select value={config.intent_source} onValueChange={intent_source => patch({intent_source})}>
          <SelectTrigger id="turn-source" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">{tUi("Manual list")}</SelectItem>
            <SelectItem value="slot">{tUi("Select slot options")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {config.intent_source === "slot" ? <div className="space-y-2">
        <Label htmlFor="turn-slot">{tUi("Source slot")}</Label>
        <Select value={linked?.id || ""} onValueChange={slot_item_id => patch({slot_item_id})} disabled={!slots.length}>
          <SelectTrigger id="turn-slot" className="w-full min-w-0"><SelectValue placeholder={tUi("Choose a select slot")} /></SelectTrigger>
          <SelectContent>
            {slots.map(item => <SelectItem key={item.id} value={item.id}>{item.stageName} · {item.label} ({item.slot_name})</SelectItem>)}
          </SelectContent>
        </Select>
        <OptionBadges options={editableLabels} />
      </div> : <OptionBadges options={editableLabels} onChange={intents => patch({intents})}
        validate={values => {
          if (values.some(isChitChat)) throw new Error(tUi("Chit-chat is already included."));
          dictionaryLabels(values, config.use_decision_model);
        }} />}
      {error && <p role="status" className="text-xs text-muted-foreground">
        {config.intent_source === "slot" && !linked ? tUi("Choose a select slot from this workflow.") : tUi(error)}
      </p>}
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary"><IconLock aria-hidden="true" className="size-3" />{CHIT_CHAT_INTENT}</Badge>
        <span className="text-xs text-muted-foreground">{tUi("Built-in intent for greetings and small talk.")}</span>
      </div>
      <p className="text-xs text-muted-foreground">{tUi("Unmatched turns display “Unrecognized”.")}</p>
    </>}
  </section>;
}

// Item Editor Component with all slot fields
function ItemEditor({ item, onSave, onDirtyChange, availableSlotNames = [] }) {
  const tUi = useUiText();
  // Determine default completion_trigger based on type
  const getDefaultCompletionTrigger = (itemType) => {
    if (itemType === "slot") return "customer";
    return "agent";
  };

  const [form, setForm] = useState({
    label: item.label || "",
    description: item.description || "",
    type: item.type || "action",
    is_required: item.is_required !== false,
    slot_name: item.slot_name || "",
    slot_type: item.slot_type || "text",
    slot_options: item.slot_options || [],
    slot_validation: item.slot_validation || "",
    hints: item.hints || [],
    completion_trigger: item.completion_trigger || getDefaultCompletionTrigger(item.type || "action"),
    mcp_binding: item.mcp_binding || null,
  });
  const [saving, setSaving] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);
  const [newHint, setNewHint] = useState("");

  // Reset form when item changes
  useEffect(() => {
    const defaultTrigger = getDefaultCompletionTrigger(item.type || "action");
    setForm({
      label: item.label || "",
      description: item.description || "",
      type: item.type || "action",
      is_required: item.is_required !== false,
      slot_name: item.slot_name || "",
      slot_type: item.slot_type || "text",
      slot_options: Array.isArray(item.slot_options) ? item.slot_options : [],
      slot_validation: item.slot_validation || "",
      hints: Array.isArray(item.hints) ? item.hints : [],
      completion_trigger: item.completion_trigger || defaultTrigger,
      mcp_binding: item.mcp_binding || null,
    });
    setHasChanges(false);
    setNewHint("");
  }, [item.id]);

  // Check for changes
  useEffect(() => {
    const originalOptions = Array.isArray(item.slot_options) ? item.slot_options : [];
    const originalHints = Array.isArray(item.hints) ? item.hints : [];
    const defaultTrigger = getDefaultCompletionTrigger(item.type || "action");
    const changed =
      form.label !== (item.label || "") ||
      form.description !== (item.description || "") ||
      form.type !== (item.type || "action") ||
      form.is_required !== (item.is_required !== false) ||
      form.slot_name !== (item.slot_name || "") ||
      form.slot_type !== (item.slot_type || "text") ||
      JSON.stringify(form.slot_options) !== JSON.stringify(originalOptions) ||
      form.slot_validation !== (item.slot_validation || "") ||
      JSON.stringify(form.hints) !== JSON.stringify(originalHints) ||
      form.completion_trigger !== (item.completion_trigger || defaultTrigger) ||
      // Without this, editing only the binding leaves Save disabled.
      JSON.stringify(form.mcp_binding ?? null) !== JSON.stringify(item.mcp_binding ?? null);
    setHasChanges(changed);
  }, [form, item]);

  useEffect(() => {
    onDirtyChange?.(hasChanges);
    return () => onDirtyChange?.(false);
  }, [hasChanges, onDirtyChange]);

  function addHint() {
    if (!newHint.trim()) return;
    if (form.hints.includes(newHint.trim())) {
      notify({
        title: "Duplicate hint",
        description: "This hint already exists",
        variant: "error",
      });
      return;
    }
    setForm((f) => ({
      ...f,
      hints: [...f.hints, newHint.trim()],
    }));
    setNewHint("");
  }

  function removeHint(hintToRemove) {
    setForm((f) => ({
      ...f,
      hints: f.hints.filter((h) => h !== hintToRemove),
    }));
  }

  async function handleSave() {
    if (!form.label.trim()) {
      notify({
        title: "Validation Error",
        description: "Item label is required",
        variant: "error",
      });
      return;
    }

    // Validate slot fields for slot type
    const { mask, instructions } = identifierRules(form.slot_validation);
    if (form.type === "slot" && form.slot_type === "text" && mask && !validMask(mask)) {
      notify({ title: "Validation Error", description: "Check the identifier format.", variant: "error" });
      return;
    }
    if (form.type === "slot" && !form.slot_name.trim()) {
      notify({
        title: "Validation Error",
        description: "Slot name is required for data slot items",
        variant: "error",
      });
      return;
    }

    setSaving(true);
    try {
      await onSave({
        label: form.label.trim(),
        description: form.description.trim(),
        type: form.type,
        is_required: form.is_required,
        completion_trigger: form.completion_trigger,
        // null clears the binding; the shape is validated at run time by
        // lib/agent-assist/slot-mcp-runner.mjs.
        mcp_binding: form.type === "slot" ? form.mcp_binding : null,
        slot_name: form.type === "slot" ? form.slot_name.trim() : null,
        slot_type: form.type === "slot" ? form.slot_type : null,
        slot_options: form.type === "slot" && form.slot_type === "select" ? form.slot_options : null,
        slot_validation: form.type === "slot" ? (form.slot_type === "text" ? form.slot_validation : instructions).trim() : null,
        hints: form.hints.length > 0 ? form.hints : null,
      });
      setHasChanges(false);
    } finally {
      setSaving(false);
    }
  }

  const isSlotType = form.type === "slot";
  const showOptions = isSlotType && form.slot_type === "select";

  return (
    <div className="flex flex-col h-full">
      {/* Scrollable form content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-6">
      {/* Basic Info Section */}
      <div className="space-y-4">
        <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{tUi("Basic Info")}</h4>
        
        <div className="space-y-2">
          <Label htmlFor="item-type">{tUi("Type")}</Label>
          <Select
            value={form.type}
            onValueChange={(value) => setForm((f) => ({ ...f, type: value }))}
          >
            <SelectTrigger id="item-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ITEM_TYPES.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  <div className="flex flex-col">
                    <span>{tUi(t.label)}</span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {tUi(ITEM_TYPES.find((t) => t.value === form.type)?.description)}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="item-label">{tUi("Label")}</Label>
          <Input
            id="item-label"
            value={form.label}
            onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
            placeholder={tUi("e.g., Verify customer identity")}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="item-description">{tUi("Description")}</Label>
          <Textarea
            id="item-description"
            value={form.description}
            onChange={(e) =>
              setForm((f) => ({ ...f, description: e.target.value }))
            }
            placeholder={tUi("Additional context for the agent...")}
            rows={2}
          />
        </div>

        <div className="flex items-center justify-between py-2">
          <div className="space-y-0.5">
            <Label htmlFor="item-required">{tUi("Required")}</Label>
            <p className="text-xs text-muted-foreground">{tUi("Agent must complete this item")}</p>
          </div>
          <Switch
            id="item-required"
            checked={form.is_required}
            onCheckedChange={(checked) =>
              setForm((f) => ({ ...f, is_required: checked }))
            }
          />
        </div>
        
        <div className="space-y-2">
          <Label htmlFor="completion-trigger">{tUi("Completion Trigger")}</Label>
          <Select
            value={form.completion_trigger}
            onValueChange={(value) =>
              setForm((f) => ({ ...f, completion_trigger: value }))
            }
          >
            <SelectTrigger id="completion-trigger">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COMPLETION_TRIGGERS.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  <div className="flex flex-col">
                    <span>{tUi(t.label)}</span>
                    <span className="text-xs text-muted-foreground">
                      {tUi(t.description)}
                    </span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{tUi("Who needs to speak for this item to be marked complete")}</p>
        </div>
      </div>

      {/* Prompt Hints Section */}
      <div className="space-y-4 border-t pt-4">
        <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{tUi("Prompt Hints")}</h4>
        <p className="text-xs text-muted-foreground -mt-2">{tUi("Keywords or phrases to help AI detect when this item is completed")}</p>

        {/* Current hints as colored badges */}
        {form.hints.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {form.hints.map((hint, index) => {
              const color = getHintColor(index);
              return (
                <Badge
                  key={hint}
                  variant="outline"
                  className={cn(
                    "flex max-w-full items-start gap-1 whitespace-normal break-words pr-1 text-left leading-relaxed border-2",
                    color.border,
                    color.text
                  )}
                >
                  <span className="min-w-0 flex-1 break-words">{hint}</span>
                  <button
                    type="button"
                    onClick={() => removeHint(hint)}
                    className={cn(
                      "ml-1 shrink-0 rounded-full p-0.5 transition-colors hover:bg-destructive hover:text-destructive-foreground",
                      color.text
                    )}
                  >
                    <IconX className="size-3" />
                  </button>
                </Badge>
              );
            })}
          </div>
        )}

        {/* Add new hint */}
        <div className="flex items-center gap-2">
          <Input
            value={newHint}
            onChange={(e) => setNewHint(e.target.value)}
            placeholder={tUi("Add a hint...")}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addHint();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addHint}
            disabled={!newHint.trim()}
          >
            <IconPlus className="size-4" />
          </Button>
        </div>
      </div>

      {/* Slot Configuration Section - Only visible when type is "slot" */}
      {isSlotType && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{tUi("Slot Configuration")}</h4>

          <div className="space-y-2">
            <Label htmlFor="slot-name">{tUi("Slot Name")}</Label>
            <Input
              id="slot-name"
              value={form.slot_name}
              onChange={(e) =>
                setForm((f) => ({ ...f, slot_name: e.target.value }))
              }
              placeholder={tUi("e.g., customer_name, account_number")}
            />
            <p className="text-xs text-muted-foreground">{tUi("Identifier used to store the collected value (use snake_case)")}</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="slot-type">{tUi("Data Type")}</Label>
            <Select
              value={form.slot_type}
              onValueChange={(value) =>
                setForm((f) => ({ ...f, slot_type: value }))
              }
            >
              <SelectTrigger id="slot-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SLOT_TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {tUi(t.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* Options Section - Only visible when slot_type is "select" */}
      {showOptions && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{tUi("Options")}</h4>
          <p className="text-xs text-muted-foreground -mt-2">{tUi("Customer must choose one of these options")}</p>

          <OptionBadges key={item.id} options={form.slot_options} onChange={slot_options => setForm(f => ({...f, slot_options}))} />
        </div>
      )}

      {/* Validation Section - Only visible when type is "slot" */}
      {isSlotType && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{tUi("Validation Instructions")}</h4>

          <div className="space-y-2">
            {form.slot_type === "text" && (
              <>
                <Label htmlFor="identifier-mask">{tUi("Identifier format (optional)")}</Label>
                <Input id="identifier-mask" placeholder="AA-####" maxLength={512}
                  value={identifierRules(form.slot_validation).mask}
                  onChange={(e) => setForm((f) => ({ ...f, slot_validation: withIdentifierMask(e.target.value, identifierRules(f.slot_validation).instructions) }))} />
                <p className="text-xs text-muted-foreground">{tUi("Adaptive workflows can accept exact identifiers. Use A for uppercase, a for lowercase, # for a digit and X for a letter or digit. Separate formats with |. Additional validation instructions require review.")}</p>
              </>
            )}
            <Textarea
              id="slot-validation"
              value={identifierRules(form.slot_validation).instructions}
              onChange={(e) => setForm((f) => ({ ...f, slot_validation: withIdentifierMask(identifierRules(f.slot_validation).mask, e.target.value) }))}
              placeholder={tUi("Instructions for the AI on how to validate/format this data.\n\nExamples:\n- Format as MM/DD/YYYY\n- Must be a valid US phone number (+1...)\n- Accept full name with at least first and last name")}
              rows={4}
            />
            <p className="text-xs text-muted-foreground">{tUi("LLM instructions for validating and formatting the captured value")}</p>
          </div>

          <SlotMcpBindingEditor
            value={form.mcp_binding}
            slotName={form.slot_name}
            itemId={item.id}
            availableSlots={availableSlotNames}
            onChange={(next) => setForm((f) => ({ ...f, mcp_binding: next }))}
          />
        </div>
      )}

      </div>

      {/* Save Button - Fixed at bottom */}
      <div className="flex-shrink-0 p-4 border-t bg-background">
        <Button onClick={handleSave} disabled={saving || !hasChanges} className="w-full">
          {saving ? (
            <>
              <IconLoader2 className="size-4 mr-2 animate-spin" />{tUi("Saving...")}</>
          ) : (
            <>
              <IconDeviceFloppy className="size-4 mr-2" />{tUi("Save Changes")}</>
          )}
        </Button>
      </div>
    </div>
  );
}

// Sortable Stage Component
function SortableStage({
  stage,
  isSelected,
  isEditing,
  editingStageName,
  setEditingStageName,
  onSelect,
  onEdit,
  onCancelEdit,
  onSaveName,
  onDelete,
}) {
  const tUi = useUiText();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: stage.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group flex items-center gap-2 p-2 rounded-md cursor-pointer transition-colors",
        isSelected
          ? "bg-telnyx-green/10 border border-telnyx-green"
          : "hover:bg-muted",
        isDragging && "shadow-lg"
      )}
      onClick={onSelect}
    >
      <div
        {...attributes}
        {...listeners}
        className="cursor-grab active:cursor-grabbing touch-none"
        onClick={(e) => e.stopPropagation()}
      >
        <IconGripVertical className="size-4 text-muted-foreground flex-shrink-0" />
      </div>

      {isEditing ? (
        <div className="flex-1 flex items-center gap-1">
          <Input
            value={editingStageName}
            onChange={(e) => setEditingStageName(e.target.value)}
            className="h-7 text-sm"
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSaveName();
              else if (e.key === "Escape") onCancelEdit();
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0"
            onClick={(e) => {
              e.stopPropagation();
              onSaveName();
            }}
          >
            <IconCheck className="size-3" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0"
            onClick={(e) => {
              e.stopPropagation();
              onCancelEdit();
            }}
          >
            <IconX className="size-3" />
          </Button>
        </div>
      ) : (
        <>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium truncate">{stage.name}</div>
            <div className="text-xs text-muted-foreground">
              {stage.items?.length || 0}{tUi(" items")}</div>
          </div>
          <div className="hidden group-hover:flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0"
              onClick={(e) => {
                e.stopPropagation();
                onEdit();
              }}
            >
              <IconEdit className="size-3" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 text-red-500"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
            >
              <IconTrash className="size-3" />
            </Button>
          </div>
          <IconChevronRight
            className={cn(
              "size-4 flex-shrink-0 transition-colors",
              isSelected ? "text-telnyx-green" : "text-muted-foreground"
            )}
          />
        </>
      )}
    </div>
  );
}

// Sortable Item Component
function SortableItem({ item, isSelected, onSelect, onDelete }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group flex items-center gap-2 p-2 rounded-md cursor-pointer transition-colors",
        isSelected
          ? "bg-telnyx-green/10 border border-telnyx-green"
          : "hover:bg-muted",
        isDragging && "shadow-lg"
      )}
      onClick={onSelect}
    >
      <div
        {...attributes}
        {...listeners}
        className="cursor-grab active:cursor-grabbing touch-none"
        onClick={(e) => e.stopPropagation()}
      >
        <IconGripVertical className="size-4 text-muted-foreground flex-shrink-0" />
      </div>

      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium truncate">{item.label}</div>
        {item.description && (
          <div className="text-xs text-muted-foreground truncate">
            {item.description}
          </div>
        )}
      </div>
      <div className="hidden group-hover:flex items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0 text-red-500"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <IconTrash className="size-3" />
        </Button>
      </div>
      <IconChevronRight
        className={cn(
          "size-4 flex-shrink-0 transition-colors",
          isSelected ? "text-telnyx-green" : "text-muted-foreground"
        )}
      />
    </div>
  );
}
