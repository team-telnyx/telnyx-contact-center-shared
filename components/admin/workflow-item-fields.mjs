export function itemFields(item) {
  return {
    label: item.label || "",
    description: item.description || "",
    type: item.type || "action",
    is_required: item.is_required !== false,
    slot_name: item.slot_name || "",
    slot_type: item.slot_type || "text",
    slot_options: Array.isArray(item.slot_options) ? item.slot_options : [],
    slot_validation: item.slot_validation || "",
    hints: Array.isArray(item.hints) ? item.hints : [],
    completion_trigger:
      item.completion_trigger || (item.type === "slot" ? "customer" : "agent"),
    mcp_binding: item.mcp_binding || null,
  };
}

export function itemChanged(form, item) {
  return JSON.stringify(form) !== JSON.stringify(itemFields(item));
}
