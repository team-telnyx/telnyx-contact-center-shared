import { loadTurnAnalysisSettings } from "./agent-assist/turn-analysis-settings.mjs";
import { DECISION_MODEL } from "./ai/decision-routing.mjs";
import { getPostgresPool } from "./postgres.mjs";
import { updateTranslationLanguages } from "./acd/translation-languages.mjs";
import { concreteLanguage, recipientVoiceOptions } from "./agent-assist/translation-languages.mjs";
import { broadcastToKey } from "./sse.js";
import { agentAssistRuntimePayload, translationLogger, workflowLogger } from "./agent-assist/logging.mjs";
import { persistAgentAssistTranscriptions } from "./agent-assist/transcription-persistence.mjs";
import { participantTranscriptTrack } from "./agent-assist/transcription-speaker.mjs";
import {
  getTranscriptionLiveKey,
  getTranscriptionMessageKey,
  isUtteranceFinal,
  normalizeTranscriptionLeg,
  normalizeTranscriptForDedup,
} from "./agent-assist/transcription-turns.mjs";
import {
  findInteractionViewByCallControlId,
  findInteractionViewByCallSessionId,
  findInteractionViewByReference,
} from "./acd/work-item-repository.mjs";

const globalAny = globalThis;
if (!globalAny.__agentAssistRecentTranscriptionCache) {
  globalAny.__agentAssistRecentTranscriptionCache = new Map();
}
if (!globalAny.__agentAssistActiveTranscriptionSegments) {
  globalAny.__agentAssistActiveTranscriptionSegments = new Map();
}

const recentTranscriptionCache = globalAny.__agentAssistRecentTranscriptionCache;
const activeTranscriptionSegments = globalAny.__agentAssistActiveTranscriptionSegments;
const TRANSCRIPTION_DEDUPE_WINDOW_MS = 5000;
const pendingTranslationTurns = new Map();
const pendingTranslationExpiry = new Map();
export function clearPendingTranslations(interactionId) {
  pendingTranslationTurns.delete(interactionId);
  clearTimeout(pendingTranslationExpiry.get(interactionId));
  pendingTranslationExpiry.delete(interactionId);
}

function expirePendingTranslations(interactionId) {
  clearTimeout(pendingTranslationExpiry.get(interactionId));
  const timer = setTimeout(() => clearPendingTranslations(interactionId), 120_000);
  timer.unref?.();
  pendingTranslationExpiry.set(interactionId, timer);
}

function compactTranscriptText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function interactionHasEnded(interaction) {
  return Boolean(interaction?.terminal_at) || ["completed", "abandoned", "ended"].includes(interaction?.state);
}

function joinTranscriptSegments(...parts) {
  return compactTranscriptText(parts.filter(Boolean).join(" "));
}

function mergeTranscriptSegment(existing, incoming) {
  const current = compactTranscriptText(existing);
  const next = compactTranscriptText(incoming);
  if (!current) return next;
  if (!next) return current;
  if (next.startsWith(current) || current.includes(next)) return next.length > current.length ? next : current;
  if (current.endsWith(next)) return current;
  return joinTranscriptSegments(current, next);
}

async function withCoreView(loader, value) {
  const pool = getPostgresPool();
  if (!pool) return null;
  return loader(pool, value);
}

async function findInteractionByCallControlId(callControlId) {
  if (!callControlId) return null;
  return withCoreView(findInteractionViewByCallControlId, callControlId);
}

async function findInteractionByCallSessionId(callSessionId) {
  if (!callSessionId) return null;
  return withCoreView(findInteractionViewByCallSessionId, callSessionId);
}

async function findInteractionById(id) {
  if (!id) return null;
  return withCoreView(findInteractionViewByReference, id);
}

function clearOpposingTranscriptionSegments(callControlId, track) {
  if (!callControlId) return;
  const leg = normalizeTranscriptionLeg(track);
  const prefix = `${callControlId}:`;
  for (const liveKey of activeTranscriptionSegments.keys()) {
    if (!liveKey.startsWith(prefix)) continue;
    const otherTrack = liveKey.slice(prefix.length);
    if (normalizeTranscriptionLeg(otherTrack) !== leg) {
      activeTranscriptionSegments.delete(liveKey);
    }
  }
}

