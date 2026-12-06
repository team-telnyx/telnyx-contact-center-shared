import React from 'react';
import {createRoot} from 'react-dom/client';
import DesktopPhoneSetup from '../../components/telephony/DesktopPhoneSetup';

const phones=[
  {candidateId:'yealink',vendor:'yealink',model:'T22P',ip:'192.168.50.40',mac:'001565000001'},
  {candidateId:'audio440',vendor:'audiocodes',model:'440HD',ip:'192.168.50.27',mac:'00908f000002'},
  {candidateId:'poly',vendor:'polycom',model:'VVX 300',ip:'192.168.50.121',mac:'0004f2000001'},
  // Cached authentication from development must not grant provisioning here.
  {candidateId:'audio420',vendor:'audiocodes',model:'420HD',ip:'192.168.50.138',mac:'00908f000001',authenticated:true},
];
window.fixture={phones,calls:[],needsPassword:false,configureError:'',completed:0};
const nearby=()=>({phones:window.fixture.phones,scannedAt:new Date().toISOString()});
window.contactCenterDesktop={
  nearby:async()=>nearby(),discover:async()=>nearby(),onSetupProgress:()=>()=>{},
  authenticate:async(id,password)=>{window.fixture.calls.push('authenticate');return window.fixture.needsPassword&&!password?{needsPassword:true}:{phone:{...phones.find(p=>p.candidateId===id),authenticated:true}};},
  configure:async()=>{window.fixture.calls.push('configure');if(window.fixture.configureError)throw Error(window.fixture.configureError);return {ok:true,extension:'1001'};},
  verify:async()=>{window.fixture.calls.push('verify');return {ok:true};},
};
createRoot(document.getElementById('root')).render(<main className="mx-auto flex h-[92vh] w-full max-w-3xl flex-col rounded-2xl border bg-background p-6 text-foreground" style={{fontFamily:'Arial, sans-serif'}}>
  <h1 className="mb-2 text-xl font-semibold">Change phone</h1><p className="mb-5 text-sm text-muted-foreground">Choose the phone you want to use for this session.</p>
  <DesktopPhoneSetup onClose={()=>{}} onComplete={()=>window.fixture.completed++}/>
</main>);
