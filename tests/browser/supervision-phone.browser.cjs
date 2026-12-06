const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),req=require('node:module').createRequire(path.join(root,'package.json'));
const output=fs.mkdtempSync(path.join(os.tmpdir(),'cc-supervision-phone-'));
(async()=>{
  await req('esbuild').build({entryPoints:[path.join(__dirname,'supervision-phone.fixture.jsx')],bundle:true,outfile:path.join(output,'app.js'),platform:'browser',jsx:'automatic',alias:{'@':root},define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'boundaries',setup(build){
    const mocks={
      '@/components/auth-provider':'export const useAuth=()=>({loaded:true,can:()=>true});',
      '@/components/telephony-provider':'export const useTelnyx=()=>({client:null});',
      '@/components/ToastNotify':'export const notify=value=>{window.fixture.notice=value;};',
      './ConversationPreview':'export default function Preview({open}){return open?"Conversation open":null;}',
      './VideoSupervisionModal':'export default function Preview({open}){return open?"Video supervision open":null;}',
      './LiveInteractionDetails':'export default function Preview({open}){return open?"Details open":null;}',
    };
    build.onResolve({filter:/^(@\/components\/(auth-provider|telephony-provider|ToastNotify)|\.\/(ConversationPreview|VideoSupervisionModal|LiveInteractionDetails))$/},args=>({path:args.path,namespace:'mock'}));
    build.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocks[args.path],loader:'js'}));
  }}]});
  const server=http.createServer((request,response)=>{response.setHeader('Content-Type',request.url==='/app.js'?'text/javascript':'text/html');response.end(request.url==='/app.js'?fs.readFileSync(path.join(output,'app.js')):'<!doctype html><html><body><div id="root"></div><script src="/app.js"></script></body></html>');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
  try{
    const mac='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser=await req('puppeteer').launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:fs.existsSync(mac)?{executablePath:mac}:{}),args:process.env.CI?['--no-sandbox']:[]});
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    const base=`http://127.0.0.1:${server.address().port}`,voice='[data-interaction-id="voice"]';
    await page.goto(base);await page.waitForSelector(voice);
    assert.equal(await page.$eval(voice,e=>e.disabled),true);
    assert.match(await page.$eval(voice,e=>e.title),/Choose a phone in this session/);
    assert.ok(await page.$(voice+' .lucide-eye-off'));
    await page.click(voice);assert.equal(await page.$('[role="dialog"]'),null);
    for(const [id,text] of [['video','Video supervision open'],['chat','Conversation open'],['details','Details open']]){
      assert.equal(await page.$eval(`[data-interaction-id="${id}"]`,e=>e.disabled),false);
      await page.click(`[data-interaction-id="${id}"]`);
      await page.waitForFunction(text=>document.body.textContent.includes(text),{},text);
    }
    for(const kind of ['webrtc','deskphone','sip']){
      await page.evaluate(kind=>fixture.setChoice({kind}),kind);
      await page.waitForFunction(selector=>!document.querySelector(selector).disabled,{},voice);
    }
    await page.evaluate(()=>fixture.setChoice(null));await page.waitForFunction(selector=>document.querySelector(selector).disabled,{},voice);
    // A dialog already open when this session loses its phone must stop all modes.
    await page.goto(base+'/?dialog');await page.waitForSelector('[data-testid="supervision-role-monitor"]');
    for(const role of ['monitor','whisper','barge']){
      assert.equal(await page.$eval(`[data-testid="supervision-role-${role}"]`,e=>e.getAttribute('aria-disabled')),'true');
      await page.click(`[data-testid="supervision-role-${role}"]`);
    }
    assert.equal(await page.evaluate(()=>fixture.requests.some(r=>r.method==='POST'&&r.url.endsWith('/supervise'))),false);
    await page.evaluate(()=>fixture.setChoice({kind:'webrtc'}));
    await page.waitForFunction(()=>document.querySelector('[data-testid="supervision-role-monitor"]').getAttribute('aria-disabled')==='false');
    await page.click('[data-testid="supervision-role-monitor"]');
    await page.waitForFunction(()=>fixture.notice?.description==='Controlled test: phone is busy');
    assert.equal(await page.evaluate(()=>fixture.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/supervise')).length),1);
    await page.evaluate(()=>fixture.setChoice({kind:'none',no_voice_reason:'webrtc_taken_over'}));
    await page.waitForFunction(()=>document.querySelector('[data-testid="supervision-role-monitor"]').getAttribute('aria-disabled')==='true');
    await page.click('[data-testid="supervision-role-monitor"]');
    assert.equal(await page.evaluate(()=>fixture.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/supervise')).length),1);
    assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,scenarios:7}));
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
