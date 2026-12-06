import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import puppeteer from 'puppeteer';
import { createDefaultWidgetConfig, publicWidgetConfig } from '../../lib/widgets/config.js';

const loader = await readFile(new URL('../../public/widget/v1/loader.js', import.meta.url));
const config = createDefaultWidgetConfig('en-US');
Object.assign(config.dimensions, { panelWidth: 360, panelHeight: 760, panelOffsetX: 32, panelOffsetY: 32, launcherOffsetX: 32, launcherOffsetY: 32, launcherPosition: 'bottom-left', panelPosition: 'bottom-left', fabSize: 60 });
config.behavior.defaultSurface = 'home';
config.behavior.reopenBehavior = 'new';
config.channels.messaging.enabled = config.channels.voice.enabled = config.channels.video.enabled = true;
config.components.launcher.backgroundColor = '#0062e3';
config.components.launcher.label = 'Talk to Skye';
config.components.launcher.showUnreadBadge = false;
config.engagement.triggers.launcher.delaySeconds = 0;
config.engagement.triggers.launcher.scrollPercent = 0;
config.engagement.triggers.launcher.exitIntent = false;
config.engagement.triggers.autoOpen.enabled = false;
config.engagement.headsUp.enabled = false;
const published = { id: 'wgt_native_test', name: 'Example travel', revision: 8, bootstrapToken: 'test-bootstrap', config: publicWidgetConfig(config) };
const server = createServer((request, response) => {
  if (request.url === '/widget/v1/loader.js') { response.setHeader('Content-Type', 'application/javascript'); response.end(loader); return; }
  if (request.url.includes('/bootstrap')) { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({widget: published})); return; }
  if (request.url.startsWith('/widget/frame?')) {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<script>
      window.messages=[]; addEventListener('message', e=>{messages.push(e.data)});
      parent.postMessage({type:'telnyx-widget-ready'},location.origin);
    </script>`); return;
  }
  response.setHeader('Content-Type', 'text/html');
  response.end(`<main>Customer page</main><script>
    window.contextCalls=[];window.readyCount=0;window.errors=[];window.selectedBooking='SKY001';
    window.mountWidget=()=>{
      var script=document.createElement('script');script.src='/widget/v1/loader.js';script.dataset.widgetId='wgt_native_test';
      script.widgetOptions={viewportElement:window.widgetViewport,onReady:()=>readyCount++,onError:e=>errors.push(e.message),getContext:async({channel,signal})=>{
        contextCalls.push(channel);if(window.failContext)throw Error('Trip unavailable');
        if(window.delayContext)await new Promise(r=>setTimeout(r,200));
        if(signal.aborted)throw Error('aborted');
        return {customer_name:'Alex',booking_reference:selectedBooking,transport:channel,signed_token:'test-'+channel};
      }};document.body.append(script);window.embed=script;
    };mountWidget();</script>`);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser = await puppeteer.launch({headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage();await page.setViewport({width:1440,height:1000});
  await page.goto(`http://127.0.0.1:${server.address().port}/custom-demos/example-travel`);
  await page.waitForFunction(()=>readyCount===1);
  const geometry=await page.evaluate(()=>{const s=document.getElementById('telnyx-widget-wgt_native_test').shadowRoot;const f=s.querySelector('.fab');const r=f.getBoundingClientRect();return {width:r.width,x:r.x,bottom:innerHeight-r.bottom,color:getComputedStyle(f).backgroundColor,frames:s.querySelectorAll('iframe').length};});
  assert.deepEqual(geometry,{width:60,x:32,bottom:32,color:'rgb(0, 98, 227)',frames:0});
  assert.deepEqual(await page.evaluate(()=>contextCalls),[], 'merely showing the launcher must not generate a session');
  await page.evaluate(()=>document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('.fab').click());
  await page.waitForFunction(()=>!!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe'));
  const getFrame=()=>page.frames().find(f=>f.url().includes('/widget/frame?'));
  await page.waitForFunction(()=>document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe').contentDocument?.readyState==='complete');
  let frame=getFrame();await frame.waitForFunction(()=>messages.some(m=>m.type==='telnyx-widget-config'));
  assert.equal(await frame.evaluate(()=>messages.find(m=>m.type==='telnyx-widget-config').mode),'home');
  assert.deepEqual(await frame.evaluate(()=>messages.find(m=>m.type==='telnyx-widget-config').widget.config), published.config);
  await page.waitForFunction(()=>!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe').classList.contains('enter'));
  const rect=await page.evaluate(()=>{const r=document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe').getBoundingClientRect();return {w:r.width,h:r.height,x:r.x,bottom:innerHeight-r.bottom}});
  assert.deepEqual(rect,{w:360,h:760,x:32,bottom:32});
  // Each channel selected inside Home obtains fresh context, not the data captured at page mount.
  for(const channel of ['messaging','voice','video']) {
    await page.evaluate(channel=>{selectedBooking='SKY-'+channel},channel);
    await frame.evaluate(channel=>parent.postMessage({type:'telnyx-widget-bootstrap-request',widgetId:'wgt_native_test',requestId:channel,channel},location.origin),channel);
    await frame.waitForFunction(channel=>messages.some(m=>m.requestId===channel),{},channel);
    const result=await frame.evaluate(channel=>messages.find(m=>m.requestId===channel),channel);
    assert.equal(result.widget.decisionContext.booking_reference,'SKY-'+channel);
    assert.equal(result.widget.decisionContext.transport,channel);
    assert.deepEqual(result.widget.config,published.config);
  }
  await page.evaluate(()=>failContext=true);
  await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-bootstrap-request',widgetId:'wgt_native_test',requestId:'failed',channel:'video'},location.origin));
  await frame.waitForFunction(()=>messages.some(m=>m.requestId==='failed'));
  assert.equal(await frame.evaluate(()=>messages.find(m=>m.requestId==='failed').error),'Trip unavailable');
  assert.equal(await frame.evaluate(()=>messages.find(m=>m.requestId==='failed').widget),undefined);
  await page.evaluate(()=>failContext=false);
  await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-close'},location.origin));
  await page.waitForFunction(()=>!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe'));
  for(const channel of ['messaging','voice','video']) {
    await page.evaluate(channel=>embed.telnyxWidget.open(channel),channel);
    await page.waitForFunction(()=>!!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe'));
    frame=getFrame();await frame.waitForFunction(()=>messages.some(m=>m.type==='telnyx-widget-config'));
    assert.equal(await frame.evaluate(()=>messages.find(m=>m.type==='telnyx-widget-config').mode),channel);
    await page.evaluate(channel=>embed.telnyxWidget.open(channel),channel);
    assert.equal(await page.evaluate(()=>document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelectorAll('iframe').length),1);
    await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-close'},location.origin));
    await page.waitForFunction(()=>!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe'));
  }
  await page.evaluate(()=>embed.telnyxWidget.destroy());
  assert.equal(await page.$('#telnyx-widget-wgt_native_test'),null);
  await page.evaluate(()=>mountWidget());await page.waitForFunction(()=>readyCount===2);
  assert.equal(await page.$$eval('[id=telnyx-widget-wgt_native_test]',e=>e.length),1);
  await page.evaluate(()=>embed.telnyxWidget.open('video'));
  await page.waitForFunction(()=>!!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe'));
  frame=getFrame();await frame.waitForFunction(()=>messages.some(m=>m.type==='telnyx-widget-config'));
  await page.evaluate(()=>delayContext=true);
  await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-bootstrap-request',widgetId:'wgt_native_test',requestId:'late',channel:'video'},location.origin));
  await page.evaluate(()=>{embed.telnyxWidget.destroy();embed.remove();});
  await page.waitForFunction(()=>!document.getElementById('telnyx-widget-wgt_native_test'));
  await page.evaluate(()=>mountWidget());await page.waitForFunction(()=>readyCount===3);
  assert.equal(await page.evaluate(()=>document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelectorAll('iframe').length),0);
  assert.deepEqual(await page.evaluate(()=>errors),[]);
  // A customer page inside Portal chrome: borders, padding, a centered maximum
  // width, and nested scrolling must not consume the published 32px margins.
  published.config.engagement.headsUp.enabled = true;
  published.config.engagement.headsUp.delaySeconds = 0;
  published.config.engagement.headsUp.autoHideSeconds = 0;
  for (const [side, fullscreen] of [['right',true], ['left',true], ['right',false]]) {
    published.config.behavior.mobileFullscreen = fullscreen;
    published.config.dimensions.launcherPosition = published.config.dimensions.panelPosition = 'bottom-' + side;
    await page.setViewport({width:1600,height:1100});
    await page.evaluate(()=>{
      embed.telnyxWidget.destroy();embed.remove();
      document.querySelector('#portal')?.remove();
      document.body.insertAdjacentHTML('beforeend', `<div id="portal" style="position:fixed;inset:80px 24px 20px 300px;padding:12px;overflow:hidden;box-sizing:border-box;background:#ddd">
        <section id="scroll" style="height:100%;overflow:auto;padding:0 16px;border:2px solid black;box-sizing:border-box">
          <main id="demo" style="max-width:1000px;margin:0 auto;border:1px solid blue;height:2000px;background:white"><button id="page-action" onclick="window.pageClicks=(window.pageClicks||0)+1">Page action</button></main>
        </section></div>`);
      window.widgetViewport=document.getElementById('demo');mountWidget();
    });
    await page.waitForFunction(()=>!!document.getElementById('telnyx-widget-wgt_native_test')?.hasAttribute('data-bounded-viewport'));
    const measure=()=>page.evaluate(()=>{
      const root=document.getElementById('telnyx-widget-wgt_native_test');
      const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
      return {root:rect(root),demo:rect(document.getElementById('demo')),scroll:rect(document.getElementById('scroll')),
        fab:rect(root.shadowRoot.querySelector('.fab')),headsup:rect(root.shadowRoot.querySelector('.headsup')),
        frame:root.shadowRoot.querySelector('iframe')?rect(root.shadowRoot.querySelector('iframe')):null,
        backdrop:root.shadowRoot.querySelector('.backdrop')?rect(root.shadowRoot.querySelector('.backdrop')):null};
    });
    const near=(a,b,label)=>assert.ok(Math.abs(a-b)<1,`${label}: ${a} != ${b}`);
    const gap=(m,what,offset)=>{near(side==='right'?m.root.right-m[what].right:m[what].left-m.root.left,offset,what+' horizontal');near(m.root.bottom-m[what].bottom,offset,what+' bottom');};
    let m=await measure();
    near(m.root.left,m.demo.left+1,'page left border');near(m.root.right,m.demo.right-1,'page right border');
    near(m.root.top,m.demo.top+1,'page top border');near(m.root.bottom,m.scroll.bottom-2,'visible scroll bottom');gap(m,'fab',32);
    await page.waitForFunction(()=>document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('.headsup').classList.contains('open'));
    m=await measure();near(m.headsup[side],m.fab[side],'heads-up alignment');
    const clicks=await page.evaluate(()=>window.pageClicks||0);
    await page.click('#page-action');assert.equal(await page.evaluate(()=>pageClicks),clicks+1,'bounds overlay must allow page clicks');
    await page.evaluate(()=>embed.telnyxWidget.open('home'));
    await page.waitForFunction(()=>!!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe'));
    frame=getFrame();await frame.waitForFunction(()=>messages.some(m=>m.type==='telnyx-widget-config'));
    await page.waitForFunction(()=>!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe').classList.contains('enter'));
    m=await measure();gap(m,'frame',32);near(m.frame.width,360,'published width');near(m.frame.height,760,'published height');
    assert.deepEqual(await frame.evaluate(()=>messages.find(m=>m.type==='telnyx-widget-config').widget.config),published.config);
    // Scroll and sidebar transitions move the viewport without replacing a session.
    await page.evaluate(()=>{document.getElementById('scroll').scrollTop=500;document.getElementById('portal').style.left='100px'});
    await page.waitForFunction(()=>Math.abs(document.getElementById('telnyx-widget-wgt_native_test').getBoundingClientRect().top-document.getElementById('scroll').getBoundingClientRect().top-2)<1);
    m=await measure();gap(m,'frame',32);near(m.root.left,m.demo.left+1,'centered page after rail change');
    assert.equal(getFrame(),frame,'scrolling must keep the same conversation frame');
    await page.setViewport({width:1200,height:700});
    await page.waitForFunction(()=>document.getElementById('telnyx-widget-wgt_native_test').getBoundingClientRect().bottom<700);
    m=await measure();gap(m,'frame',32);near(m.frame.height,m.root.height-64,'short viewport panel clamp');
    // Expanded video/image previews and backdrop remain inside the demo.
    await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-expand',widthPercent:80,heightPercent:80,backdrop:true,aspectRatio:16/9,headerHeight:55},location.origin));
    await page.waitForFunction(()=>!!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('.backdrop'));
    m=await measure();assert.deepEqual(m.backdrop,m.root);near((m.frame.left+m.frame.right)/2,(m.root.left+m.root.right)/2,'expanded horizontal center');
    near((m.frame.top+m.frame.bottom)/2,(m.root.top+m.root.bottom)/2,'expanded vertical center');near(m.frame.width/(16/9)+55,m.frame.height,'video aspect');
    await page.setViewport({width:1100,height:650});
    await page.waitForFunction(()=>document.getElementById('telnyx-widget-wgt_native_test').getBoundingClientRect().bottom<650);
    m=await measure();near(m.frame.width/(16/9)+55,m.frame.height,'resized video aspect');assert.ok(m.frame.height<=m.root.height*.8+1);
    await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-collapse'},location.origin));
    await page.waitForFunction(()=>!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('.backdrop'));
    gap(await measure(),'frame',32);
    // A wide video panel must still become responsive when the page narrows.
    await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-panel-size',width:960,height:720},location.origin));
    await page.waitForFunction(()=>document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe').style.width==='960px');
    // Mobile behavior uses the customer page width even on a desktop browser.
    await page.evaluate(()=>document.getElementById('portal').style.left='500px');
    await page.waitForFunction(()=>document.getElementById('telnyx-widget-wgt_native_test').hasAttribute('data-viewport-narrow'));
    m=await measure();
    if(fullscreen) assert.deepEqual(m.frame,m.root,'mobile fullscreen is scoped to page');
    else {near(m.frame.left,m.root.left+12,'mobile panel left');near(m.frame.width,m.root.width-24,'mobile panel width');near(m.frame.bottom,m.root.bottom-12,'mobile panel bottom');}
    await frame.evaluate(()=>parent.postMessage({type:'telnyx-widget-close'},location.origin));
    await page.waitForFunction(()=>!document.getElementById('telnyx-widget-wgt_native_test').shadowRoot.querySelector('iframe'));
    gap(await measure(),'fab',12);
    await page.evaluate(()=>embed.telnyxWidget.destroy());
    await page.evaluate(()=>{document.getElementById('scroll').scrollTop=200;document.getElementById('portal').style.left='200px'});
    await page.setViewport({width:1440,height:1000});
    assert.equal(await page.$('#telnyx-widget-wgt_native_test'),null,'destroy removes bounded widget');
  }
  console.log(JSON.stringify({passed:true,launcher:true,publishedGeometry:rect,channels:3,shortcuts:3,freshContext:true,failedContextClosed:true,spaCleanup:true,boundedViewport:{sides:2,headsup:true,scroll:true,sidebarResize:true,shortViewport:true,expansion:true,mobile:true,mobileVideoResize:true,pointerTransparency:true}}));
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
