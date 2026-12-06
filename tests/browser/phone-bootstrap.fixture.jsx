import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import ProvisioningCard from '../../components/admin/PolycomProvisioningCard';
window.fixture={requests:[],download:null,enrolled:false,fail:false,pending:true};
window.fetch=async(url,options={})=>{
  const operation=options.body?JSON.parse(options.body).operation:null;
  fixture.requests.push({url,operation});
  if(!operation && fixture.pending)await new Promise(resolve=>{fixture.release=()=>{fixture.pending=false;resolve();};});
  if(fixture.fail)return Response.json({error:'Controlled API failure'},{status:503});
  if(operation==='bootstrap'){fixture.enrolled=true;return new Response('fixture-only-provisioning-credential');}
  return Response.json(operation?{ok:true,verified:operation==='verify'}:{enrolled:fixture.enrolled});
};
URL.createObjectURL=blob=>{blob.text().then(text=>fixture.download=text);return 'blob:fixture';};
URL.revokeObjectURL=()=>{};
HTMLAnchorElement.prototype.click=function(){fixture.filename=this.download;};
function App(){
  const [phone,setPhone]=useState({id:'legacy',mac:'000000000001',vendor:'yealink',model:'T46U',provisioning_state:'provisioned'});
  useEffect(()=>{
    fixture.setPhone=phone=>{fixture.enrolled=false;fixture.requests=[];setPhone({...phone,id:`${phone.vendor}-${phone.model}`,mac:'000000000001'});};
    return ()=>{delete fixture.setPhone;};
  },[]);
  return <ProvisioningCard key={phone.id} phone={phone}/>;
}
createRoot(document.getElementById('root')).render(<App/>);
