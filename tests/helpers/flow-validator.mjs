import { loadRoute } from "./route-harness.mjs";
import * as nodes from "../../config/voice-flow-nodes.js";
import * as vars from "../../lib/variable-utils.js";
import * as schedules from "../../lib/schedules/evaluator.mjs";
import * as decision from "../../lib/ai/decision-graph.mjs";

const expressions = await loadRoute("lib/expression-engine.js", {
  "./variable-utils": vars,
});
export const { validateFlow } = await loadRoute("lib/voice-flow-validator.js", {
  "@/config/voice-flow-nodes.js": nodes,
  "@/lib/variable-utils.js": vars,
  "./ai/decision-graph.mjs": decision,
  "./schedules/evaluator.mjs": schedules,
  "@/lib/expression-engine.js": expressions,
});
