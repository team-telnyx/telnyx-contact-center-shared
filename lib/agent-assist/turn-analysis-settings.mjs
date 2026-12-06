import { CHIT_CHAT_INTENT, DEFAULT_TURN_ANALYSIS, dictionaryLabels, TurnAnalysisConfigError } from './turn-analysis-config.mjs';

export async function loadTurnAnalysisSettings(pool, workflowId) {
  if (!workflowId) return {useDecisionModel: false, intentLabels: null};
  const {rows: [workflow]} = await pool.query(
    `SELECT w.llm_model, w.turn_analysis, i.slot_options
       FROM aa_workflows w
       LEFT JOIN aa_workflow_items i ON i.id = (w.turn_analysis->>'slot_item_id')::uuid
         AND i.type = 'slot' AND i.slot_type = 'select'
         AND EXISTS (SELECT 1 FROM aa_workflow_stages s WHERE s.id = i.stage_id AND s.workflow_id = w.id)
      WHERE w.id = $1`, [workflowId],
  );
  if (!workflow) throw new Error('Turn analysis workflow is unavailable.');
  const config = {...DEFAULT_TURN_ANALYSIS, ...workflow.turn_analysis};
  let intentLabels = null;
  if (config.intent_source !== 'open') {
    try {
      const custom = dictionaryLabels(config.intent_source === 'slot' ? workflow.slot_options : config.intents, config.use_decision_model);
      intentLabels = [...custom, CHIT_CHAT_INTENT];
    } catch {
      // A linked item may have been deleted, changed type or outgrown the provider.
      // Keep the dictionary closed and allow sentiment to run independently.
      intentLabels = [];
    }
  }
  return {model: workflow.llm_model, useDecisionModel: config.use_decision_model, intentLabels};
}

export async function validateLinkedDictionary(pool, workflowId, config) {
  if (config.intent_source !== 'slot') return;
  const {rows: [item]} = await pool.query(
    `SELECT i.slot_options FROM aa_workflow_items i JOIN aa_workflow_stages s ON s.id = i.stage_id
      WHERE s.workflow_id = $1 AND i.id = $2 AND i.type = 'slot' AND i.slot_type = 'select'`,
    [workflowId, config.slot_item_id],
  );
  if (!item) throw new TurnAnalysisConfigError('Choose a select slot from this workflow.');
  dictionaryLabels(item.slot_options, config.use_decision_model);
}
