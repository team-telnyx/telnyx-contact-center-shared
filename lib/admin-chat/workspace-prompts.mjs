export const helpPrompts = {
  id:'help', label:'Contact Center help',topic:'Find an answer in the product manual.',prompts:[
    'What happens when I select Away while handling a call?',
    'How do I activate myself in a queue?',
    'How can I transfer a call to another agent?',
    'How do I resume a caller I placed on hold?',
    'What should I do after an answered call ends?',
    'Where can I see my published schedule?',
    'How do I select a microphone for the softphone?',
    'Which tools am I allowed to use in this workspace?',
  ],
};
export const personalPrompts = {
  id:'personal',label:'My performance',topic:'Review your own interactions and published schedule.',prompts:[
    'How many interactions have I answered today?',
    'Break down my offers this week by channel.',
    'What was my average handling time yesterday?',
    'When is my next scheduled activity today?',
    'Show my published shifts for tomorrow.',
    'Which breaks are on my schedule today?',
    'Summarize my calendar for the next seven days.',
  ],
};
export const monitoringPrompts = {
  id:'monitoring',label:'Live queues',topic:'Monitor current queue demand and staffing.',prompts:[
    'How many calls are waiting, offered and active in each of my queues right now?',
    'Which queue and channel have the longest wait right now?',
    'Show current waiting email, SMS and WhatsApp work by queue.',
    'For a queue with waiting work, compare assigned, active and currently serving agents.',
  ],
};

export const agentGroups = [
  {
    id: 'my-calls', label: 'My calls and offers', permission: 'agent:self',
    topic: 'Find individual calls and routing attempts.',
    prompts: [
      'List the last five inbound calls I answered during <DATE_RANGE>, with the time and queue.',
      'Show my outbound phone calls today and the measured connected time for each.',
      'Which of my call segments ended in a transfer yesterday?',
      'Show the voice offers I missed during <DATE_RANGE>, newest first.',
      'Which routing offers did I explicitly decline this week? Include their channels.',
    ],
  },
  {
    id: 'personal', label: 'My performance', permission: 'agent:self',
    topic: 'Review your own volumes, outcomes and handling times.',
    prompts: [
      'How many distinct interactions did I answer by channel during <DATE_RANGE>?',
      'How many of my offers were accepted, missed, declined, cancelled or still pending today?',
      'What was my average connected time on voice calls yesterday? Include the number of measured segments.',
      'Show my average after-call work and total handling time this week, with the sample size for each.',
      'Compare how many calls I answered today with the same period yesterday.',
    ],
  },
  {
    id: 'my-wfm', label: 'My WFM schedule', permission: 'workforce:self',
    topic: 'Find your published shifts, breaks and activities.',
    prompts: [
      'When does my next published shift start and end in the next seven days?',
      'List my scheduled breaks and meals today in local time.',
      'Which days have no published shift for me in the next seven days?',
      'Show my planned on-queue periods for tomorrow.',
      'How much paid activity time is scheduled for me during <DATE_RANGE>?',
    ],
  },
];

export const adherencePrompt = 'How closely did I follow my published schedule during <DATE_RANGE>? Show observed, unknown and unmapped time.';
export const assistantAnalyticsPrompts = {
  id:'assistant-analytics',label:'Assistant analytics',topic:'Review aggregate conversation and handoff evidence.',
  prompts:[
    'For <ASSISTANT> during <DATE_RANGE>, report conversation volume, mean and p95 latency and frequent topics.',
    'For <ASSISTANT> during <DATE_RANGE>, compare voice transfer attempts, queue entries and confirmed human answers.',
    'For <ASSISTANT> during <DATE_RANGE>, show widget handoff requests, admissions, first human replies and mean wait.',
  ],
};

export const reportExportPrompts = {
  id:'report-exports', label:'Report exports', topic:'Prepare a briefing from reporting data.',
  prompts:[
    'Prepare a PowerPoint briefing on phone arrivals, answered and abandoned visits for <QUEUES> during <DATE_RANGE>, with a chart and the exact counts.',
    'Prepare a Word report on service levels for <QUEUES> during <DATE_RANGE>. Include measured outcomes and coverage.',
    'Export the chart from the last report as a PNG.',
  ],
};
