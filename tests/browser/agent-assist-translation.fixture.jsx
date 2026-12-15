import React, { useLayoutEffect, useState } from "react";
import WorkflowHistoryView from '../../components/contact-center/WorkflowHistoryView';
import {createRoot} from 'react-dom/client';
import {TranslationIndicator,TranscriptionBubble} from '../../components/contact-center/AgentAssistWorkflow';
import AgentAssistNodeEditor from '../../components/voice-flow/AgentAssistNodeEditor';
import AnswerNodeEditor from '../../components/voice-flow/AnswerNodeEditor';
import StreamingStartNodeEditor from '../../components/voice-flow/StreamingStartNodeEditor';
import {TooltipProvider} from '../../components/ui/tooltip';
const caller={id:'caller',track:'inbound',callControlId:'caller-leg',isFinal:true,transcript:'Hello, I need help changing my reservation.',translation:{text:'Dzień dobry, potrzebuję pomocy ze zmianą rezerwacji.',sourceLanguage:'en',targetLanguage:'pl'}};
const agent={id:'agent',track:'outbound',callControlId:'agent-leg',isFinal:true,transcript:'Chętnie pomogę zmienić rezerwację.',translation:{text:'I will gladly help change your reservation.',sourceLanguage:'pl',targetLanguage:'en'}};
function App(){
 const [mode,setMode]=useState('translation');const [auto,setAuto]=useState(false);
 const [config,setConfig]=useState({assist_type:'workflows',enable_translation:true,caller_language:'en'});
 const [stream,setStream]=useState({ai_streaming_provider:'telnyx-stt-deepgram-nova-3',telnyx_stt_model:'telnyx-stt-deepgram-nova-3',telnyx_stt_language:'pl',telnyx_stt_tracks:'both'});
 useLayoutEffect(() => { window.fixture={setMode,setAuto,setStream,setConfig,config}; }, [config]);
 return <TooltipProvider><main className="max-w-3xl mx-auto p-8 space-y-4">
 {mode==='history'?<WorkflowHistoryView interactionId="fixture"/>:mode==='translation'?<><TranslationIndicator sourceLanguage="en" targetLanguage="pl"/><TranscriptionBubble transcription={caller} translationConfig={{auto_send_response:auto}} interactionId="controlled"/><TranscriptionBubble transcription={agent} translationConfig={{auto_send_response:auto}} interactionId="controlled"/></>:mode==='assist'?<AgentAssistNodeEditor config={config} onChange={setConfig} experimentalFeaturesEnabled inheritedLanguage="es"/>:mode==='answer'?<AnswerNodeEditor config={stream} onChange={setStream}/>:<StreamingStartNodeEditor config={stream} onChange={setStream}/>}
 </main></TooltipProvider>;
}
window.requests=[];
window.fetch=async(url,options)=>{const body=options?.body?JSON.parse(options.body):null;window.requests.push({url,body});if(url.includes('/workflow/session'))return {ok:true,json:async()=>({session:{stages:[],transcriptions:[caller,agent]}})};
 if(url.includes('/stt/providers'))return {ok:true,json:async()=>({models:[{provider:'deepgram',model:'deepgram/nova-3',service_types:[{type:'streaming',languages:['en','pl']}]},{provider:'deepgram',model:'deepgram/flux-multi',service_types:[{type:'streaming',languages:['en','es','fr','de','hi','ru','pt','ja','it','nl','auto']}]}]})};
 if(url.includes('/translation-voices')){const language=new URL(url,location.origin).searchParams.get('language');return {ok:true,json:async()=>({voices:[{id:'Telnyx.Ultra.'+language,name:language+' Voice',language,provider:'Telnyx',model:'Ultra'},{id:'AWS.Polly.'+language,name:'Example voice',language,provider:'AWS',model:'Polly'}]})};}
 if(window.failNextTts&&url.includes('speak-translation')){window.failNextTts=false;return {ok:false,json:async()=>({error:'Controlled partial playback failure',retry:{...body.retry,nextChunk:1}})};}return {ok:true,json:async()=>({ok:true,workflows:[],categories:[],forms:[],webPages:[],providers:[],wsUrl:'ws://localhost:3001'})};};
createRoot(document.getElementById('root')).render(<App/>);
