import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TestSummaryPanel, TestWorkflow } from '../../components/contact-center/AgentAssistWorkflow.jsx';
import AiConversationInsightsTab from '../../components/contact-center/AiConversationInsightsTab.jsx';
import ChatContextPanel from '../../components/contact-center/ChatContextPanel.jsx';

const sentiment = '```markdown\n## Sentiment Analysis\n\n**Overall Sentiment:** Neutral (5/10)\n\n**Sentiment Timeline:**\n1. **Start:** Calm and businesslike.\n2. **End:** Transferred to an agent.\n\n**Agent Tips:**\n- Ask about the missing photographs.\n- Continue the existing case.\n```';
const summary = '## Call Summary\n\n**Customer Goal:** Continue the vehicle claim.\n\n- Keep the supplied evidence.\n- Collect missing details.';
const stages = [{id:'handoff',name:'Handoff and documentation',items:[
  {id:'case',type:'slot',slot_name:'case_number',slot_type:'text',label:'Case number'},
  {id:'reason',type:'slot',slot_name:'transfer_reason',slot_type:'text',label:'Transfer reason'},
  {id:'name',type:'slot',slot_name:'customer_name',slot_type:'text',label:'Customer name'},
]}];
const itemStatuses = {
  case:{status:'completed',value:'CLM-DEMO-001',source_transcript:'client_state.workflow_data'},
  reason:{status:'completed',value:'Customer requested human support.',source_transcript:'Provided by AI Assistant'},
  name:{status:'completed',value:'Alex',source_transcript:'My name is Alex'},
};
window.jumpEvents=[];
function Fixture() {
  const [transcriptions,setTranscriptions]=useState([]);
  return <main style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 520px',gap:24,padding:24}}>
    <section id="desktop" className="min-w-0 space-y-4">
      <TestSummaryPanel summary={summary} sentiment={sentiment}/>
      <div id="workflow"><TestWorkflow stages={stages} itemStatuses={itemStatuses} transcriptions={transcriptions}
        onCompleteItem={()=>{}} onSkipItem={()=>{}} onJumpToUtterance={value=>window.jumpEvents.push(value)}/></div>
      <button id="add-utterance" onClick={()=>setTranscriptions([{id:'real-utterance',transcript:'My name is Alex',isFinal:true}])}>Add matching utterance</button>
      <button id="remove-utterance" onClick={()=>setTranscriptions([])}>Remove utterance</button>
    </section>
    <section id="insights"><AiConversationInsightsTab conversation={{id:'test-conversation'}} enabled useDemoApiKey /></section>
    <section id="chat" className="min-w-0" style={{width:420,height:640}}><ChatContextPanel workItemId="test-chat" /></section>
  </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
