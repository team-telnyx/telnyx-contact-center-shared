import "./process-shim.js";
import React, { useLayoutEffect, useState } from "react";
import { createRoot } from 'react-dom/client';
import { TelephonyProvider, useTelnyx } from '../../components/telephony-provider';
import CompactPhonePicker from '../../components/telephony/CompactPhonePicker';
import { setVoiceLoginChoice, refreshVoiceEndpoints, voiceLoginChoice } from '../../lib/telephony/endpoint-client';
import { preparedWebRtcCalls } from '../../lib/telephony/webrtc-takeover-client';

const oldPhone = { id:'old', kind:'web', reachable:true };
window.fixture = { generation:'4', endpointId:'old', choice:{kind:'none'}, onCall:false, failSdk:false, failCommit:false,
  lostCommit:false, requests:[], sdks:[], notices:[], warmups:[], preparations:[], refresh:refreshVoiceEndpoints };
const f = window.fixture;
f.renew = new URLSearchParams(location.search).has('renew');
if (f.renew) f.choice = {kind:'webrtc',station_id:'station'};
const station = () => ({ id:'station', name:'My WebRTC', kind:'webrtc', busy:f.choice.kind==='none',
  can_take_over:f.choice.kind==='none'&&!f.onCall, work_state:f.onCall?'on_call':null, lease_generation:'lease', occupant_name:'Same user' });
const snapshot = () => ({ endpointId:f.endpointId, generation:f.generation, choice:f.choice, endpoints:[oldPhone,{id:'new',kind:'web',reachable:true}], handoffs:[] });
const json = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
window.fetch = async (url,options={}) => {
  const path = String(url), method=options.method||'GET'; f.requests.push({path,method});
  if(path==='/api/user/profile')return json({data:{voice_enabled:true}});
  if(path==='/api/telephony/stations')return json({choice:f.choice,stations:[station()],canVoice:true});
  if(path==='/api/contact-center/agent/voice-endpoints')return json({...snapshot(),...(method==='POST'?{registration:{id:'old',token:crypto.randomUUID()}}:{})});
  if(path==='/api/voice/token'){if(f.renew){f.renew=false;return json({code:'VOICE_ENDPOINT_REVOKED'},403);}return json({token:'renewed'});}
  if(path==='/api/contact-center/agent/session')return json({ok:true});
  if(path==='/api/telephony/stations/takeover') {
    if(method==='POST')return json({registration:{id:'new',token:'new.secret'},loginToken:'test-jwt'});
    if(method==='PUT') {
      if(f.failCommit)return json({error:'Finish the voice/video interaction and wrap-up before taking over this phone.'},409);
      f.choice={kind:'webrtc',station_id:'station'};f.endpointId='new';f.generation='5';
      f.sdks.at(-1).emit('telnyx.notification',{type:'callUpdate',call:{id:'early-call',state:'ringing'}});
      if(f.lostCommit)throw new TypeError('Network response lost');
      return json({...snapshot(),registration:{id:'new',token:'new.secret'}});
    }
    return json(f.endpointId==='new'?{committed:true,...snapshot(),registration:{id:'new',token:'new.secret'}}:{cancelled:true});
  }
  throw new Error(`Unexpected request ${method} ${path}`);
};
setVoiceLoginChoice(f.choice);
function Harness() {
  const [busy,setBusy]=useState(false), phone=useTelnyx();
  useLayoutEffect(() => { f.phone=phone;f.choiceNow=voiceLoginChoice; });
  useLayoutEffect(() => { f.earlyCalls=()=>preparedWebRtcCalls(phone.client); });
  return <main className="mx-auto flex h-[700px] max-w-2xl flex-col gap-4 p-6">
    <input aria-label="Unsaved work" defaultValue="Keep this draft"/><output data-testid="status">{phone.status}</output>
    <CompactPhonePicker busy={busy} setBusy={setBusy} onChoose={phone.changePhone} onCancel={()=>{}} />
  </main>;
}
const root = createRoot(document.getElementById('root'));
f.unmount = () => root.unmount();
root.render(<TelephonyProvider><Harness/></TelephonyProvider>);
