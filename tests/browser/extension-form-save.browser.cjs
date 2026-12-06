const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-extension-form-'));
(async () => {
  const mocks = {
    '@/components/i18n/use-ui-text': 'const text=(s,args={})=>s.replace(/\\{(\\w+)\\}/g,(_,k)=>args[k]??k);export const useUiText=()=>text;',
    '@/components/auth-provider': 'const auth={wildcard:true,can:p=>p!=="extensions:assign"||!window.fixture?.readonly};export const useAuth=()=>auth;export const Can=({children})=>children;',
    '@/components/help/HelpProvider': 'const help={openHelp(){},registerHelpPortalContainer(){}};export const useHelp=()=>help;',
    '@/lib/experimental-features-client': 'export const useExperimentalFeatures=()=>({enabled:true,loading:false});export const notifyExperimentalFeaturesChanged=()=>{};',
    '@/components/ToastNotify': 'export const notify=value=>window.fixture.notifications.push(value);',
    'next/navigation': 'const router={replace(){}};export const useRouter=()=>router;export const usePathname=()=>"/admin/phones-provisioning";export const useSearchParams=()=>new URLSearchParams();',
    '@/components/admin/SystemSectionNav': 'export const SystemSectionPage=({children})=>children;',
    '@/components/contact-center/WorkspacePageLayout': 'export const AdminPageHeader=({actions})=>actions;export const AdminPageShell=({children})=>children;',
  };
  await require('esbuild').build({ entryPoints: [path.join(__dirname, 'extension-form-save.fixture.jsx')], bundle: true, outfile: path.join(output, 'app.js'), platform: 'browser', jsx: 'automatic', inject: [path.join(__dirname, 'process-shim.js')], alias: { '@': root }, define: { 'process.env.NODE_ENV': '"development"' }, plugins: [{ name: 'fixture', setup(build) {
    build.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'mock' } : undefined);
    build.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'jsx' }));
  } }] });
  const css = await require('postcss')([require('@tailwindcss/postcss')({ base: root })]).process(fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8'), { from: path.join(root, 'app/globals.css') });
  fs.writeFileSync(path.join(output, 'app.css'), css.css);
  const server = http.createServer((request, response) => {
    const asset = request.url === '/app.js' ? 'app.js' : request.url === '/app.css' ? 'app.css' : null;
    response.setHeader('Content-Type', asset === 'app.js' ? 'text/javascript' : asset === 'app.css' ? 'text/css' : 'text/html');
    response.end(asset ? fs.readFileSync(path.join(output, asset)) : '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body class="bg-background text-foreground"><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser = await require('puppeteer').launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : fs.existsSync(mac) ? { executablePath: mac } : {}), args: process.env.CI ? ['--no-sandbox'] : [] });
    const page = await browser.newPage(), errors = [];
    await page.setViewport({ width: 1440, height: 1000 });
    page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
    const selector = '[aria-label="Available extension"]';
    const clickText = text => page.evaluate(text => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === text)?.click(), text);
    const ready = () => page.waitForFunction(selector => document.querySelector(selector) && !document.querySelector(selector).disabled, {}, selector);
    for (const kind of ['user', 'queue', 'phone']) {
      await page.goto(`http://127.0.0.1:${server.address().port}/?kind=${kind}`);
      await page.addStyleTag({ content: "*,*::before,*::after{animation-duration:0s!important;transition-duration:0s!important}" });
      if (kind === 'phone') { await page.waitForSelector('[data-phone-id="phone-1"]'); await page.click('[data-phone-id="phone-1"]'); }
      await ready().catch(async error => { console.error(kind, await page.evaluate(() => ({text:document.body.innerText.slice(0,1500),fixture}))); throw error; });
      assert.equal(await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim() === 'Save extension')), false);
      await page.select(selector, '1101');
      assert.equal(await page.evaluate(() => fixture.writes.length), 0, `${kind}: selection must remain a draft`);
      if (kind === 'phone') {
        assert.equal(await page.$eval('#phone-line-label', element => element.value), '1101');
        assert.equal(await page.evaluate(() => {
          const extension = document.querySelector('[data-testid="extension-phone"]');
          return Boolean(document.querySelector('#phone-line-label').compareDocumentPosition(extension) & Node.DOCUMENT_POSITION_FOLLOWING)
            && Boolean(extension.compareDocumentPosition(document.querySelector('#hp-phone-number-select')) & Node.DOCUMENT_POSITION_FOLLOWING);
        }), true);
        await page.$eval('#phone-line-label', input => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'Reception'); input.dispatchEvent(new Event('input', { bubbles: true })); });
      }
      await page.$eval(`[data-testid="extension-${kind}"]`, element => element.scrollIntoView({ block: 'center' }));
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
        await page.screenshot({ path: path.join(output, `${kind}-${theme}.png`) });
      }
      await page.type('[aria-label="Search available extensions"]', '1102');
      await page.waitForFunction(() => fixture.searches.includes('1102'));
      await ready();
      assert.equal(await page.$eval(selector, element => element.value), '1101', `${kind}: search preserves the draft`);
      await page.evaluate(() => { fixture.failSave = true; });
      const save = kind === 'phone' ? 'Save phone' : 'Save Changes';
      await clickText(save);
      await page.waitForFunction(() => fixture.notifications.some(value => value.variant === 'error'));
      assert.equal(await page.$eval(selector, element => element.value), '1101');
      assert.equal(await page.evaluate(() => fixture.current), '1100');
      await page.evaluate(() => { fixture.failSave = false; });
      await clickText(save);
      await page.waitForFunction(() => fixture.writes.length === 2 && fixture.current === '1101');
      const writes = await page.evaluate(() => fixture.writes);
      assert.deepEqual(writes[1].body.extensionAssignment, { number: '1101', expectedNumber: '1100' });
      assert.ok(writes.every(write => write.path !== '/api/admin/extensions'));
      if (kind === 'phone') {
        assert.equal(writes[1].body.label, 'Reception');
        await ready();
        await page.select(selector, '1102');
        assert.equal(await page.$eval('#phone-line-label', element => element.value), '1102');
        await clickText(save);
        await page.waitForFunction(() => fixture.current === '1102');
        assert.equal(await page.evaluate(() => fixture.writes.at(-1).body.label), '');
        assert.equal(await page.$eval('#phone-line-label', element => element.value), '1102');
      } else {
        await page.waitForFunction(() => !document.querySelector('[aria-label="Available extension"]'));
        await clickText('Reopen'); await ready();
        await page.select(selector, ''); await clickText(save);
        await page.waitForFunction(() => fixture.current === null);
        assert.deepEqual(await page.evaluate(() => fixture.writes.at(-1).body.extensionAssignment), { number: null, expectedNumber: '1101' });
        await page.waitForFunction(() => !document.querySelector('[aria-label="Available extension"]'));
        await clickText('Reopen'); await ready();
        await page.select(selector, '1102'); await clickText('Cancel');
        await page.waitForFunction(() => !document.querySelector('[aria-label="Available extension"]'));
        await clickText('Reopen'); await ready();
        assert.equal(await page.$eval(selector, element => element.value), '', `${kind}: cancel discards unsaved extensions`);
      }
    }
    for (const kind of ['user', 'queue']) {
      await page.goto(`http://127.0.0.1:${server.address().port}/?kind=${kind}-new`);
      await page.addStyleTag({ content: "*,*::before,*::after{animation-duration:0s!important;transition-duration:0s!important}" });
      await ready();
      assert.equal(await page.$eval(selector, element => element.value), '', `${kind}: new object starts unassigned`);
      assert.equal(await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim() === 'Save extension')), false);
      await page.select(selector, '1101');
      await clickText('Cancel');
      await page.waitForFunction(() => !document.querySelector('[aria-label="Available extension"]'));
      await clickText('Reopen'); await ready();
      assert.equal(await page.$eval(selector, element => element.value), '', `${kind}: cancelling creation clears the draft`);
      if (kind === 'user') {
        await page.type('input[type="email"]', 'new-user@example.com');
        for (const [label, value] of [['First name', 'New'], ['Last name', 'User']]) {
          await page.evaluate(({ label, value }) => {
            const input = [...document.querySelectorAll('label')].find(element => element.textContent.trim() === label)?.parentElement.querySelector('input');
            if (!input) throw new Error(`Missing input for ${label}`);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }, { label, value });
        }
        await page.click('#edit-sheet-send-invite');
      } else await page.type('[data-help-id="admin.queues.form.name"] input', 'New queue');
      await page.select(selector, '1102');
      assert.equal(await page.evaluate(() => fixture.writes.length), 0, `${kind}: creation selection remains a draft`);
      await page.$eval(`[data-testid="extension-${kind}"]`, element => element.scrollIntoView({ block: 'center' }));
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
        await page.screenshot({ path: path.join(output, `new-${kind}-${theme}.png`) });
      }
      const save = kind === 'user' ? 'Create User' : 'Save Changes';
      await page.evaluate(() => { fixture.failSave = true; });
      await clickText(save);
      await page.waitForFunction(() => fixture.writes.length === 1 && fixture.notifications.some(value => value.variant === 'error'));
      assert.equal(await page.$eval(selector, element => element.value), '1102');
      await page.evaluate(() => { fixture.failSave = false; });
      await clickText(save);
      await page.waitForFunction(() => !document.querySelector('[aria-label="Available extension"]'));
      const writes = await page.evaluate(() => fixture.writes);
      assert.equal(writes.length, 2);
      assert.ok(writes.every(write => write.path === `/api/admin/${kind}s`), `${kind}: one endpoint creates the object with its extension`);
      assert.deepEqual(writes[1].body.extensionAssignment, { number: '1102', expectedNumber: null });
      if (kind === 'user') {
        assert.equal(writes[1].body.username, 'new-user@example.com');
        assert.equal(writes[1].body.firstName, 'New');
        assert.equal(writes[1].body.sendInvite, false);
      } else assert.equal(writes[1].body.name, 'New queue');
      await clickText('Reopen'); await ready();
      assert.equal(await page.$eval(selector, element => element.value), '', `${kind}: the next new object starts unassigned`);
    }
    await page.goto(`http://127.0.0.1:${server.address().port}/?kind=phone-new`);
    await page.addStyleTag({ content: "*,*::before,*::after{animation-duration:0s!important;transition-duration:0s!important}" });
    await ready();
    assert.equal(await page.$eval(selector, element => element.value), '');
    assert.equal(await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim() === 'Save extension')), false);
    await page.select(selector, '1102');
    assert.equal(await page.$eval('#phone-line-label', element => element.value), '1102');
    await clickText('New phone'); await ready();
    assert.equal(await page.$eval(selector, element => element.value), '', 'Restarting creation clears its extension draft');
    assert.equal(await page.$eval('#phone-line-label', element => element.value), '');
    await page.select(selector, '1101');
    await page.click('[data-phone-id="phone-1"]'); await ready();
    assert.equal(await page.$eval(selector, element => element.value), '1100');
    await clickText('New phone'); await ready();
    assert.equal(await page.$eval(selector, element => element.value), '', 'Existing and new phone drafts stay separate');
    await page.type('input[placeholder="00:90:8f:00:00:01"]', '020000000012');
    await page.select(selector, '1102');
    await page.$eval('#phone-line-label', input => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'New reception'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await page.evaluate(() => fixture.writes.length), 0);
    await page.$eval('[data-testid="extension-phone"]', element => element.scrollIntoView({ block: 'center' }));
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
      await page.screenshot({ path: path.join(output, `new-phone-${theme}.png`) });
    }
    await page.evaluate(() => { fixture.failSave = true; });
    await clickText('Add phone');
    await page.waitForFunction(() => fixture.notifications.some(value => value.variant === 'error'));
    assert.equal(await page.$eval(selector, element => element.value), '1102');
    await page.evaluate(() => { fixture.failSave = false; });
    await clickText('Add phone');
    await page.waitForSelector('[data-phone-id="created-phone"]'); await ready();
    assert.deepEqual(await page.evaluate(() => fixture.writes.at(-1).body.extensionAssignment), { number: '1102', expectedNumber: null });
    assert.equal(await page.evaluate(() => fixture.writes.at(-1).path), '/api/admin/phones-provisioning/phones');
    assert.equal(await page.$eval(selector, element => element.value), '1102');
    assert.equal(await page.$eval('#phone-line-label', element => element.value), 'New reception');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, checks: ['one main save in all three real forms', 'selection is deferred', 'search preserves selection', 'failed save keeps drafts', 'combined payload and retry', 'clear and cancel', 'phone field order', 'automatic and editable Line Label', 'new users and queues select and save extension in the creation request', 'new users and queues reset and failed-create retry', 'new phone selects and saves extension in the creation request', 'new phone reset and failed-create retry'], output }));
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
