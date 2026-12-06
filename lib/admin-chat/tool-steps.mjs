export const maxToolSteps = 5;

export function copilotStep({ stepNumber, steps }, { assistantReport, queueReport, supervisorReport, search, tools }) {
  // Budget one more model step to write the answer after the fifth tool result.
  if (stepNumber >= maxToolSteps) return { activeTools: [], toolChoice: 'none' };
  if (assistantReport) {
    const complete = steps.some((step) =>
      step.toolResults?.some((result) => result.toolName === 'generate_assistant_period_report'),
    );
    if (complete) return { activeTools: [], toolChoice: 'none' };
    return {
      activeTools: ['list_ai_assistants', 'generate_assistant_period_report'].filter((name) => tools[name]),
    };
  }
  if (queueReport || supervisorReport) {
    const name = supervisorReport ? 'generate_supervisor_report' : 'generate_queue_report';
    return stepNumber === 0
      ? {
          activeTools: [name],
          toolChoice: { type: 'tool', toolName: name },
        }
      : { activeTools: [], toolChoice: 'none' };
  }
  if (search && stepNumber === 0)
    return { activeTools: ['web_search'], toolChoice: { type: 'tool', toolName: 'web_search' } };
  if (tools.select_copilot_tool_group) {
    const selected =
      steps
        .flatMap((step) => step.toolResults || [])
        .filter((r) => r.toolName === 'select_copilot_tool_group')
        .at(-1)?.output?.names || [];
    const common = [
      'export_report_chart', 'export_report_document', 'generate_queue_report', 'generate_supervisor_report',
      'generate_image',
      'render_call_app_flow',
      'inspect_call_app_flow',
      'list_call_app_flows',
      'select_copilot_tool_group',
      'get_operation',
      'contact_center_help',
      'my_copilot_access',
      'search_interaction_evidence',
      'trace_interaction',
      'trace_provider_message',
      'analyze_ai_handoffs','analyze_call_failures','analyze_routing_delays','analyze_delivery_discrepancies','analyze_change_impact',
      'trace_latest_email','trace_latest_voice_call','search_email_inbox_evidence',
      'list_ai_assistants',
      'list_phone_numbers',
      'list_queues',
      'list_users',
      'generate_assistant_period_report',
      'analyze_recent_assistant_conversations',
    ];
    return {
      activeTools: [...new Set([...common, ...selected, ...Object.keys(tools)])]
        .filter((name) => Object.hasOwn(tools, name))
        .slice(0, 96),
    };
  }
  return {};
}
