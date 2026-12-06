import React from 'react';
import { createRoot } from 'react-dom/client';
import { TestWorkflow as LiveWorkflow } from '../../components/contact-center/AgentAssistWorkflow.jsx';
import WorkflowHistoryView, { TestWorkflow as HistoryWorkflow } from '../../components/contact-center/WorkflowHistoryView.jsx';
import AiConversationMessagesTab from '../../components/contact-center/AiConversationMessagesTab.jsx';
const call='v3:controlled-test-call';
const stages=[{id:'photos',name:'Photo documentation',items:[{id:'photo',type:'slot',slot_name:'photo_documentation',slot_type:'text',label:'Photo documentation'}]}];
const itemStatuses={photo:{status:'completed',value:'old timestamp · glasses · UUID'}};
const historyOnly = new URLSearchParams(window.location.search).has('historyOnly');
createRoot(document.getElementById('root')).render(historyOnly ? <WorkflowHistoryView interactionId="metadata-failure" /> : <main style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:24,padding:24}}>
  <section id="conversation"><h1>AI conversation</h1><AiConversationMessagesTab conversation={{id:'current',metadata:{call_control_id:call}}} enabled hasAiCallControlId useDemoApiKey /></section>
  <section id="live"><h1>Agent Desktop</h1><LiveWorkflow aiCallControlId={call} stages={stages} itemStatuses={itemStatuses} slotsFilled={{photo_documentation:'legacy ids'}} onCompleteItem={()=>{}} onSkipItem={()=>{}} /></section>
  <section id="history"><h1>Supervisor history</h1><HistoryWorkflow aiCallControlId={call} stages={stages} itemStatuses={itemStatuses} workflowName="Visual AI · Auto Claims" /></section>
</main>);
