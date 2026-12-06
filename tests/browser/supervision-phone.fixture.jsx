import "./process-shim.js";
import React from "react";
import { createRoot } from "react-dom/client";
import InteractionPreviewAction from "../../components/contact-center/InteractionPreviewAction";
import { SupervisionModal } from "../../components/contact-center/SupervisionModal";
import { setVoiceLoginChoice } from "../../lib/telephony/endpoint-client";
window.fixture = { requests:[], setChoice:setVoiceLoginChoice };
window.fetch = async (url, options={}) => {
  fixture.requests.push({url:String(url),method:options.method||"GET"});
  return new Response(JSON.stringify(String(url).endsWith("/supervise")
    ? {ok:false,error:"Controlled test: phone is busy"} : {data:{id:"supervisor"}}),
    {status:String(url).endsWith("/supervise")?409:200, headers:{"Content-Type":"application/json"}});
};
setVoiceLoginChoice({kind:"none"});
const rows = [
  {id:"voice",channel:"voice",coreState:"active",agentCallControlId:"controlled-leg"},
  {id:"video",channel:"video",coreState:"active"},
  {id:"chat",channel:"chat",coreState:"active",conversationId:"chat"},
  {id:"details",channel:"voice",coreState:"closed"},
];
function Harness(){return <main>{rows.map(row=><div key={row.id}><span>{row.id}</span><InteractionPreviewAction interaction={row}/></div>)}
  {new URLSearchParams(location.search).has("dialog")&&<SupervisionModal open onOpenChange={()=>{}} call={rows[0]}/>}</main>;}
createRoot(document.getElementById("root")).render(<Harness/>);
