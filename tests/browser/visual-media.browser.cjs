const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),output=fs.mkdtempSync('/tmp/cc-visual-ui-');
(async()=>{
  await require('esbuild').build({entryPoints:[path.join(__dirname,'visual-media.fixture.jsx')],bundle:true,outfile:path.join(output,'app.js'),platform:'browser',jsx:'automatic',alias:{'@':root},define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'test-components',setup(build){
    build.onLoad({filter:/components\/contact-center\/(AgentAssistWorkflow|WorkflowHistoryView)\.jsx$/},({path:file})=>({contents:fs.readFileSync(file,'utf8')+'\nexport { '+(file.endsWith('WorkflowHistoryView.jsx')?'WorkflowStagesCardReadOnly':'WorkflowStagesCard')+' as TestWorkflow };',loader:'jsx'}));
    build.onResolve({filter:/^@\/components\/i18n\/use-ui-text$/},args=>({path:args.path,namespace:'locale'}));
    build.onLoad({filter:/.*/,namespace:'locale'},()=>({contents:'const text=(s,p={})=>s.replace(/\\{(\\w+)\\}/g,(_,k)=>p[k]??k);text.locale="en";export const useUiText=()=>text;export const UiText=({children})=>children;'}));
  }}]});
  const cssDir=path.join(root,'.next/static/css'),css=fs.readdirSync(cssDir).filter(n=>n.endsWith('.css')).map(n=>fs.readFileSync(path.join(cssDir,n),'utf8')).join('\n');
  const photo=await require('sharp')({create:{width:800,height:600,channels:3,background:'#00aa88'}}).jpeg().toBuffer();
  const images=Array.from({length:5},(_,n)=>({id:`00000000-0000-4000-8000-00000000000${n}`,conversationId:n<2?'current':'earlier',inConversation:n<2,capturedAt:`2026-11-10T10:31:4${n}Z`,source:n%2?'iphone':'glasses',byteLength:photo.length}));
  let failMedia=false,delayMedia=400,metadataMode='http-error';
  const server=http.createServer(async(req,res)=>{
    if(req.url.startsWith('/api/agent-assist/workflow/session')) {
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({session:{workflow_name:'Preserved workflow',stages:[{id:'case',name:'Case details',items:[{id:'case-number',type:'slot',label:'Case number',slot_name:'case_number',status:{status:'completed',value:'CLM-123'}}]}],
        transcriptions:[{id:'utterance-1',track:'inbound',transcript:'Keep this transcript.',isFinal:true,timestamp:'2026-11-10T10:31:39Z'}],suggestions:[],status:'completed',totalItems:1,completedItems:1,completionPercentage:100}}));return;
    }
    if(req.url.startsWith('/api/contact-center/interactions/')) {
      res.writeHead(metadataMode==='http-error'?503:200,{'Content-Type':'application/json'});res.end('invalid-json');return;
    }
    if(req.url.startsWith('/api/contact-center/visual-media')){
      await new Promise(r=>setTimeout(r,delayMedia));
      if(failMedia){res.writeHead(502,{'Content-Type':'application/json'});res.end('{}');return;}
      if(req.url.includes('attachmentId')){res.writeHead(200,{'Content-Type':'image/jpeg'});res.end(photo);return;}
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,conversationId:'current',images}));return;
    }
    if(req.url.startsWith('/api/ai/conversations')){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,messages:[{id:'reply',role:'assistant',text:'I can see the supplied photo.',sent_at:'2026-11-10T10:31:45Z'},{id:'request',role:'user',text:JSON.stringify([{type:'text',text:'Please check this damage.'},{type:'text',text:'Analyze the supplied photo.'}]),sent_at:'2026-11-10T10:31:39Z'}]}));return;}
    res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':req.url==='/app.css'?'text/css':'text/html');
    res.end(req.url==='/app.js'?fs.readFileSync(path.join(output,'app.js')):req.url==='/app.css'?css:'<!doctype html><html class="dark"><head><link rel="stylesheet" href="/app.css"></head><body class="bg-background text-foreground"><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
  try{
    browser=await require('puppeteer').launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1600,height:1100});
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.waitForSelector('[aria-label="Loading photos"]');
    assert.ok(!(await page.$eval('body',e=>e.innerText)).includes('No archived photos'));
    await page.waitForFunction(()=>document.querySelectorAll('#history [data-attachment-card="image"]').length===5 && document.querySelectorAll('#live [data-attachment-card="image"]').length===5 && document.querySelectorAll('#conversation [data-attachment-card="image"]').length===2);
    assert.equal(await page.$$eval('#live [data-attachment-card="image"]',n=>n.length),5);
    assert.equal(await page.$$eval('#conversation [data-attachment-card="image"]',n=>n.length),2);
    const text=await page.$eval('#conversation',e=>e.innerText);assert.match(text,/Please check this damage/);assert.ok(!text.includes('"type":"text"'));assert.match(text,/Original message data/);
    for(const section of ['live','history']){const t=await page.$eval('#'+section,e=>e.innerText);assert.match(t,/This conversation · 2/);assert.match(t,/Earlier case photos · 3/);assert.ok(!t.includes('old timestamp'));}
    await page.waitForFunction(()=>[...document.querySelectorAll('[data-attachment-card="image"] img')].every(i=>i.complete&&i.naturalWidth>0));
    await page.screenshot({path:path.join(output,'dark.png'),fullPage:true});
    await page.click('#history button[aria-label="Preview Photo 1.jpg"]');await page.waitForSelector('[role="dialog"] img');
    assert.match(await page.$eval('[role="dialog"] img',e=>e.src),/variant=original/);
    await page.waitForFunction(()=>document.querySelector('[role="dialog"] img')?.naturalWidth===800);
    await page.screenshot({path:path.join(output,'preview.png'),fullPage:true});await page.keyboard.press('Escape');
    await page.evaluate(()=>document.documentElement.classList.remove('dark'));await page.screenshot({path:path.join(output,'light.png'),fullPage:true});
    failMedia=true;delayMedia=0;await page.reload();await page.waitForSelector('#history [role="alert"]');
    assert.ok(!(await page.$eval('#history',e=>e.innerText)).includes('No archived photos'));
    failMedia=false;await page.click('#history [role="alert"] button');await page.waitForFunction(()=>document.querySelectorAll('#history [data-attachment-card="image"]').length===5);
    for (const mode of ['http-error','invalid-json']) {
      metadataMode=mode;await page.goto('http://127.0.0.1:'+server.address().port+'/?historyOnly=1');
      await page.waitForFunction(()=>document.body.innerText.includes('Keep this transcript.'));
      const history=await page.$eval('body',e=>e.innerText);assert.match(history,/Preserved workflow/);assert.match(history,/CLM-123/);
      assert.ok(!history.includes('No workflow data available'));
    }
    assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,output,checks:['typed-content','current-vs-earlier','live-and-history','original-modal','loading','error-retry','metadata-failure-preserves-history','dark-light']}));
  }finally{await browser?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1});
