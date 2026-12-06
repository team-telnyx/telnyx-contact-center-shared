// Mount the actual transcript scheduler and hooks with a controlled HTTP boundary.
const { buildSync } = require("esbuild");
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const puppeteer = require("puppeteer");
const source = readFileSync("components/contact-center/AgentAssistWorkflow.jsx", "utf8");
const scheduler = source.slice(
  source.indexOf("  const drainAnalysisQueue ="),
  source.indexOf("  // Find the current slot that needs filling"),
);
assert(scheduler.includes("intentSignal("));
const entry = `
import React,{useRef,useCallback,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {intentSignal} from './lib/agent-assist/linked-intent.mjs';
import {contextForFinal} from './lib/agent-assist/turn-context.mjs';
const session={id:'s',adaptive_assist:true,intent_item_id:'g'};
const interactionId='this',assistConfig={auto_detect_completion:true};
const state={activeInteractionId:interactionId,session,itemStatuses:{}};
const useWorkflowStore={getState:()=>state};
const batches=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let unblock;
const analyzeTranscriptBatch=async rows=>{
 batches.push(rows);
 if(rows[0].transcriptionId==='slow' && !rows[0].intentOnly) await new Promise(r=>unblock=r);
};
function Hooks({transcriptions}){
 const transcriptionsRef=useRef(transcriptions);
 transcriptionsRef.current=transcriptions;
 const pendingAnalysisTimersRef=useRef(new Map()),analysisQueueRef=useRef(new Map()),analysisDrainRunningRef=useRef(false),analysisDrainTimerRef=useRef(null);
 const analyzedTranscriptionIdsRef=useRef(new Map()),intentSignalRef=useRef(null);
 ${scheduler}
 return null;
}
const root=createRoot(document.getElementById('app'));
const render=(...transcriptions)=>flushSync(()=>root.render(React.createElement(Hooks,{transcriptions})));
const reply=(id,text)=>({id,track:'inbound',transcript:text,isFinal:true,speechFinal:true,timestamp:200});
const goal={intent:'Cancel',intentSourceText:'I want to cancel.'};
window.check=async()=>{
 const a=reply('a',goal.intentSourceText);
 render(a);
 await delay(90);
 render({...a,...goal});
 await delay(90);
 render({...a,...goal});
 await delay(70);
 const slow=reply('slow',goal.intentSourceText);
 render(a,slow);
 await delay(90);
 render(a,{...slow,...goal});
 render(a,{...slow,...goal},reply('later','Wait.'));
 await delay(60);
 unblock();await delay(100);
 const q1={...reply('q1','What is the unit count?'),track:'outbound',timestamp:300};
 const q2={...reply('q2','Was that approved?'),track:'outbound',timestamp:500};
 const paired={...reply('pair','17. Yes.'),firstObservedAt:400,timestamp:600};
 render(q1,q2,paired);
 await delay(120);
 const guarded=reply('guarded',goal.intentSourceText);
 render({...guarded,...goal});
 state.itemStatuses.g={status:"suggested",extracted_value:"Cancel"};
 await delay(90);
 root.unmount();
 return batches.flat();
};
`;
(async () => {
  const { outputFiles } = buildSync({
    stdin: { contents: entry, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    await page.setContent('<div id="app"></div>');
    await page.addScriptTag({ content: outputFiles[0].text });
    const turns = await page.evaluate(() => window.check());
    assert.deepEqual(
      turns.filter((t) => t.intentOnly).map((t) => t.transcriptionId),
      ["a"],
    );
    assert.deepEqual(
      turns.slice(0, 2).map((t) => !!t.intentOnly),
      [false, true],
    );
    const pair = turns.find((t) => t.transcriptionId === "pair");
    assert.equal(pair.recentContext.at(-1).id, "q1");
    assert.equal(pair.intervening.id, "q2");
    assert.equal(turns.filter((t) => t.transcriptionId === "guarded").length, 1);
    console.log(
      "Passed late classification, deduplication, stale result, pending review and delayed question context.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
