import { assistantPeriodTemplate, queueReportTemplates } from './report-templates.mjs';
export const MAX_SHARED_PROMPTS = 10;

const featuredQueueReports = new Set([
  'voice-queue-arrivals', 'visit-outcomes', 'answered-daily', 'abandonment',
  'channels', 'open-visits', 'sla-outcomes', 'daily-breaches', 'policy-gaps',
]);

export const auditPrompts = [
  {permissions:['logging:read'],text:'Show retained error events for run <RUN_ID> in <DATE_RANGE>. Include the log retention window.'},
  {permissions:['roles:read','users:read'],text:'Which effective roles and permissions does <USERNAME> have, and which role grants them?'},
  {permissions:['roles:read','queues:read'],text:'Show recorded changes to <QUEUE> in <DATE_RANGE>, with actor, origin and available before and after values.'},
  {permissions:['queues:read','queues:delete'],text:'Preview deleting <QUEUE>. Show its dependencies and the effect on assignments and role scopes.'},
  {permissions:['system_settings:update','system_settings:read','reports:read','reports:ai','screen:supervisor.ai-reporting','interactions_history:read','ai_assistants:read','ai_insights:read'],text:'Preview daily web chat handoff reconciliation for <ASSISTANT> over the last seven complete UTC days.'},
  {permissions:['system_settings:read','reports:read','reports:ai','screen:supervisor.ai-reporting','interactions_history:read','ai_assistants:read','ai_insights:read'],text:'Show daily web chat handoff coverage for <ASSISTANT>, when it was last verified and any missing days.'},
];

