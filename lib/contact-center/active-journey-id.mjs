// Store-only voice offers may have a temporary provider ID until ACD creates the work item.
export function activeJourneyId(interaction) {
  if (!interaction || interaction.terminal_at || !["active", "connected", "answered", "bridged", "held", "hold", "on_hold"].includes(interaction.state)) return null;
  const id = interaction.work_item_id || interaction.id;
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}
