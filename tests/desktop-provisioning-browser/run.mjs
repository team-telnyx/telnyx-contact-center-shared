import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import puppeteer from 'puppeteer';
import {modelCatalogEntry} from '../../lib/hardphones/model-catalog.mjs';
import {PHONE_NOT_PROVISIONED} from '../../lib/telephony/desktop-provisioning-state.mjs';

const output=process.env.PROVISIONING_UI_OUTPUT||'/tmp/desktop-provisioning-ui';
await fs.mkdir(output,{recursive:true});
const bundle=await build({entryPoints:['tests/desktop-provisioning-browser/entry.jsx'],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',
  alias:{'@':process.cwd()},define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'image',setup(b){
    b.onResolve({filter:/^next\/image$/},()=>({path:'image',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'import React from "react";export default function Image({unoptimized,...props}){return <img {...props}/>;}',loader:'jsx',resolveDir:process.cwd()}));
  }}]});
const css=(await postcss([tailwind({base:process.cwd()})]).process(await fs.readFile('app/globals.css','utf8'),{from:path.resolve('app/globals.css')})).css;
const artwork=new Map();
for(const [vendor,model]of [['yealink','T22P'],['audiocodes','420HD'],['audiocodes','440HD'],['polycom','VVX 300']]){
  const src=modelCatalogEntry(vendor,model).thumbnail;artwork.set(src,await fs.readFile(path.join('public',src)));
}
let configured=new Set(),statusCode=200,delay=0,malformed=false;
const server=createServer(async(req,res)=>{
  if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');return res.end(bundle.outputFiles[0].contents);}
  if(req.url==='/style.css'){res.setHeader('Content-Type','text/css');return res.end(css);}
  if(artwork.has(req.url)){res.setHeader('Content-Type','image/webp');return res.end(artwork.get(req.url));}
  if(req.url==='/api/telephony/desktop'){
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);assert.equal(body.action,'status');
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    res.statusCode=statusCode;res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify(statusCode!==200?{error:'Database unavailable'}:{phones:malformed?[]:body.macs.map(mac=>({mac,configured:configured.has(mac)}))}));
  }
  res.end('<!doctype html><html class="dark"><head><link rel="stylesheet" href="/style.css"></head><body style="padding:24px;background:var(--background)"><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;const checks=[];
try{
  browser=await puppeteer.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
  const page=await browser.newPage();page.setDefaultTimeout(10000);await page.setViewport({width:1100,height:1000});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const url=`http://127.0.0.1:${server.address().port}`;
  const text=label=>page.waitForFunction(label=>document.body.textContent.includes(label),{},label);
  const click=async label=>{const button=await page.waitForFunction(label=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label&&!b.disabled),{},label);await button.click();};
  const calls=()=>page.evaluate(()=>window.fixture.calls);
  const noSetup=async()=>{assert.equal(await page.$('input[type=password]'),null);assert.equal(await page.evaluate(()=>[...document.querySelectorAll('button')].some(b=>['Configure phone','Connect to phone','Check activation'].includes(b.textContent.trim()))),false);};
  const step=async(name,fn)=>{await fn();checks.push({name,outcome:'PASS'});console.log('PASS',name);};
  await step('pending server lookup shows skeletons and blocks selection',async()=>{
    delay=800;await page.goto(url);await page.waitForSelector('[aria-label="Checking server configuration"]');
    assert.equal(await page.$$eval('[data-testid=discovered-phone]',nodes=>nodes.every(n=>n.disabled)),true);
    assert.equal(await page.evaluate(()=>document.body.textContent.includes('Not provisioned')),false);
    await text('Not provisioned');delay=0;
  });
  await step('empty production inventory blocks cached authentication and shows administrator guidance',async()=>{
    assert.equal(await page.$$eval('[data-testid=discovered-phone]',nodes=>nodes.filter(n=>n.textContent.includes('Not provisioned')).length),4);
    await page.click('[data-candidate-id=audio420]');await page.waitForSelector('[data-testid=phone-not-provisioned]');
    await noSetup();assert.deepEqual(await calls(),[]);await text(PHONE_NOT_PROVISIONED);
    assert.ok(await page.$eval('[data-testid=phone-not-provisioned]',e=>e.textContent.includes('00908f000001')));
    await page.screenshot({path:path.join(output,'not-provisioned-dark.png')});
    await page.evaluate(()=>document.documentElement.classList.remove('dark'));
    await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));
    });
    await page.screenshot({path:path.join(output,'not-provisioned-light.png')});
    await page.evaluate(()=>document.documentElement.classList.add('dark'));
  });
  await step('rescan sees newly added MAC and preserves the configured phone flow',async()=>{
    configured.add('00908f000001');await click('Find phones');await text('Nearby');await page.click('[data-candidate-id=audio420]');await text('Configure phone');
    assert.deepEqual(await calls(),['authenticate']);await click('Configure phone');await text('#1001');
    assert.deepEqual(await calls(),['authenticate','configure']);assert.equal(await page.evaluate(()=>window.fixture.completed),1);
  });
  await step('deleting inventory while password entry is open blocks authentication on submit',async()=>{
    await page.reload();await text('Nearby');await page.evaluate(()=>window.fixture.needsPassword=true);await page.click('[data-candidate-id=audio420]');
    await page.waitForSelector('input[type=password]');await page.type('input[type=password]','test-only');configured.clear();await click('Connect to phone');
    await page.waitForSelector('[data-testid=phone-not-provisioned]');await noSetup();assert.deepEqual(await calls(),['authenticate']);
  });
  await step('deleting inventory after authentication prevents configure IPC',async()=>{
    configured.add('00908f000001');await page.reload();await text('Nearby');await page.click('[data-candidate-id=audio420]');await text('Configure phone');
    configured.clear();await click('Configure phone');await page.waitForSelector('[data-testid=phone-not-provisioned]');await noSetup();assert.deepEqual(await calls(),['authenticate']);
  });
  await step('server rejection after preflight becomes the same not-provisioned state',async()=>{
    configured.add('00908f000001');await page.reload();await text('Nearby');await page.click('[data-candidate-id=audio420]');await text('Configure phone');
    await page.evaluate(message=>window.fixture.configureError=message,PHONE_NOT_PROVISIONED);await click('Configure phone');
    await page.waitForSelector('[data-testid=phone-not-provisioned]');await noSetup();
  });
  await step('API failure is distinct from missing configuration and retries successfully',async()=>{
    statusCode=500;await page.reload();await text('Status unavailable');await page.click('[data-candidate-id=audio420]');await noSetup();assert.deepEqual(await calls(),[]);
    assert.equal(await page.$('[data-testid=phone-not-provisioned]'),null);
    statusCode=200;await click('Retry');await text('Nearby');
  });
  await step('incomplete status responses fail closed',async()=>{
    malformed=true;await page.reload();await text('Status unavailable');await page.click('[data-candidate-id=audio420]');await noSetup();assert.deepEqual(await calls(),[]);malformed=false;
  });
  await step('unknown MAC cannot authenticate and narrow layout does not overflow',async()=>{
    await page.reload();await text('Nearby');await page.evaluate(()=>window.fixture.phones[3].mac=null);await click('Find phones');await text('MAC unavailable');
    await page.click('[data-candidate-id=audio420]');await text("This phone's MAC address could not be detected.");await noSetup();assert.deepEqual(await calls(),[]);
    await page.setViewport({width:420,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  });
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,browserErrors:errors},null,2)+'\n');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
