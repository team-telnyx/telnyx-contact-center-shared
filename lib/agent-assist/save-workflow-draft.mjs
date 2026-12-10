import { checkedDraft, revisionOf } from "./workflow-draft.mjs";
import { validateLinkedDictionary } from "./turn-analysis-settings.mjs";

async function loadLocked(client, id) {
  const {
    rows: [workflow],
  } = await client.query("SELECT * FROM aa_workflows WHERE id=$1 FOR UPDATE", [
    id,
  ]);
  if (!workflow) return null;
  const { rows: stages } = await client.query(
    "SELECT * FROM aa_workflow_stages WHERE workflow_id=$1 ORDER BY order_index FOR UPDATE",
    [id],
  );
  const { rows: items } = await client.query(
    "SELECT * FROM aa_workflow_items WHERE stage_id=ANY($1::uuid[]) ORDER BY stage_id,order_index FOR UPDATE",
    [stages.map((s) => s.id)],
  );
  return {
    ...workflow,
    stages: stages.map((s) => ({
      ...s,
      items: items.filter((i) => i.stage_id === s.id),
    })),
  };
}
const fail = (status, message) => Object.assign(Error(message), { status });
export async function saveWorkflowDraft(
  pool,
  { draft, workflowId, revision },
  authz,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const original = workflowId ? await loadLocked(client, workflowId) : null;
    if (workflowId && (!original || revisionOf(original) !== revision))
      throw fail(409, "The workflow has changed. Reload before saving.");
    const copy = !!(original?.is_active || original?.ai_assistant_id);
    if (copy && !authz.can("workflows:create")) throw fail(403, "Forbidden");
    let clean;
    try {
      clean = checkedDraft(draft, original);
    } catch {
      throw fail(400, "Check workflow fields and MCP mappings.");
    }
    const creating = !original || copy;
    const {
      rows: [saved],
    } = await client.query(
      creating
        ? "INSERT INTO aa_workflows(name,description,category,is_active,created_by) VALUES($1,$2,$3,false,$4) RETURNING id"
        : "UPDATE aa_workflows SET name=$1,description=$2,category=$3,updated_at=now() WHERE id=$4 RETURNING id",
      [
        original?.name?.trim() || clean.name,
        original?.description?.trim() || clean.description,
        original?.category?.trim() || clean.category,
        creating ? authz.user.id : workflowId,
      ],
    );
    const ids = new Map();
    for (const [j, s] of clean.stages.entries()) {
      const {
        rows: [stage],
      } = await client.query(
        creating || !s.id
          ? "INSERT INTO aa_workflow_stages (workflow_id,name,description,order_index,is_required) VALUES($1,$2,$3,$4,$5) RETURNING id"
          : "UPDATE aa_workflow_stages SET workflow_id=$1,name=$2,description=$3,order_index=$4,is_required=$5,updated_at=now() WHERE id=$6 RETURNING id",
        [
          saved.id,
          s.name,
          s.description,
          j,
          s.is_required,
          ...(creating || !s.id ? [] : [s.id]),
        ],
      );
      for (const [k, i] of s.items.entries()) {
        if (
          i.mcp_binding &&
          !original?.stages.some((old) =>
            old.items.some((x) => x.id === i.id && x.mcp_binding),
          )
        ) {
          if (!authz.can("mcp_servers:read")) throw fail(403, "Forbidden");
          const b = i.mcp_binding;
          const {
            rows: [tool],
          } = await client.query(
            "SELECT t.input_schema, s.allowed_tools FROM mcp_server_tools t JOIN mcp_servers s ON s.id=t.mcp_server_id WHERE s.id=$1 AND t.name=$2 AND t.enabled AND s.enabled AND s.deleted_at IS NULL",
            [b.server_id, b.tool_name],
          );
          if (
            !tool ||
            (tool.allowed_tools?.length &&
              !tool.allowed_tools.includes(b.tool_name)) ||
            tool.input_schema?.required?.some(
              (key) => !Object.hasOwn(b.arguments, key),
            ) ||
            Object.keys(b.arguments).some(
              (key) => !Object.hasOwn(tool.input_schema?.properties || {}, key),
            )
          )
            throw fail(400, "Check the selected MCP tool and arguments.");
        }
        const insert = creating || !i.id;
        const {
          rows: [row],
        } = await client.query(
          insert
            ? "INSERT INTO aa_workflow_items(stage_id,type,label,description,prompt_hint,hints,order_index,is_required,slot_name,slot_type,slot_options,slot_validation,completion_trigger,mcp_binding) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id"
            : "UPDATE aa_workflow_items SET (stage_id,type,label,description,prompt_hint,hints,order_index,is_required,slot_name,slot_type,slot_options,slot_validation,completion_trigger,mcp_binding)=($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14),updated_at=now() WHERE id=$15 RETURNING id",
          [
            stage.id,
            i.type,
            i.label,
            i.description,
            i.prompt_hint,
            JSON.stringify(i.hints || []),
            k,
            i.is_required,
            i.slot_name,
            i.slot_type,
            i.slot_options ? JSON.stringify(i.slot_options) : null,
            i.slot_validation,
            i.completion_trigger,
            i.mcp_binding ? JSON.stringify(i.mcp_binding) : null,
            ...(insert ? [] : [i.id]),
          ],
        );
        if (i.id) ids.set(i.id, row.id);
      }
    }
    if (original) {
      if (!copy) {
        const removed = original.stages.flatMap((s) =>
          s.items.filter((i) => !ids.has(i.id)).map((i) => i.id),
        );
        if (removed.length)
          await client.query(
            "DELETE FROM aa_workflow_items WHERE id=ANY($1::uuid[])",
            [removed],
          );
      }
      const config = { ...original.turn_analysis };
      if (config.slot_item_id)
        config.slot_item_id = ids.get(config.slot_item_id);
      if (copy)
        await client.query(
          "UPDATE aa_workflows SET turn_analysis=$1,llm_model=$2,llm_fallback_model=$3,llm_reasoning_enabled=$4,llm_max_output_tokens=$5,llm_confidence_threshold=$6,data_action_buttons=$7 WHERE id=$8",
          [
            JSON.stringify(config),
            original.llm_model,
            original.llm_fallback_model,
            original.llm_reasoning_enabled,
            original.llm_max_output_tokens,
            original.llm_confidence_threshold,
            JSON.stringify(original.data_action_buttons || []),
            saved.id,
          ],
        );
      if (config.intent_source === "slot")
        await validateLinkedDictionary(client, saved.id, config);
    }
    await client.query("COMMIT");
    return saved.id;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
