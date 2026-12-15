import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {basename} from 'node:path';
import {build} from 'esbuild';
import puppeteer from 'puppeteer';
const require=createRequire(import.meta.url);
const hidden=['AgentAssist','AgentAssistWorkflow','AgentFormsView','AgentWebPagesView','TransportMcpSubmitControl','ChatInteractionDetail','EmailInteractionDetail','VideoInteractionDetail','CampaignDispositionSheet','AgentDashboard','AgentDataSources','CobrowseInteractionWorkspace','AiConversationSheet','MessagingInteractionActions','CobrowseAgentModal'];
const bundle=await build({entryPoints:['tests/voice-handoff-card-browser/entry.jsx'],outfile:'bundle.js',bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',banner:{js:'window.process={env:{NODE_ENV:"test"}};'},alias:{'@':process.cwd()},define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'fixtures',setup(b){
 b.onResolve({filter:/.*/},a=>{
  const name=a.path.split('/').at(-1).replace(/\.(jsx?|mjs)$/,'');
  if(hidden.includes(name)||['endpoint-client','status-stream-client','useChatInteractions','ToastNotify','auth-provider'].includes(name))return {path:name,namespace:'fixture'};
 });
 b.onLoad({filter:/.*/,namespace:'fixture'},a=>{
  let contents='';
  if(hidden.includes(a.path))contents=`export default function Hidden(){return null} export const ${a.path}=Hidden;`;
  if(a.path==='endpoint-client')contents='export const voiceFetch=(...args)=>fetch(...args);export const refreshVoiceEndpoints=async()=>{};export const subscribeVoiceEndpoints=listener=>{listener(null);return()=>{};};export const voiceEndpointRegistration=()=>null;';
  if(a.path==='status-stream-client')contents=`
   export const subscribeStatusStream=(event,listener)=>{
    if(event==='status_changed')window.sendStatus=status=>listener({status});
    return ()=>{};
   };
  `;
  if(a.path==='auth-provider')contents='export const useAuth=()=>({loaded:true,canScreen:()=>true,can:()=>true});';
  if(a.path==='ToastNotify')contents='export const notify=()=>{};';
  if(a.path==='useChatInteractions')contents=`
   import {useState} from 'react';
   const feed={interactions:[],refresh:()=>{},setDesktopVisible:()=>{},loading:false};
   export function useChatInteractions(){
    const [requestedInteractionId,request]=useState(null);
    window.requestInteraction=request;
    return {...feed,requestedInteractionId,clearRequestedInteraction:()=>request(null)};
   }
  `;
  return {contents,loader:'js'};
 });
 b.onResolve({filter:/^[^./]/},a=>{if(a.path.startsWith('@/'))return;try{return {path:require.resolve(a.path)};}catch{return;}});
}}]});
const assets = new Map(bundle.outputFiles.map(file => [basename(file.path), file.contents]));
const work={id:'work',work_item_id:'work',interaction_type:'voice',state:'connected',from_name:'Test Customer',from_number:'+123456',call_control_id:'customer-leg',queue_name:'Support',agent_username:'tester',assigned_at:new Date().toISOString()};
let assignment=null,interactions=[work],owner='web',version=1,progress=false;const commands=[];
const server=createServer(async(req,res)=>{
 if(req.url==='/bundle.js' || req.url==='/bundle.css'){
  res.setHeader('Content-Type',req.url==='/bundle.css'?'text/css':'application/javascript');
  return res.end(assets.get(req.url.slice(1)));
 }
 if(req.url.startsWith('/api/')){
  res.setHeader('Content-Type','application/json');
  if(req.url.includes('/device-handoff')){
   if(req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;commands.push(JSON.parse(raw));progress=true;}
   return res.end(JSON.stringify({active:true,ownerId:owner,currentEndpointId:'web',ownerVersion:String(version),ownerLabel:owner==='web'?'Computer':'iPhone',canTakeOver:owner!=='web'&&!progress,handoff:progress?{id:'move',state:'running',isTarget:true,channel:'voice',step:'await_answer'}:null}));
  }
  if(req.url.includes('/agent/campaigns/next'))return res.end(JSON.stringify({ok:true,assignment}));
  if(req.url.includes('/agent/interactions'))return res.end(JSON.stringify({ok:true,interactions}));
  if(req.url==='/api/auth/me')return res.end(JSON.stringify({user:{id:'agent',username:'tester'}}));
  return res.end(JSON.stringify({ok:true,user:{username:'tester',status:'Busy'}}));
 }
 res.end('<html><head><link rel="stylesheet" href="/bundle.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
// Hosted Linux CI runners do not expose Chrome's unprivileged user namespace sandbox.
const browser=await puppeteer.launch({
  headless:true,
  args: process.env.CI ? ["--no-sandbox", "--disable-setuid-sandbox"] : [],
});
try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
 page.on('console',m=>{if(m.type()==='error')console.error(m.text());});
 await page.goto(`http://127.0.0.1:${server.address().port}`);
 const card='[data-work-item-id="work"]';
 await page.waitForSelector(card);
 await page.evaluate(()=>{
  window.cardGaps=0;
  new MutationObserver(()=>{if(!document.querySelector('[data-work-item-id="work"]'))window.cardGaps++;}).observe(document.getElementById('root'),{childList:true,subtree:true});
 });
 // A stale ownership response must not turn a local hangup into a work-item tombstone.
 await page.evaluate(()=>window.localLegEnded());
 await new Promise(r=>setTimeout(r,400));
 assert.equal(await page.$eval(card,e=>e.dataset.workItemId),'work');
 assert.equal(await page.evaluate(()=>window.cardGaps),0);
 for(let move=0;move<3;move++){
  owner='phone';version++;progress=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('contact-center:acd-state')));
  await page.waitForFunction(()=>{const b=document.querySelector('[data-work-item-id="work"] button[aria-label="Take over call here"]');return b&&!b.disabled;});
  await page.click(`${card} button[aria-label="Take over call here"]`);
  await page.waitForFunction(()=>document.querySelector('[data-work-item-id="work"] button[aria-label="Take over call here"]')?.disabled);
  assert.equal(commands.at(-1).action,'take_over');assert.equal(commands.at(-1).expectedOwnerId,'phone');assert.equal(commands.at(-1).expectedVersion,String(version));
  owner='web';version++;progress=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('contact-center:acd-state')));
  await page.waitForFunction(()=>!document.querySelector('[data-work-item-id="work"] button[aria-label="Take over call here"]'));
  await page.evaluate(()=>window.localLegEnded());
 }
 assert.equal(await page.evaluate(()=>window.cardGaps),0,'The actual desktop card must remain present during every local disconnect');
 assert.equal(new Set(commands.map(c=>c.commandId)).size,3);
 // A real server-side completion still removes the card immediately on refresh.
 interactions=[];
 await page.evaluate(()=>window.dispatchEvent(new Event('contact-center:refresh-interactions')));
 await page.waitForFunction(()=>!document.querySelector('[data-work-item-id="work"]'));
 // Reload with two connected calls. Keep the saved call and dashboard until a new offer arrives.
 const second={...work,id:'second',work_item_id:'second',call_control_id:'leg-2'};
 interactions=[work,second];
 await page.evaluate(()=>{
  localStorage.setItem('agent-desktop.activeView','dashboard');
  localStorage.setItem('agent-desktop.selectedInteractionId','second');
 });
 await page.reload();
 const expectSelection=async(view,id)=>page.waitForFunction((view,id)=>
  document.querySelector('[data-view]')?.dataset.view===view &&
  localStorage.getItem('agent-desktop.selectedInteractionId')===id,{},view,id);
 const refresh=()=>page.evaluate(()=>window.dispatchEvent(new Event('contact-center:refresh-interactions')));
 await page.waitForSelector('[data-work-item-id="second"]');
 await expectSelection('dashboard','second');
 await page.evaluate(()=>window.requestInteraction('work'));
 await expectSelection('desktop','work');
 await page.click('[data-section-id="dashboard"]');
 await expectSelection('dashboard','work');
 const offer={...work,id:'offer',work_item_id:'offer',state:'ringing',call_control_id:'leg-3'};
 interactions=[...interactions,offer];
 await refresh();
 await expectSelection('desktop','offer');
 await page.evaluate(()=>window.sendStatus('Agent Not Answering'));
 await expectSelection('desktop','work');
 interactions=[...interactions,{...work,id:'fresh',work_item_id:'fresh',call_control_id:'leg-4'}];
 await refresh();
 await page.waitForSelector('[data-work-item-id="fresh"]');
 assert.equal(await page.$('[data-work-item-id="offer"]'),null,'Stale ringing data must stay suppressed');

 // A progressive deadline is display-only, and must update even without another assignment fetch.
 interactions=[];
 assignment={id:'preview',campaign_mode:'progressive',auto_dial_at:new Date(Date.now()+30000).toISOString()};
 await page.reload();
 const countdown='[data-testid="campaign-record"] summary';
 await page.waitForSelector(countdown);
 const initial=await page.$eval(countdown,node=>Number(node.textContent.match(/Auto dial in (\d+)s/)[1]));
 assert.ok(initial>0 && initial<=30);
 await page.waitForFunction((selector,initial)=>Number(document.querySelector(selector).textContent.match(/Auto dial in (\d+)s/)[1])<initial,{},countdown,initial);
 assert.deepEqual(errors,[]);
 console.log('PASS: actual AgentDesktop preserves card during stale ownership/local disconnect; card takeover, selection, status updates and progressive countdown verified.');
} finally {await browser.close();await new Promise(r=>server.close(r));}