function buildDisplayTranscript({ callControlId, track, transcriptionData, isMessageFinal }) {
  const liveKey = getTranscriptionLiveKey(callControlId, track);
  const transcript = compactTranscriptText(transcriptionData.transcript);
  const isProviderFinal = transcriptionData.is_final === true;
  const existingFinalSegments = activeTranscriptionSegments.get(liveKey) || "";

  if (!transcript) return existingFinalSegments;

  if (isMessageFinal) {
    const completeTranscript = mergeTranscriptSegment(existingFinalSegments, transcript);
    activeTranscriptionSegments.delete(liveKey);
    return completeTranscript;
  }

  if (isProviderFinal) {
    const updatedFinalSegments = mergeTranscriptSegment(existingFinalSegments, transcript);
    activeTranscriptionSegments.set(liveKey, updatedFinalSegments);
    return updatedFinalSegments;
  }

  return joinTranscriptSegments(existingFinalSegments, transcript);
}

async function broadcastAgentTranscription({ interaction, callControlId, transcriptionData, transcriptionKey }) {
  if (!interaction?.agent_username) return;
  await broadcastToKey(`contact-center:agent:${interaction.agent_username}`, {
    type: "transcription",
    interactionId: interaction.id,
    callControlId,
    transcriptionKey,
    transcription: {
      transcription_key: transcriptionKey,
      translationExpected: interaction.metadata?.agent_assist_config?.enable_translation === true,
      transcript: transcriptionData.transcript,
      track: transcriptionData.transcription_track,
      is_final: transcriptionData.is_final,
      speech_final: transcriptionData.speech_final,
      confidence: transcriptionData.confidence,
      source: transcriptionData.source,
      provider: transcriptionData.provider,
      model: transcriptionData.model,
      language: transcriptionData.language || transcriptionData.language_code || null,
      timestamp: transcriptionData.timestamp || new Date().toISOString(),
    },
  });
}

async function broadcastAgentTranscriptionUpdate({ interaction, callControlId, transcriptionKey, updates }) {
  if (!interaction?.agent_username || !transcriptionKey || !updates) return;
  await broadcastToKey(`contact-center:agent:${interaction.agent_username}`, {
    type: "transcription_update",
    interactionId: interaction.id,
    callControlId,
    transcriptionKey,
    updates,
  });
}

async function findUserByUsername(username) {
  const pool = getPostgresPool();
  if (!pool || !username) return null;
  const result = await pool.query("SELECT * FROM users WHERE username = $1 LIMIT 1", [username]);
  return result.rows?.[0] || null;
}


async function resolveAgentAssistAnalysisModel(assistConfig = {}) {
  if (assistConfig.llm_model) return assistConfig.llm_model;

  const workflowId = assistConfig.workflow_id;
  if (!workflowId) return undefined;

  try {
    const pool = getPostgresPool();
    if (!pool) return undefined;
    const { rows: [workflow] } = await pool.query(
      "SELECT llm_model FROM aa_workflows WHERE id = $1",
      [workflowId],
    );
    return workflow?.llm_model || undefined;
  } catch (error) {
    workflowLogger.warn("workflow_llm_model_resolve_failed", agentAssistRuntimePayload({ error, workflowId }));
    return undefined;
  }
}

