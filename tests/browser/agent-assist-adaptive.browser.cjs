// Run from the repository root. Only presentational wrappers, stores and the
// remote fallback are fixtures. The actual card, hooks and template path run
// in Chrome with networking disabled.
const assert = require("node:assert/strict");
const fs = require("fs"),
  puppeteer = require("puppeteer"),
  esbuild = require("esbuild");
function render(base, adaptive) {
  const src = fs.readFileSync(base + "/components/contact-center/AgentAssistWorkflow.jsx", "utf8");
  const jsx = `
import React,{useState,useRef,useEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {isReadBackItem} from '${base}/lib/agent-assist/readback.mjs'
import {resolveSuggestedResponseTarget as resolve,isItemStillRelevantInStage} from '${base}/lib/agent-assist/suggestion-target-resolver.mjs'
import {upsertSuggestionByTarget} from '${base}/lib/agent-assist/suggestion-dedup.mjs'
import {resolveFastSuggestionTemplate} from '${base}/lib/agent-assist/suggestion-templates.mjs'
const Card='div', CardContent='div',CardHeader='div',CardTitle='div',ScrollArea='div',Badge='div',Sparkles=()=>null,Loader2=Sparkles,Bot=Sparkles,CheckCheck=Sparkles,CheckCircle=Sparkles,ChevronRight=Sparkles,Copy=Sparkles
let s={session:{id:'one',adaptive_assist:${adaptive}},itemStatuses:{},slotsFilled:{},transcriptions:[]};
const useWorkflowStore=f=>f(s),useActiveCallStore=useWorkflowStore;useWorkflowStore.getState=()=>s;
const useUiText=()=>(s,x)=>s.replace("{value0}",x?.value0||""),transcriptSpeakerLabel=t=>t;
let calls=[],slow=false;const pause=n=>new Promise(r=>setTimeout(r,n));
const fetch=async (url,o)=>{const data=JSON.parse(o.body);calls.push(data.itemId);await pause(slow&&data.itemId==='A'?150:15);return {ok:true,json:async()=>({ok:true,suggestion:data.itemLabel,model:'template'})}};
${src.slice(src.indexOf("async function generateSuggestion("), src.indexOf("/**\n * Progress Bar with stage indicators"))}
const root=createRoot(document.body.appendChild(document.createElement('main'))),A={type:'slot',id:'A',label:'Which quantity?',slot_name:'x'},B={type:'slot',id:'B',label:'Which color?',slot_name:'y'};
window.step=async function(mode,which,n=0){
const completed=which==='done';const stage={id:'g',name:'Details',items:mode==='reopen'?[A]:[A,B]};
s={...s,stages:[stage],slotsFilled:completed?{x:6}:{},itemStatuses:{A:{status:completed?'completed':'pending'},B:{status:'pending'}}};
const entry=which==='A'?A:B;
slow=mode==='race';const target=mode==='reopen'?resolve({...s}):{stage,item:entry,targetMode:slow?'collect_prerequisite':'collect_missing_slot',itemStatus:s.itemStatuses[which]};
let start=performance.now();root.render(<SuggestedResponseCard key={mode+'_'+n} currentSlot={target} isAiAssisted={false}/>);
const now=()=>document.querySelector('main').innerText;
const matches=()=>completed?now().includes('All items completed'):now().includes(entry.label+'\\nCurrent');
do{await new Promise(requestAnimationFrame)}while(!matches()&&performance.now()-start<(slow&&which==='A'?25:200));
if(slow&&which==='B')await pause(180);return {mode,step:which,target:target?.item?.id||null,calls:calls.length,text:now(),ms:performance.now()-start,ok:matches()};
};`;
  return esbuild.buildSync({
    stdin: { contents: jsx, loader: "jsx", resolveDir: __dirname },
    bundle: true,
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
  }).outputFiles[0].text;
}
(async () => {
  const b = await puppeteer.launch({ headless: true, args: ["--disable-background-networking"] });
  try {
    const base = process.cwd(),
      adaptive = true;
    const p = await b.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.setOfflineMode(true);
    await p.addScriptTag({ content: render(base, adaptive) });
    const a = [];
    for (const mode of ["reopen", "switch", "race"])
      for (const st of ["A", mode === "reopen" ? "done" : "B", ...(mode === "race" ? [] : ["A"])])
        a.push(await p.evaluate((m, s) => window.step(m, s), mode, st));
    for (let i = 0; i < 40; i++) a.push(await p.evaluate((i) => window.step("time", i % 2 ? "B" : "A", i), i));
    assert.deepEqual(errors, []);
    assert.ok(
      a.filter((x) => x.mode !== "race" || x.step === "B").every((x) => x.ok),
      JSON.stringify(a.filter((x) => !x.ok)),
    );
    assert.equal(a.at(-1).calls, 2, "only the two remote race requests should use fetch");
    assert.match(a[2].text, /Which quantity\?/);
    assert.match(a[5].text, /Which quantity\?\nCurrent/);
    assert.doesNotMatch(a[7].text, /Which quantity\?/);
    const ms = a
      .filter((x) => x.mode === "time")
      .map((x) => x.ms)
      .sort((a, b) => a - b);
    console.log("Adaptive guide passed reopen, return, out-of-order and local renders. p95 ms", ms[37]);
    await p.close();
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
