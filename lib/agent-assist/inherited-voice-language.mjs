import { concreteLanguage } from "./translation-languages.mjs";

// Preview the nearest language-setting node on each incoming path. Where paths
// disagree or depend on runtime variables, the editor offers per-language overrides.
export function inheritedVoiceLanguage(nodes, edges, nodeId) {
  const byId = new Map(nodes.map(n => [n.id,n]));
  const parents = new Map();
  for (const {source,target} of edges) parents.set(target,[...(parents.get(target) || []),source]);
  const visited = new Set([nodeId]), found = new Set(), stack = [...(parents.get(nodeId) || [])];
  while (stack.length) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const node = byId.get(id);
    const type = node?.data?.nodeType || node?.type;
    const cfg = node?.data?.config || {};
    let value;
    if (["answer","streaming_start"].includes(type) && cfg.telnyx_stt_language) {
      value = cfg.telnyx_stt_use_caller_language || cfg.telnyx_stt_language_source === "variable" ? null : cfg.telnyx_stt_language;
    } else if (type === "transcription_start" || (type === "answer" && cfg.transcription_engine)) {
      value = cfg.transcription_engine_config?.language || cfg.language || "en";
    } else if (type === "client_state_update") {
      const mode = cfg.update_mode || (cfg.client_state ? "legacy_base64" : "predefined");
      if (mode === "custom" && cfg.custom_key === "caller_language") value = cfg.custom_value || null;
      if (mode === "predefined" && (cfg.predefined_key || "caller_language") === "caller_language") {
        value = cfg.value_source === "variable" ? null : cfg.caller_language || cfg.value || "en";
      }
      if (mode === "raw_json" || mode === "legacy_base64") value = null;
    }
    if (value !== undefined) found.add(/^[a-z]{2,3}([-_][a-z0-9]{2,8})*$/i.test(value || "") && concreteLanguage(value) ? value : null);
    else if (parents.has(id)) stack.push(...parents.get(id));
    else found.add(null);
  }
  return found.size === 1 ? [...found][0] : null;
}