async function processFinalTranscriptionEnhancements({
  interaction,
  callControlId,
  transcriptionData,
  transcriptionKey,
  assistConfig,
  translationOnly = false,
}) {
  const translationEnabled =
    assistConfig.enabled !== false &&
    assistConfig.assist_type === "workflows" &&
    assistConfig.enable_translation === true;
  const analysisEnabled = assistConfig.enabled !== false && (
    assistConfig.enable_intent_recognition === true ||
    assistConfig.enable_sentiment_analysis === true
  );
  const updates = {};
  let published = false;

  if (!translationOnly && analysisEnabled && transcriptionData.transcript) {
    try {
      const { analyzeTranscription } = await import("./agent-assist/sentiment-analysis.js");
      const {model, useDecisionModel, intentLabels} = await loadTurnAnalysisSettings(getPostgresPool(), assistConfig.workflow_id);
      const analysisModel = assistConfig.llm_model || model;
      const auxiliaryStartedAt = Date.now();
      const analysis = await analyzeTranscription(transcriptionData.transcript, {
        model: analysisModel,
        useDecisionModel, intentLabels,
        includeIntent: assistConfig.enable_intent_recognition === true,
        includeSentiment: assistConfig.enable_sentiment_analysis === true,
      });
      workflowLogger.info("auxiliary_analysis_completed", agentAssistRuntimePayload({
        interactionId: interaction.id,
        workflowId: assistConfig.workflow_id,
        provider: "telnyx",
        model: analysisModel,
        decisionModel: useDecisionModel ? DECISION_MODEL : undefined,
        missingDictionary: Array.isArray(intentLabels) && !intentLabels.length,
        reasoningEnabled: false,
        includeIntent: assistConfig.enable_intent_recognition === true,
        includeSentiment: assistConfig.enable_sentiment_analysis === true,
        durationMs: Date.now() - auxiliaryStartedAt,
      }));
      if (assistConfig.enable_intent_recognition === true && analysis.intent) {
        updates.intent = analysis.intent;
        updates.intentSourceText = transcriptionData.transcript;
        updates.tags = analysis.tags || [];
      }
      if (assistConfig.enable_sentiment_analysis === true && analysis.sentiment) {
        updates.sentiment = analysis.sentiment;
        updates.sentimentScore = analysis.sentimentScore;
      }
    } catch (error) {
      workflowLogger.warn("auxiliary_analysis_failed", agentAssistRuntimePayload({ error, interactionId: interaction.id }));
    }
  }

  if (translationEnabled && transcriptionData.transcription_track !== "assistant" && transcriptionData.transcript) {
    try {
      translationLogger.info("translation_enabled", agentAssistRuntimePayload({ interactionId: interaction.id }));
      const { translateText } = await import("./agent-assist/translation-service.js");
      const translationModel = await resolveAgentAssistAnalysisModel(assistConfig);
      // Reload after earlier turns: an agent response can arrive while the
      // customer's language is still being resolved by the translation model.
      const latestInteraction = await findInteractionById(interaction.id);
      const ended = interactionHasEnded(latestInteraction);
      if (latestInteraction && latestInteraction.agent_username !== interaction.agent_username && !ended) {
        if (Object.keys(updates).length) await publishEnhancements({ interaction, callControlId, transcriptionData, transcriptionKey, updates });
        return;
      }
      interaction = latestInteraction
        ? { ...latestInteraction, agent_username: latestInteraction.agent_username || interaction.agent_username }
        : interaction;
      const agent = interaction.agent_username
        ? await findUserByUsername(interaction.agent_username)
        : null;
      const isCustomer = transcriptionData.transcription_track === "inbound";
      const pool = getPostgresPool();
      let { callerLanguage, agentLanguage } = await updateTranslationLanguages(
        pool, interaction, agent?.language,
        isCustomer ? transcriptionData.language || transcriptionData.language_code : null,
      );
      const sourceLanguage = isCustomer ? callerLanguage || "auto" : agentLanguage;
      const targetLanguage = isCustomer ? agentLanguage : callerLanguage;

      if (!targetLanguage && !isCustomer && !ended) {
        const cutoff = Date.now() - 120_000;
        for (const [id, turns] of pendingTranslationTurns) {
          const recent = turns.filter(turn => turn.createdAt > cutoff);
          if (recent.length) pendingTranslationTurns.set(id, recent);
          else clearPendingTranslations(id);
        }
        const turns = pendingTranslationTurns.get(interaction.id) || [];
        turns.push({ interaction, callControlId, transcriptionData, transcriptionKey, assistConfig,
          translationOnly: true, createdAt: Date.now() });
        pendingTranslationTurns.set(interaction.id, turns.slice(-20));
        expirePendingTranslations(interaction.id);
      }

      if (targetLanguage) {
        const translation = await translateText({
          text: transcriptionData.transcript,
          sourceLanguage,
          targetLanguage,
          model: translationModel,
        });

        if (translation?.text) {
          // Some Telnyx STT engines omit language metadata. The translation
          // response supplies it without a second language-detection request.
          if (isCustomer && !callerLanguage && concreteLanguage(translation.detectedSourceLanguage)) {
            ({ callerLanguage } = await updateTranslationLanguages(
              pool, interaction, agent?.language, translation.detectedSourceLanguage,
            ));
          }
          updates.translation = {
            text: translation.text,
            sourceLanguage: isCustomer ? callerLanguage || sourceLanguage : sourceLanguage,
            targetLanguage,
            detectedSourceLanguage: concreteLanguage(translation.detectedSourceLanguage),
          };
          // Text must remain visible even if synthesis is slow or fails.
          await publishEnhancements({ interaction, callControlId, transcriptionData, transcriptionKey, updates });
          published = true;

          if (!translationOnly && assistConfig.auto_send_response === true &&
              concreteLanguage(updates.translation.sourceLanguage) !== targetLanguage &&
              translation.text.trim().toLowerCase() !== transcriptionData.transcript.trim().toLowerCase()) {
            const { enqueueTranslationSpeech } = await import("./agent-assist/translation-speech.mjs");
            const metadata = interaction.metadata || {};
            const targetCallControlId = isCustomer
              ? metadata.agent_call_control_id
              : metadata.original_call_control_id || interaction.call_control_id;
            // The caller can hang up while analysis/translation is running.
            // Keep the text history, but never play audio into an ended or
            // reassigned interaction.
            const current = await findInteractionById(interaction.id);
            if (current && !interactionHasEnded(current) && current.agent_username === interaction.agent_username) {
              const speech = await enqueueTranslationSpeech(targetCallControlId, translation.text, targetLanguage, undefined,
                recipientVoiceOptions(targetLanguage, isCustomer ? "agent" : "caller", agent, metadata));
              updates.translation.audioStatus = speech.ok ? "queued" : "failed";
              if (speech.retry) updates.translation.audioRetry = speech.retry;
            } else {
              updates.translation.audioStatus = "skipped";
            }
            published = false;
          }

          // Fill an earlier agent bubble once the caller's language is known.
          // Do not play an old greeting over the current conversation.
          if (isCustomer && callerLanguage) {
            const waiting = pendingTranslationTurns.get(interaction.id) || [];
            clearPendingTranslations(interaction.id);
            for (const turn of waiting) {
              if (turn.createdAt > Date.now() - 120_000) await processFinalTranscriptionEnhancements(turn);
            }
          }

        }
      }
    } catch (translationError) {
      translationLogger.warn("translation_processing_failed", agentAssistRuntimePayload({ error: translationError, interactionId: interaction.id }));
    }
  }

  if (!published && Object.keys(updates).length > 0) {
    await publishEnhancements({ interaction, callControlId, transcriptionData, transcriptionKey, updates });
  }
}

