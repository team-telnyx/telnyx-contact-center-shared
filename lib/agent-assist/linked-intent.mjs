import { isBusinessIntent } from "./turn-analysis-config.mjs";
import { collectMcpProducedSlots } from "./slot-mcp-runner.mjs";

export function linkedIntentId(config) {
  return config?.adaptive_assist === true &&
    config.intent_source === "slot" &&
    typeof config.slot_item_id === "string" &&
    config.slot_item_id
    ? config.slot_item_id
    : null;
}

// Never infer consent from an explicit refusal, even when the classifier
// returns the exact label. A trailing contrast ("X, not Y") may still name X.
export function declinesGoal(text) {
  return /(?:\b(?:do not|don['’]t|never|not interested|no longer|rather not|would not|wouldn['’]t|what if|if i|maybe|might|perhaps)\b|(?:^|[.!?]\s*)\s*(?:actually[, ]+)?(?:please\s+)?(?:not|no)\s|(?:^|\s)nie (?:chcę|proszę|zmieniaj|potrzebuję)(?:\s|[,.!?]|$))/iu.test(
    text,
  );
}

// Context alone (including a comparison with a former service) is not a change.
export function signalsGoalChange(text) {
  return (
    /(?:^|[.!?]\s*)\s*(?:actually|instead|on second thought|i (?:changed my mind|(?:now |only |just )?(?:want|need|would like) to)|please (?:change|switch)|jednak|zmieniam zdanie|zamiast|właściwie)\b|\binstead[.!]?$/iu.test(
      text,
    ) && !declinesGoal(text)
  );
}

// A classifier may tag a bare reference or an ordinary field correction
// as a business request. Never let such a tag create an unrelated review.
export function eligibleIntentProposal(text, value) {
  if (typeof text !== "string" || typeof value !== "string" || !value.trim()) return false;
  if (text.trim().replace(/[.!]$/u, "").toLowerCase() === value.toLowerCase()) return true;
  if (declinesGoal(text) || /(?:\b(?:wrong|incorrect|sorry)\b|^no\b)/iu.test(text)) return false;
  return (text.match(/\p{L}+/gu)?.length ?? 0) >= 3 && !/^(?:my|the|our)\s+.+?\s+is\s+/iu.test(text);
}

export function intentSignal(session, turn, transcriptions) {
  if (
    !session?.adaptive_assist ||
    !session.intent_item_id ||
    !turn?.id ||
    !turn.isFinal ||
    turn.speechFinal === false ||
    turn.historyHydrated ||
    turn.supersededInterim ||
    !["customer", "inbound"].includes(turn.track) ||
    !isBusinessIntent(turn.intent) ||
    !eligibleIntentProposal(turn.transcript, turn.intent) ||
    turn.intentSourceText !== turn.transcript ||
    transcriptions.findLast((t) => !t.historyHydrated && ["customer", "inbound"].includes(t.track))?.id !== turn.id
  )
    return null;
  return {
    transcriptionId: turn.id,
    transcript: turn.transcript,
    speaker: turn.track,
    intentOnly: true,
    intentItemId: session.intent_item_id,
    intent: turn.intent,
  };
}

// Auxiliary classification arrives independently of the main analyzer. This
// path only proposes a dictionary value. It cannot fill slots or invoke tools.
export async function suggestLinkedIntent(client, session, config, signal, threshold) {
  const id = linkedIntentId(config);
  if (
    !session.adaptive_assist ||
    !id ||
    id !== signal.intentItemId ||
    !signal.transcriptionId ||
    !["inbound", "customer"].includes(signal.speaker) ||
    !isBusinessIntent(signal.intent) ||
    !eligibleIntentProposal(signal.transcript, signal.intent) ||
    signal.transcript.length > 4000
  )
    return [];
  const { rows } = await client.query(
    "SELECT i.id,i.slot_name,i.slot_options,i.slot_type,i.type,i.mcp_binding,i.completion_trigger FROM aa_workflow_items i JOIN aa_workflow_stages s ON s.id=i.stage_id WHERE s.workflow_id=$1",
    [session.workflow_id],
  );
  const field = rows.find((i) => i.id === id);
  if (
    !field?.slot_name ||
    field.type !== "slot" ||
    field.slot_type !== "select" ||
    field.mcp_binding ||
    !["customer", "either"].includes(field.completion_trigger) ||
    !Array.isArray(field.slot_options) ||
    !field.slot_options.includes(signal.intent) ||
    collectMcpProducedSlots(rows.map((i) => ({ slot_name: i.slot_name, binding: i.mcp_binding }))).has(
      field.slot_name,
    )
  )
    return [];
  const prior = session.slots_filled?.[field.slot_name];
  const correction = prior != null && prior !== "";
  if (prior === signal.intent || (correction && !signalsGoalChange(signal.transcript))) return [];
  const confidence = threshold / 2;
  const { rowCount } = await client.query(
    "UPDATE aa_workflow_item_status SET status='suggested',is_correction=$1,completed_at=NULL,completed_by='ai',extracted_value=$2,confidence_score=$3,source_transcript=$4,alternatives=NULL,updated_at=clock_timestamp() WHERE session_id=$5 AND item_id=$6 AND status=$7 AND is_manual_edit IS NOT TRUE AND ($1=false OR extracted_value=$8) AND EXISTS (SELECT 1 FROM aa_workflow_sessions WHERE id=$5 AND status='in_progress')",
    [
      correction,
      signal.intent,
      confidence,
      signal.transcript,
      session.id,
      id,
      correction ? "completed" : "pending",
      prior ?? null,
    ],
  );
  return rowCount
    ? [
        {
          item_id: id,
          status: "suggested",
          is_correction: correction,
          confidence,
          confidence_threshold: threshold,
          low_confidence: true,
          source_text: signal.transcript,
          extracted_value: signal.intent,
          completed_by: "ai",
        },
      ]
    : [];
}
