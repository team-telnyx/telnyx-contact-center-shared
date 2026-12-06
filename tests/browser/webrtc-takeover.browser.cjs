const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),req=require('node:module').createRequire(path.join(root,'package.json'));
const output=fs.mkdtempSync(path.join(os.tmpdir(),'cc-webrtc-takeover-'));
(async()=>{
  await req('esbuild').build({entryPoints:[path.join(__dirname,'webrtc-takeover.fixture.jsx')],bundle:true,outfile:path.join(output,'app.js'),platform:'browser',jsx:'automatic',alias:{'@':root},define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'boundaries',setup(build){
    const mocks={
      '@/components/auth-provider':'export const useAuth=()=>({loaded:true,can:()=>true});',
      '@/components/ToastNotify':'export const notify=value=>window.fixture.notices.push(value);',
      '@/lib/status-stream-client':'export const subscribeCoreSnapshot=fn=>{window.fixture.stream=fn;return()=>{};};',
      './DesktopPhoneSetup':'export default function Setup(){return null;}',
      '@telnyx/webrtc':`export const TELNYX_ERROR_CODES={}; export class TelnyxRTC {
        events=new Map(); disconnected=false; connections=0;
        static prepareConnection(options){window.fixture.preparations.push(options);return Promise.resolve(false);}
        static keepConnectionWarm(options){const entry={options,stopped:false};window.fixture.warmups.push(entry);return()=>{entry.stopped=true;};}
        constructor(options){this.options=options;window.fixture.sdks.push(this);}
        on(name,fn){this.events.set(name,[...(this.events.get(name)||[]),fn]);}
        off(name,fn){
          this.events.set(name,(this.events.get(name)||[]).filter(value=>value!==fn));
          if(name==='telnyx.ready'&&window.fixture.endpointId==='new'&&!this.gapEmitted){
            this.gapEmitted=true;
            queueMicrotask(()=>this.emit('telnyx.notification',{type:'callUpdate',call:{id:'between-provider-and-render',state:'ringing'}}));
          }
        }
        emit(name,event){for(const fn of [...(this.events.get(name)||[])])fn(event);}
        disconnect(){this.disconnected=true;}
        connect(){this.connections++;queueMicrotask(()=>this.emit(window.fixture.failSdk?'telnyx.error':'telnyx.ready'));}
      }`,
    };
    build.onResolve({filter:/^(@\/components\/(auth-provider|ToastNotify)|@\/lib\/status-stream-client|\.\/DesktopPhoneSetup|@telnyx\/webrtc)$/},args=>({path:args.path,namespace:'mock'}));
    build.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocks[args.path],loader:'js'}));
  }}]});
  const css=await req('postcss')([req('@tailwindcss/postcss')({base:root})]).process(fs.readFileSync(path.join(root,'app/globals.css'),'utf8'),{from:path.join(root,'app/globals.css')});
  fs.writeFileSync(path.join(output,'app.css'),css.css);
  const server=http.createServer((request,response)=>{
    const asset=request.url==='/app.js'?'app.js':request.url==='/app.css'?'app.css':null;
    response.setHeader('Content-Type',asset==='app.js'?'text/javascript':asset==='app.css'?'text/css':'text/html');
    response.end(asset?fs.readFileSync(path.join(output,asset)):'<html><head><link rel="stylesheet" href="/app.css"></head><body class="bg-background text-foreground"><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    const mac='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser=await req('puppeteer').launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:fs.existsSync(mac)?{executablePath:mac}:{}),args:[...(process.env.CI?['--no-sandbox']:[]),'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
    const page=await browser.newPage(),errors=[];page.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
    await page.setViewport({width:900,height:800});
    const base=`http://127.0.0.1:${server.address().port}`;
    async function reset(){await page.goto(base);await page.waitForSelector('[data-station-id="station"]');await page.waitForFunction(()=>fixture.phone.status==='disconnected');}
    async function take(){await page.click('[data-station-id="station"]');await page.$$eval('button',buttons=>buttons.find(b=>b.textContent==='Take over phone here').click());}
    await reset();
    assert.equal(await page.evaluate(()=>fixture.warmups.length),0,'no signaling warm-up for a no-voice session');
    await page.evaluate(()=>{fixture.onCall=true;fixture.stream();});
    await page.waitForFunction(()=>document.querySelector('[data-station-id="station"]').disabled);
    assert.match(await page.$eval('[data-station-id="station"]',e=>e.textContent),/On call/);
    await page.screenshot({path:path.join(output,'on-call.png')});
    assert.equal(await page.evaluate(()=>fixture.requests.some(r=>r.path.endsWith('/takeover'))),false);
    await reset();await page.evaluate(()=>{fixture.failSdk=true;});await take();
    await page.waitForSelector('[role="alert"]');
    assert.equal(await page.evaluate(()=>fixture.endpointId),'old');
    assert.equal(await page.evaluate(()=>fixture.requests.some(r=>r.path.endsWith('/takeover')&&r.method==='PUT')),false);
    assert.equal(await page.evaluate(()=>fixture.sdks[0].disconnected),true);
    await reset();await page.evaluate(()=>{fixture.failCommit=true;});await take();
    await page.waitForSelector('[role="alert"]');
    assert.equal(await page.evaluate(()=>fixture.endpointId),'old');
    assert.equal(await page.evaluate(()=>fixture.sdks[0].disconnected),true);
    for(const lost of [false,true]){
      await reset();await page.evaluate(value=>{fixture.lostCommit=value;localStorage.setItem('webrtc.region',value?'au':'in');},lost);await take();
      await page.waitForFunction(()=>fixture.phone.status==='connected');
      assert.equal(await page.evaluate(()=>fixture.endpointId),'new');
      assert.equal(await page.evaluate(()=>fixture.sdks.length),1,'adopts the prepared SDK instead of reconnecting');
      assert.equal(await page.evaluate(()=>fixture.sdks[0].connections),1);
      assert.equal(await page.evaluate(()=>fixture.sdks[0].disconnected),false);
      assert.equal(await page.evaluate(()=>fixture.sdks[0].options.region),lost?'au':'in');
      assert.equal(await page.evaluate(()=>fixture.preparations.at(-1).region),lost?'au':'in','warm-up and takeover target the same region even when warm-up fails');
      assert.equal(await page.evaluate(()=>fixture.warmups.every(w=>w.stopped)),true,'ready client does not retain a warm-up timer');
      assert.deepEqual(await page.evaluate(()=>fixture.earlyCalls().map(call=>call.id)),['early-call','between-provider-and-render'],'notifications survive both navigation and the provider-to-consumer render gap');
      assert.equal(await page.evaluate(()=>fixture.sdks[0].events.get('telnyx.notification').length),0,'temporary buffer stops after the softphone subscribes');
      assert.equal(await page.evaluate(()=>fixture.requests.some(r=>r.path==='/api/voice/token')),false);
      await page.evaluate(async()=>{fixture.choice={kind:'none',no_voice_reason:'webrtc_taken_over'};fixture.generation='6';fixture.endpointId='other';await fixture.refresh();});
      await page.waitForFunction(()=>fixture.phone.status==='disconnected'&&fixture.sdks[0].disconnected);
      assert.equal(await page.evaluate(()=>fixture.choiceNow().kind),'none');
      assert.equal(await page.$eval('[aria-label="Unsaved work"]',e=>e.value),'Keep this draft');
      assert.match(await page.evaluate(()=>fixture.notices.at(-1).description),/without voice/);
      const before=await page.evaluate(()=>fixture.sdks.length);
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      await new Promise(r=>setTimeout(r,100));
      assert.equal(await page.evaluate(()=>fixture.sdks.length),before,'waking a retired session does not reconnect');
    }
    await page.goto(base+'/?renew=1');
    await page.waitForFunction(()=>fixture.phone.status==='connected');
    assert.equal(await page.evaluate(()=>fixture.requests.filter(r=>r.path==='/api/voice/token').length),2,'ordinary expired registration still reconnects');
    await page.waitForFunction(()=>fixture.warmups.length>0&&fixture.warmups.every(w=>w.stopped));
    assert.equal(await page.evaluate(()=>fixture.warmups.at(-1).options.region),'au','console warm-up uses the persisted region');
    const warmCount=await page.evaluate(()=>fixture.warmups.length);
    await page.evaluate(()=>fixture.sdks.at(-1).emit('telnyx.socket.close'));
    await page.waitForFunction(()=>fixture.phone.status==='disconnected');
    assert.equal(await page.evaluate(()=>fixture.warmups.length),warmCount,'SDK transient recovery does not start another warm-up loop');
    await page.evaluate(()=>fixture.sdks.at(-1).emit('telnyx.ready'));
    await page.waitForFunction(()=>fixture.phone.status==='connected');
    await page.evaluate(()=>fixture.phone.setRegion('south-asia'));
    await page.waitForFunction(()=>fixture.phone.status==='connected'&&fixture.phone.region==='south-asia');
    assert.equal(await page.evaluate(()=>fixture.sdks.at(-1).options.region),'south-asia','legacy region is preserved while new DNS aliases are rolling out');
    await page.evaluate(()=>fixture.unmount());
    assert.equal(await page.evaluate(()=>fixture.warmups.every(w=>w.stopped)),true,'unmount cancels all warm-up timers');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true,scenarios:8,evidence:output}));
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
