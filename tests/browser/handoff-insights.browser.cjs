const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),output=fs.mkdtempSync('/tmp/cc-handoff-insights-ui-');
(async()=>{
  await require('esbuild').build({entryPoints:[path.join(__dirname,'handoff-insights.fixture.jsx')],bundle:true,outfile:path.join(output,'app.js'),platform:'browser',jsx:'automatic',alias:{'@':root},define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'actual-components',setup(build){
    build.onLoad({filter:/components\/contact-center\/AgentAssistWorkflow\.jsx$/},({path:file})=>({contents:fs.readFileSync(file,'utf8')+'\nexport { AiSummaryPanel as TestSummaryPanel, WorkflowStagesCard as TestWorkflow };',loader:'jsx'}));
    build.onResolve({filter:/^@\/components\/i18n\/use-ui-text$/},args=>({path:args.path,namespace:'locale'}));
    build.onLoad({filter:/.*/,namespace:'locale'},()=>({contents:'const text=(s,p={})=>s.replace(/\\{(\\w+)\\}/g,(_,k)=>p[k]??k);text.locale="en";export const useUiText=()=>text;export const UiText=({children})=>children;'}));
  }}]});
  const cssDir=process.env.CC_TEST_CSS_DIR||path.join(root,'.next/static/css');
  const css=fs.readdirSync(cssDir).filter(n=>n.endsWith('.css')).map(n=>fs.readFileSync(path.join(cssDir,n),'utf8')).join('\n');
  const sentiment='```markdown\n## Sentiment Analysis\n\n**Overall Sentiment:** Neutral (5/10)\n\n**Sentiment Timeline:**\n1. **Start:** Calm.\n2. **End:** Transferred.\n\n**Agent Tips:**\n- Continue the case.\n```';
  let fail=false,empty=false;
  const context = {completed_stages:['Profile Collection'], slots:{call_outcome:{value:'Transfer to advisor'}}, notes:'x'.repeat(12000)};
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/api/contact-center/chat/test-chat/copilot'){
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({latest:null}));return;
    }
    if(req.url==='/api/contact-center/chat/test-chat/ai-context'){
      await new Promise(r=>setTimeout(r,350));
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({handoff:{summary:'**Goal:** Compare energy plans.',reason:'Requested a *sales* agent.'},insights:[
        {id:'sentiment',name:'Conversation insight',result:sentiment},
        {id:'context',name:'Conversation context',result:JSON.stringify(context)},
        {id:'array',name:'Queues',result:['Sales','Support']},
        {id:'mixed',name:'Notes',result:'**Notes:**\n\n```json\n{"cost":400}\n```'},
      ]}));return;
    }
    if(req.url.startsWith('/api/ai/conversations/test-conversation/conversations-insights')) {
      await new Promise(r=>setTimeout(r,350));res.writeHead(fail?502:200,{'Content-Type':'application/json'});
      res.end(JSON.stringify(fail?{ok:false}:{ok:true,insights:empty?[]:[{id:'entry',created_at:'2026-11-10T17:27:10Z',conversation_insights:[
        {insight_id:'sentiment',result:sentiment},{insight_id:'summary',result:'## Call Summary\n\n**Goal:** Collect evidence.'},
        {insight_id:'structured',result:JSON.stringify({slots:{case_number:'CLM-DEMO-001'}})},
      ]}]}));return;
    }
    if(req.url.startsWith('/api/ai/conversations/insight-groups')){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,insightNameById:{sentiment:'Sentiment Analysis',summary:'Call Summary',structured:'Structured data'}}));return;}
    res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':req.url==='/app.css'?'text/css':'text/html');
    res.end(req.url==='/app.js'?fs.readFileSync(path.join(output,'app.js')):req.url==='/app.css'?css:'<!doctype html><html class="dark"><head><link rel="stylesheet" href="/app.css"></head><body class="bg-background text-foreground"><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
  try {
    browser=await require('puppeteer').launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1600,height:1100});
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.waitForSelector('#insights [aria-busy="true"]');assert.ok(!(await page.$eval('#insights',e=>e.innerText)).includes('No insights'));
    await page.waitForFunction(()=>document.querySelectorAll('#insights strong').length>=2 && document.querySelectorAll('#desktop strong').length>=4);
    for(const section of ['desktop','insights']) {
      const result=await page.$eval('#'+section,e=>({text:e.innerText,headings:[...e.querySelectorAll('h2')].map(n=>n.textContent),lists:e.querySelectorAll('ol li').length}));
      assert.ok(!result.text.includes('**'));assert.ok(result.headings.includes('Sentiment Analysis'));assert.equal(result.lists,2);
    }
    assert.equal(await page.$$eval('#desktop pre,#desktop code',n=>n.length),0);
    assert.ok((await page.$eval('#insights',e=>e.innerText)).includes('CLM-DEMO-001'),'Structured JSON remains visible');
    assert.equal(await page.$$eval('#workflow [title="Jump to transcript"]',n=>n.length),0);
    for(const value of ['CLM-DEMO-001','Customer requested human support.','Alex']) {
      const plain=await page.evaluate(value=>{const el=[...document.querySelectorAll('#workflow span')].find(e=>e.textContent===value);el?.click();return !!el&&!el.closest('a,button');},value);assert.ok(plain);
    }
    assert.deepEqual(await page.evaluate(()=>window.jumpEvents),[]);
    await page.click('#chat [role="tab"][id$="-trigger-insights"]');
    await page.waitForSelector('#chat [role="status"]');
    assert.ok(!(await page.$eval('#chat',e=>e.innerText)).includes('This conversation started directly'));
    await page.waitForSelector('#chat article pre code .token[style*="color"]');
    assert.deepEqual(await page.$$eval('#chat article h2',nodes=>nodes.map(n=>n.textContent)),['Sentiment Analysis']);
    assert.equal(await page.$$eval('#chat article ol li',nodes=>nodes.length),2);
    assert.equal(await page.$$eval('#chat article ul li',nodes=>nodes.length),1);
    assert.ok(await page.$('#chat strong') && await page.$('#chat em'));
    assert.ok(!(await page.$eval('#chat',e=>e.innerText)).includes('**'));
    const chatArticles=await page.$$('#chat article');
    assert.equal(await chatArticles[1].$eval('pre code',e=>e.textContent),JSON.stringify(context,null,2));
    assert.equal(await chatArticles[2].$eval('pre code',e=>e.textContent),JSON.stringify(['Sales','Support'],null,2));
    assert.ok(await chatArticles[3].$('strong') && await chatArticles[3].$('pre code .token[style*="color"]'));
    await browser.defaultBrowserContext().setPermission(new URL(page.url()).origin,
      {permission:{name:'clipboard-read'},state:'granted'},{permission:{name:'clipboard-write'},state:'granted'});
    await (await chatArticles[1].$('button[aria-label="Copy"]')).click();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),JSON.stringify(context,null,2));
    await page.click('#add-utterance');await page.waitForSelector('#workflow button[title="Jump to transcript"]');
    assert.equal(await page.$$eval('#workflow button[title="Jump to transcript"]',n=>n.length),1);
    await page.click('#workflow button[title="Jump to transcript"]');assert.deepEqual(await page.evaluate(()=>window.jumpEvents),['My name is Alex']);
    await page.click('#remove-utterance');await page.waitForFunction(()=>!document.querySelector('#workflow button[title="Jump to transcript"]'));
    await page.screenshot({path:path.join(output,'dark.png'),fullPage:true});
    await page.evaluate(()=>document.documentElement.classList.remove('dark'));await page.screenshot({path:path.join(output,'light.png'),fullPage:true});
    fail=true;await page.reload();await page.waitForSelector('#insights [role="alert"]');assert.ok(!(await page.$eval('#insights',e=>e.innerText)).includes('No insights'));
    fail=false;await page.click('#insights [role="alert"] button');await page.waitForFunction(()=>document.querySelector('#insights strong'));
    empty=true;await page.reload();await page.waitForFunction(()=>document.querySelector('#insights').innerText.includes('No insights'));
    assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,output,checks:['plain-handoff-values','validated-transcript-icon','desktop-markdown','insights-markdown','structured-json','loading-error-empty-retry','dark-light']}));
  } finally {await browser?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1});
