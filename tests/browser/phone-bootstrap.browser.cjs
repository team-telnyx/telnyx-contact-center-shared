const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),req=require('node:module').createRequire(path.join(root,'package.json'));
const output=fs.mkdtempSync(path.join(os.tmpdir(),'cc-phone-bootstrap-'));
(async()=>{
  await req('esbuild').build({entryPoints:[path.join(__dirname,'phone-bootstrap.fixture.jsx')],bundle:true,outfile:path.join(output,'app.js'),platform:'browser',jsx:'automatic',alias:{'@':root},define:{'process.env.NODE_ENV':'"test"'}});
  const server=http.createServer((request,response)=>{response.setHeader('Content-Type',request.url==='/app.js'?'text/javascript':'text/html');response.end(request.url==='/app.js'?fs.readFileSync(path.join(output,'app.js')):'<!doctype html><html><body><div id="root"></div><script src="/app.js"></script></body></html>');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;let scenarios=0;
  try{
    const mac='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser=await req('puppeteer').launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:fs.existsSync(mac)?{executablePath:mac}:{}),args:process.env.CI?['--no-sandbox']:[]});
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    const click=async text=>{const h=await page.waitForFunction(text=>[...document.querySelectorAll('button')].find(b=>b.textContent===text&&!b.disabled),{},text);await h.click();};
    const hasButton=text=>page.$$eval('button',(bs,text)=>bs.some(b=>b.textContent===text),text);
    await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForSelector('[data-slot="skeleton"]');
    assert.equal(await page.evaluate(()=>document.body.textContent.includes('Not enrolled')),false);scenarios++;
    await page.evaluate(()=>fixture.release());await page.waitForFunction(()=>document.body.textContent.includes('Not enrolled'));
    assert.equal(await hasButton('Configure phone'),false);assert.equal(await hasButton('Verify on phone'),false);
    assert.ok(await page.evaluate(()=>document.body.textContent.includes('Existing SIP credentials are preserved')));scenarios++;
    await click('Download bootstrap');await page.waitForFunction(()=>fixture.download!==null);
    assert.equal(await page.evaluate(()=>fixture.download),'fixture-only-provisioning-credential');assert.equal(await page.evaluate(()=>fixture.filename),'000000000001-cc-bootstrap.cfg');
    await page.waitForFunction(()=>document.body.textContent.includes('Enrolled; waiting'));scenarios++;
    for(const [vendor,model,remote] of [['audiocodes','445HD',false],['yealink','T22P',true],['audiocodes','420HD',true],['audiocodes','440HD',true],['polycom','VVX 300',true]]){
      await page.evaluate(phone=>fixture.setPhone(phone),{vendor,model,provisioning_state:'provisioned'});
      await page.waitForFunction(()=>document.body.textContent.includes('Not enrolled'));
      assert.equal(await hasButton('Configure phone'),remote);assert.equal(await hasButton('Verify on phone'),remote);
      await click('Download bootstrap');await page.waitForFunction(()=>document.body.textContent.includes('Enrolled; waiting'));
      if(remote){await click('Configure phone');await page.waitForFunction(()=>document.body.textContent.includes('Configuration requested'));await click('Verify on phone');await page.waitForFunction(()=>document.body.textContent.includes('Configuration verified'));}
      scenarios++;
    }
    await page.evaluate(()=>{fixture.fail=true;fixture.setPhone({vendor:'yealink',model:'T46U',provisioning_state:'provisioned'});});
    await page.waitForSelector('[role="alert"]');assert.equal(await page.evaluate(()=>document.body.textContent.includes('Not enrolled')),false);scenarios++;
    await page.evaluate(()=>{fixture.fail=false;fixture.setPhone({vendor:'audiocodes',model:'445HD',provisioning_state:'disabled'});});
    await page.waitForFunction(()=>document.body.textContent.includes('Not enrolled'));
    assert.equal(await page.$$eval('button',bs=>bs.every(b=>b.disabled)),true);scenarios++;
    assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,scenarios}));
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(output,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