async function publishEnhancements({ interaction, callControlId, transcriptionData, transcriptionKey, updates }) {
  await broadcastAgentTranscriptionUpdate({ interaction, callControlId, transcriptionKey, updates });
  const pool = getPostgresPool();
  if (pool) {
    try {
      await persistAgentAssistTranscriptions(pool, {
        workItemId: interaction.id,
        transcriptions: [{ id: transcriptionKey, transcriptionKey, callControlId,
          transcript: transcriptionData.transcript, track: transcriptionData.transcription_track,
          isFinal: true, timestamp: transcriptionData.timestamp, ...updates }],
      });
    } catch (error) {
      workflowLogger.warn("translation_history_persist_failed", agentAssistRuntimePayload({ error, interactionId: interaction.id }));
    }
  }
}

// Preserve turn order while language detection completes. Never keep a settled
// chain around after the call; each new turn reloads the durable language state.
const enhancementQueues = new Map();
function queueFinalEnhancements(args) {
  const id = args.interaction.id;
  const task = (enhancementQueues.get(id) || Promise.resolve())
    .catch(() => {})
    .then(() => processFinalTranscriptionEnhancements(args));
  enhancementQueues.set(id, task);
  task.finally(() => {
    if (enhancementQueues.get(id) === task) enhancementQueues.delete(id);
  }).catch(() => {});
  return task;
}

