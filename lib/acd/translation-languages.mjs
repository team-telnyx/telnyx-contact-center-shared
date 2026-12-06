import { broadcastToKey } from "../sse.js";
import { resolveTranslationLanguages } from "../agent-assist/translation-languages.mjs";

export async function updateTranslationLanguages(pool, interaction, profileLanguage, detectedLanguage) {
  const metadata = interaction.metadata || {};
  const { callerLanguage, agentLanguage } = resolveTranslationLanguages(metadata, profileLanguage, detectedLanguage);
  const patch = { agent_language: agentLanguage, ...(callerLanguage ? { caller_language: callerLanguage } : {}) };
  if (Object.entries(patch).some(([key, value]) => metadata[key] !== value)) {
    await pool.query(
      `UPDATE acd_work_items SET attributes = attributes || $2::jsonb, version = version + 1
       WHERE id = $1`,
      [interaction.id, JSON.stringify(patch)],
    );
    interaction.metadata = { ...metadata, ...patch };
  }
  if (interaction.agent_username) {
    await broadcastToKey(`contact-center:agent:${interaction.agent_username}`, {
      type: "translation_languages", interactionId: interaction.id, metadata: patch,
    });
  }
  return { callerLanguage, agentLanguage };
}