export const promptGroups = [
  {
    id:'interaction-diagnostics', label:'Interaction diagnostics', topic:'Trace routing, handoffs and delivery.',
    prompts:[
      'Trace last voice call from <SOURCE_ADDRESS> from today.',
      'For <SESSION_ID>, compare SIP and Call Control records. Show the hangup cause and the last confirmed call stage.',
      'For <ASSISTANT> in <DATE_RANGE>, report the AI-to-agent transfer funnel, exact-link coverage, queue, wait and answering agent.',
      'Trace voice calls from <SOURCE_ADDRESS> to <DESTINATION_ADDRESS> in <DATE_RANGE>. Separate calls by Telnyx session ID.',
      'Trace calls from <SOURCE_ADDRESS> to <ASSISTANT> in <DATE_RANGE>. Show the assistant version, webhook outcomes and any handoff to a queue.',
      'Group failed calls in <DATE_RANGE> by SIP status, last stage, route, country and UTC hour.',
      'Compare median and p95 response, AI handoff, queue wait and winning offer latency for <ASSISTANT> in <DATE_RANGE>.',
      'Reconcile SMS delivery with Telnyx in <DATE_RANGE>. Show discrepancies and callback backlog.',
      'Compare traffic volume, failure rates and latency before and after the latest verified traffic change for <ASSISTANT>.',
      'Find last email from <SOURCE_ADDRESS>. Show ingress, queue assignment and delivery receipts.',
    ],
  },
  {
    id: 'queues', label: 'Queues and routing', topic: 'Inspect queues and compare routing settings.',
    prompts: [
      'List the queues I can access and show their routing strategies.',
      "Compare the routing strategy of <QUEUE_A> with <QUEUE_B>.",
      "List queues that use skill-based routing and show their IDs.",
      'Find queues with a wait time limit and compare their settings.',
      "Prepare a change to the description of <QUEUE> to read: <DESCRIPTION>.",
      'Preview changing the maximum wait for <QUEUE> to <SECONDS> seconds and show its overflow destination.',
    ],
  },
  {
    id: 'users', label: 'User accounts', topic: 'Find users and inspect their account configuration.',
    prompts: [
      'List the users I can access. Show usernames and account IDs.',
      'Show the roles, teams, skills and account status of <USERNAME>.',
      'Preview changing the proficiency of <USERNAME> in <SKILL> to level 5. Show the previous level.',
      'Preview creation of <FIRST_NAME> <LAST_NAME> with email <NEW_EMAIL> and the Agent role.',
      'Show the proposed role change for <USERNAME> to <ROLE>, including roles that would be removed.',
      'Preview the changes needed to deactivate <USERNAME>.',
      'Review permanent deletion of <USERNAME> and show the affected associations.',
      'Compare the account settings of <USER_A> and <USER_B>.',
    ],
  },
  {
    id: 'teams', label: 'Teams and skills', topic: 'Plan agent assignments and skill coverage.',
    prompts: [
      "List the teams I can access and show their member counts.",
      "List the configured skills and group them by category.",
      'Show the current roster of <TEAM> and preview adding <USERNAME>.',
      "Find inactive skills that may need to be retired.",
      'Show the category and configuration of <SKILL>.',
    ],
  },
  {
    id: 'voice', label: 'Voice and numbers', topic: 'Design call flows and review number routing.',
    prompts: [
      'List phone numbers with their voice applications and messaging profiles.',
      'Show the current voice and messaging configuration of <NUMBER>.',
      'Preview moving <NUMBER> to <APPLICATION> and show the affected call flows.',
      "List Telnyx Call Control applications and show their IDs.",
      "List TeXML applications and find <APPLICATION_NAME>.",
      "Plan a two-way audio test for a TeXML application that routes to WebRTC.",
    ],
  },
  {
    id: 'sms', label: 'SMS and messaging', topic: 'Prepare messaging profiles and inbound routing.',
    prompts: [
      "List the Telnyx messaging profiles with their names and IDs.",
      "Prepare a mapping from <PROFILE> to <QUEUE> for review.",
      "Explain how to verify the inbound messaging webhook for <PROFILE>.",
      'Show the WhatsApp numbers, their queues and whether inbound routing is enabled.',
      'Trace WhatsApp messages from <SOURCE_ADDRESS> to <DESTINATION_ADDRESS> in <DATE_RANGE>. Report delivery errors and confirmed receipt.',
      'Find SMS from <SOURCE_ADDRESS> to <DESTINATION_ADDRESS> in <DATE_RANGE>. Compare local and provider delivery states.',
    ],
  },
  {
    id: 'email', label: 'Email channel', topic: 'Connect inboxes, verify domains and plan email routing.',
    prompts: [
      "List the configured email mailboxes, their queues and their routing status.",
      'List email domains and show their verification status.',
      "Plan how to move <MAILBOX> from one queue to another.",
      'Which email recipients failed in <DATE_RANGE>? Compare Telnyx receipts and local delivery history.',
      "Review the attached DNS record list for missing mail authentication entries.",
    ],
  },
  {
    id: 'assistants', label: 'AI assistants', topic: 'Review assistant settings, shared tools and workflows.',
    prompts: [
      "List my Telnyx AI assistants and show the model configured for each.",
      'Show the instructions, greeting, tools, model and speech settings of <ASSISTANT>.',
      'Show the voice and messaging numbers assigned to <ASSISTANT>.',
      'Prepare a new version of <ASSISTANT> using TTS voice <VOICE>. Show what would change.',
      'Prepare a new version of <ASSISTANT> using transcription model <STT_MODEL>.',
      'Prepare a new version of <ASSISTANT> using language model <MODEL>.',
      "Prepare a web chat evaluation of version <VERSION_ID> of <ASSISTANT> with the registered test <TEST_ID>.",
      "Check the evaluation result for operation <OPERATION_ID> and show the tested version.",
      "Review promotion of version <VERSION_ID> of <ASSISTANT> using passing run <RUN_ID> of <TEST_ID>.",
    ],
  },
  {
    id: 'flow-inspection', label: 'Call and App Flows', topic: 'Explore saved flow definitions and follow their branches.',
    prompts: [
      'List the saved Call and App Flows and show the node count for each.',
      'Explain <FLOW> from its entry node to each configured exit.',
      'Generate a diagram of <FLOW> showing every configured branch.',
      'Show how <FLOW> handles the open and closed branches for business hours.',
      'Which queues does <FLOW> route to, and under what conditions?',
      'Show the HTTP steps and their success and failure branches in <FLOW>.',
      'Which nodes in <FLOW> invoke an assistant or another flow?',
      'Compare <FLOW_A> and <FLOW_B> and identify differences in how they end.',
    ],
  },
  {
    id: 'workflow-inspection', label: 'Agent Assist workflows', topic: 'Inspect stages, collected data and AI settings.',
    prompts: [
      'List active and inactive workflows and their linked AI assistants.',
      'Explain <WORKFLOW> stage by stage in the configured order.',
      'Which slots does <WORKFLOW> collect and what does each one capture?',
      'Show the primary LLM, fallback and analysis settings for <WORKFLOW>.',
      'Explain the linked assistant’s instructions and greeting for <WORKFLOW>.',
      'List the data actions and tool bindings in <WORKFLOW>.',
      'Compare the stages and captured fields of <WORKFLOW_A> and <WORKFLOW_B>.',
    ],
  },
  {
    id: 'presence-statuses', label: 'Agent statuses', topic: 'Inspect presence and prepare status changes.',
    prompts: [
      'Which statuses are active and selectable by agents?',
      'Show the type, description and icon configured for <STATUS>.',
      'Prepare a description change for <STATUS> to <DESCRIPTION>.',
      'Preview deactivation of <STATUS> and show its current settings.',
      'Prepare a new selectable break status named <NAME>.',
      'Review deleting <STATUS> and check whether it is protected or in use.',
    ],
  },
  {
    id: 'schedules', label: 'Business hours and calendars', topic: 'Review schedules, holidays and published revisions.',
    prompts: [
      "List schedules and calendars and show their published revisions.",
      'Show the weekly opening hours, time zone and holiday exceptions for <SCHEDULE>.',
      'Is <SCHEDULE> open now? Show which opening rule or holiday exception applies.',
      "Find unpublished schedules and explain how to review them before publishing.",
      "Draft a rollback plan for publishing new hours for <SCHEDULE>.",
    ],
  },
  {
    id: 'wrapup', label: 'Wrap-up codes', topic: 'Review contact outcomes and reporting codes.',
    prompts: [
      "List wrap-up codes in display order.",
      "Show the default wrap-up codes and whether each is active.",
      "Identify similar wrap-up code names that may confuse agents.",
      "Draft a new outcome code for <REASON> and an agent-facing description.",
      "Explain how to assign a wrap-up code to a queue.",
      "Plan a migration from <OLD_CODE> to <NEW_CODE> that preserves historical reporting.",
    ],
  },
  {
    id: 'telnyx-conversations', label: 'Telnyx assistant conversations', topic: 'Explore conversation history, measured latency and topics.',
    prompts: [
      assistantPeriodTemplate.prompt,
      'Summarize the last ten conversations with <ASSISTANT> and show measured latency for each one.',
      'List the Telnyx conversations for <ASSISTANT> during <DATE_RANGE> with IDs and timestamps.',
      'Count conversations by channel for <ASSISTANT> during <DATE_RANGE>. Include all pages.',
      'Compare conversation volumes by deployed version of <ASSISTANT> during <DATE_RANGE>.',
      'Compare measured transcription, first LLM token and first audio times for <ASSISTANT> during <DATE_RANGE>.',
      'Find conversations with missing timing or topic evidence for <ASSISTANT> during <DATE_RANGE>. Explain the gaps.',
      'Summarize the dialogue in <CONVERSATION_ID> for <ASSISTANT> and identify the customer request and outcome.',
    ],
  },
  {id:'system-audit',label:'Audit and reconciliation',topic:'Inspect changes and evidence coverage.',prompts:auditPrompts.map(p=>p.text)},
  { id: 'reporting', label: 'Queue reports', topic: 'Visualize queue traffic and service levels.', prompts: queueReportTemplates.filter(t => featuredQueueReports.has(t.id)).map(t => t.prompt) },
];

export const MAX_FILES = 3;
export const MAX_FILE_BYTES = 24 * 1024;
export const TEXT_FILE_ACCEPT = '.txt,.md,.csv,.json,.log,.yaml,.yml';
export const isTextFilename = name => /\.(?:txt|md|csv|json|log|ya?ml)$/i.test(name);