export async function routeAgentAssistTranscription(payload) {
  const callControlId = payload?.call_control_id;
  const transcriptionData = payload?.transcription_data && { ...payload.transcription_data };

  if (!callControlId || !transcriptionData) {
    return { routed: false, reason: "missing_payload" };
  }

  let interaction = await findInteractionByCallControlId(callControlId);
  if ((!interaction || !interaction.is_contact_center) && payload?.call_session_id) {
    interaction = await findInteractionByCallSessionId(payload.call_session_id);
  }
  if ((!interaction || !interaction.is_contact_center) && (payload?.interaction_id || payload?.interactionId)) {
    interaction = await findInteractionById(payload.interaction_id || payload.interactionId);
  }
  const participantSources = interaction?.metadata?.assistant_invite_transcription;
  const track = participantTranscriptTrack(participantSources, { callControlId,
    track: transcriptionData.transcription_track, source: transcriptionData.source || payload.source });
  if (track === null) return { routed: false, reason: "conference_mix" };
  transcriptionData.transcription_track = track;
  // Shared with the call.transcription webhook path — see isUtteranceFinal.
  const isMessageFinal = isUtteranceFinal(transcriptionData);
  const dedupeKey = getTranscriptionLiveKey(callControlId, track);
  const nowMs = Date.now();

  if (isMessageFinal) {
    const lastSeen = recentTranscriptionCache.get(dedupeKey);
    const isPerLegDup =
      lastSeen &&
      lastSeen.text === transcriptionData.transcript &&
      nowMs - lastSeen.ts < TRANSCRIPTION_DEDUPE_WINDOW_MS;
    if (!isPerLegDup) {
      recentTranscriptionCache.set(dedupeKey, {
        text: transcriptionData.transcript,
        ts: nowMs,
      });
    }

    // Cross-leg dedup: same audio can arrive on two conference legs or via both
    // the standalone-STT WebSocket path and a call.transcription webhook. Key on
    // session + direction + text. Seed the key even when isPerLegDup is true so
    // that a subsequent arrival on a different conference leg (different
    // callControlId) finds the entry and is dropped by this canonical router.
    if (payload?.call_session_id) {
      const crossLegKey = `session:${payload.call_session_id}:${normalizeTranscriptionLeg(track)}:${transcriptionData.transcript}`;
      const lastSeenCrossLeg = recentTranscriptionCache.get(crossLegKey);
      const crossLegExpired = !lastSeenCrossLeg || nowMs - lastSeenCrossLeg.ts >= TRANSCRIPTION_DEDUPE_WINDOW_MS;
      if (crossLegExpired) {
        // Refresh when absent OR expired: a repeated phrase after the window
        // must reset the timestamp so the next cross-leg duplicate is caught.
        recentTranscriptionCache.set(crossLegKey, { text: transcriptionData.transcript, ts: nowMs });
      }
      if (isPerLegDup || !crossLegExpired) {
        workflowLogger.debug("duplicate_transcription_skipped", agentAssistRuntimePayload({ reason: isPerLegDup ? "duplicate" : "cross_leg_duplicate" }));
        return { routed: false, reason: isPerLegDup ? "duplicate" : "cross_leg_duplicate" };
      }
    } else if (isPerLegDup) {
      workflowLogger.debug("duplicate_transcription_skipped", agentAssistRuntimePayload({ reason: "duplicate" }));
      return { routed: false, reason: "duplicate" };
    }
  }

  if (recentTranscriptionCache.size > 200) {
    for (const [key, value] of recentTranscriptionCache.entries()) {
      if (nowMs - value.ts > TRANSCRIPTION_DEDUPE_WINDOW_MS * 3) {
        recentTranscriptionCache.delete(key);
      }
    }
  }


  if (!interaction || !interaction.is_contact_center) {
    workflowLogger.info("workflow_transcription_skipped", agentAssistRuntimePayload({
      reason: "interaction_not_found",
      callControlId,
      callSessionId: payload?.call_session_id || null,
    }));
    return { routed: false, reason: "interaction_not_found" };
  }

  // Interaction-level dedup: the same agent utterance can arrive via two
  // standalone-STT sessions with opposite direction labels — one on the
  // conference-stream leg (picks up agent audio from the mix, labeled
  // "inbound") and one on the agent's own leg (labeled "outbound"). They have
  // different callControlIds so per-leg dedup misses them; the conference-stream
  // session has no call_session_id so cross-leg dedup is skipped too.
  // Use direction-specific keys (itr:<id>:<leg>:<text>) to avoid suppressing a
  // legitimate second-speaker turn when both parties say the same short phrase
  // within the window.
  // The conference-stream duplicate arrives with the opposite direction label,
  // so we also check the other-direction key using a tight 1500ms window.
  // Same-audio duplicates from two STT sessions processing the same audio event
  // fire within tens-to-hundreds of milliseconds; a real cross-speaker exchange
  // in healthcare intake always has at least a conversational pause (>1 s) between
  // the patient finishing and the agent responding. The tight window catches
  // genuine duplicates regardless of which session arrives first or whether
  // either has a call_session_id.
  // Use the full accumulated turn (prior is_final segments merged with the
  // current chunk) so sessions that segment the same audio differently produce
  // the same dedup key.
  if (isMessageFinal && transcriptionData.transcript) {
    const itrLiveKey = getTranscriptionLiveKey(callControlId, track);
    const priorSegments = activeTranscriptionSegments.get(itrLiveKey) || "";
    const itrText = mergeTranscriptSegment(priorSegments, compactTranscriptText(transcriptionData.transcript));
    // Keys embed the SHARED normalized text (an earlier fix): the webhook side has
    // always looked these up normalized, but this side seeded them RAW —
    // capitalization or a trailing period meant the cross-source dedup never
    // matched real speech, and any webhook-bypass miss rendered the same
    // utterance twice.
    const itrDedup = normalizeTranscriptForDedup(itrText);
    const ownLeg = normalizeTranscriptionLeg(track);
    const otherLeg = ownLeg === "inbound" ? "outbound" : "inbound";
    // Source-tagged keys: itr-r (router/standalone-STT) vs itr-w (webhook).
    const itrKeyROOwn   = `itr-r:${interaction.id}:${ownLeg}:${itrDedup}`;
    const itrKeyROther  = `itr-r:${interaction.id}:${otherLeg}:${itrDedup}`;
    const itrKeyWOwn    = `itr-w:${interaction.id}:${ownLeg}:${itrDedup}`;
    // itr-w:otherLeg is intentionally not checked here. When the webhook seeds
    // itr-w:outbound first, the agent-leg router session (also outbound) catches
    // it via seenWOwn and also seeds itr-r:outbound on suppression, so the
    // conference-stream copy (inbound) will find itr-r:outbound via seenROther.
    // Checking itr-w:otherLeg would risk suppressing a real customer turn on the
    // conference stream when the agent recently said the same short phrase via webhook.
    const seenROOwn  = recentTranscriptionCache.get(itrKeyROOwn);
    const seenROther = participantSources || ownLeg === "assistant" ? null : recentTranscriptionCache.get(itrKeyROther);
    const seenWOwn   = recentTranscriptionCache.get(itrKeyWOwn);
    const isDup =
      (seenROOwn  && nowMs - seenROOwn.ts  < TRANSCRIPTION_DEDUPE_WINDOW_MS) ||
      (seenROther && nowMs - seenROther.ts < 1500) ||
      (seenWOwn   && nowMs - seenWOwn.ts   < TRANSCRIPTION_DEDUPE_WINDOW_MS);
    if (isDup) {
      // Seed own-direction key when absent or expired so a delayed Telnyx webhook
      // can find itr-r:ownLeg via seenROOwn. Do not overwrite an unexpired entry:
      // refreshing its timestamp would extend the 5s window on late-arriving
      // copies and suppress real repeated phrases. An expired entry is treated
      // as absent so a phrase repeated after >5s gets a fresh anchor timestamp.
      if (!seenROOwn || nowMs - seenROOwn.ts >= TRANSCRIPTION_DEDUPE_WINDOW_MS) {
        recentTranscriptionCache.set(itrKeyROOwn, { ts: nowMs });
      }
      // Finalize this leg's state before returning so the next utterance on
      // the same callControlId/track starts fresh rather than inheriting stale
      // segments and an open bubble from the skipped turn.
      activeTranscriptionSegments.delete(itrLiveKey);
      getTranscriptionMessageKey(callControlId, track, true);
      clearOpposingTranscriptionSegments(callControlId, track);
      workflowLogger.debug("duplicate_transcription_skipped", agentAssistRuntimePayload({ reason: "interaction_duplicate" }));
      return { routed: false, reason: "interaction_duplicate" };
    }
    recentTranscriptionCache.set(itrKeyROOwn, { ts: nowMs });
    // Seed the tail-suppression anchor for the webhook path (an earlier fix). The
    // webhook's rfinal-itr check exists to suppress a late suffix-only
    // Telnyx final ("Thompson.") after the full utterance already went out
    // ("Sara Thompson.") — but only the webhook itself ever wrote this key,
    // so when THIS path broadcast first the suppression could never fire.
    recentTranscriptionCache.set(`rfinal-itr:${interaction.id}:${ownLeg}`, { text: itrText, ts: nowMs });
  }

  const displayTranscript = buildDisplayTranscript({
    callControlId,
    track,
    transcriptionData,
    isMessageFinal,
  });
  const transcriptionKey = getTranscriptionMessageKey(callControlId, track, isMessageFinal);
  if (isMessageFinal) {
    // A finalized utterance is a conversational turn boundary. The message key
    // for the opposite leg's open bubble was already rotated inside
    // getTranscriptionMessageKey; clear its accumulated display segments too so
    // the next utterance on that leg does not inherit stale partial text.
    clearOpposingTranscriptionSegments(callControlId, track);
  }
  const routedTranscriptionData = {
    ...transcriptionData,
    transcript: displayTranscript || transcriptionData.transcript,
    is_final: isMessageFinal,
    provider_is_final: transcriptionData.is_final,
    timestamp: transcriptionData.timestamp || new Date().toISOString(),
  };
  await broadcastAgentTranscription({
    interaction,
    callControlId,
    transcriptionData: routedTranscriptionData,
    transcriptionKey,
  });

  if (isMessageFinal) {
    const assistConfig = interaction.metadata?.agent_assist_config || {};
    const pool = getPostgresPool();
    if (pool) {
      try {
        await persistAgentAssistTranscriptions(pool, {
          workItemId: interaction.id,
          transcriptions: [
            {
              id: transcriptionKey,
              transcriptionKey,
              timestamp: transcriptionData.timestamp || new Date().toISOString(),
              transcript: routedTranscriptionData.transcript,
              isFinal: true,
              track,
              callControlId,
              confidence: transcriptionData.confidence ?? null,
              source: transcriptionData.source || payload?.source || null,
              provider: transcriptionData.provider || null,
              model: transcriptionData.model || null,
              language:
                transcriptionData.language ||
                transcriptionData.language_code ||
                null,
              translationExpected: assistConfig.enable_translation === true,
              translation: transcriptionData.translation || null,
              intent: transcriptionData.intent || null,
              sentiment: transcriptionData.sentiment || null,
              sentimentScore: transcriptionData.sentimentScore ?? null,
              tags: transcriptionData.tags || [],
            },
          ],
        });
      } catch (error) {
        // Live delivery must continue even when durable history is temporarily
        // unavailable; the browser sync remains an idempotent fallback.
        workflowLogger.warn(
          "transcription_history_persist_failed",
          agentAssistRuntimePayload({ error, interactionId: interaction.id }),
        );
      }
    }
    workflowLogger.info("workflow_transcription_routed", agentAssistRuntimePayload({
      interactionId: interaction.id,
      callControlId,
      workflowId: assistConfig.workflow_id || null,
      assistType: assistConfig.assist_type || null,
      track,
      transcriptLength: String(displayTranscript || transcriptionData.transcript || "").length,
      provider: transcriptionData.provider || null,
      language: transcriptionData.language || transcriptionData.language_code || null,
      confidence: transcriptionData.confidence,
    }));
    queueFinalEnhancements({
      interaction,
      callControlId,
      transcriptionData: routedTranscriptionData,
      transcriptionKey,
      assistConfig,
    }).catch((error) => {
      workflowLogger.warn("final_transcription_enhancements_failed", agentAssistRuntimePayload({ error, interactionId: interaction.id }));
    });
    import("./call-generator/workflow-testing.mjs").then(({ handleWorkflowTestingFinalTranscription }) => handleWorkflowTestingFinalTranscription({
      pool: getPostgresPool(),
      interaction,
      payload,
      transcriptionData: routedTranscriptionData,
      assistConfig,
    })).catch((error) => {
      workflowLogger.warn("workflow_testing_transcription_reply_failed", agentAssistRuntimePayload({ error, interactionId: interaction.id }));
    });
  }

  return { routed: true, interactionId: interaction.id, transcriptionKey };
}
