import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import puppeteer from 'puppeteer';
import { VENDOR_MODELS, modelCatalogEntry } from '../../lib/hardphones/model-catalog.mjs';

const output = process.env.PHONE_ARTWORK_UI_OUTPUT || '/tmp/phone-artwork-ui';
await fs.mkdir(output, { recursive: true });
const bundle = await build({ entryPoints: ['tests/phone-artwork-browser/entry.jsx'], bundle: true, write: false,
  format: 'iife', platform: 'browser', jsx: 'automatic', alias: { '@': process.cwd() },
  define: { 'process.env.NODE_ENV': '"test"' }, plugins: [{ name: 'next-image-fixture', setup(builder) {
    builder.onResolve({ filter: /^next\/image$/ }, () => ({ path: 'image', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      contents: 'import React from "react";export default function Image({unoptimized,...props}){return <img {...props}/>;}',
      loader: 'jsx', resolveDir: process.cwd(),
    }));
  } }],
});
const css = (await postcss([tailwind({ base: process.cwd() })]).process(
  await fs.readFile('app/globals.css', 'utf8'), { from: path.resolve('app/globals.css') })).css;
const assets = new Map();
for (const [vendor, models] of Object.entries(VENDOR_MODELS)) for (const model of models) {
  const entry = modelCatalogEntry(vendor, model);
  for (const key of ['thumbnail', 'preview']) assets.set(entry[key], await fs.readFile(path.join('public', entry[key])));
}
const server = createServer((request, response) => {
  if (request.url === '/bundle.js') { response.setHeader('Content-Type', 'application/javascript'); return response.end(bundle.outputFiles[0].contents); }
  if (request.url === '/style.css') { response.setHeader('Content-Type', 'text/css'); return response.end(css); }
  if (assets.has(request.url)) { response.setHeader('Content-Type', 'image/webp'); return response.end(assets.get(request.url)); }
  if (request.url !== '/') { response.statusCode = 404; return response.end(); }
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css"></head><body style="background:var(--background)"><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
let page;
const results = [];
try {
  browser = await puppeteer.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(request.url()));
  await page.setViewport({ width: 1200, height: 1100 });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const decode = selector => page.$$eval(selector, images => Promise.all(images.map(image => image.decode())));
  const settle = () => page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => {})));
  });
  for (const [vendor, models] of process.env.PHONE_ARTWORK_SMOKE_ONLY ? [] : Object.entries(VENDOR_MODELS)) {
    await page.select('#vendor', vendor);
    await page.waitForFunction(() => document.querySelector('[data-testid=selection]')?.textContent === 'No model selected');
    await decode('[data-testid=gallery] img');
    assert.equal(await page.$$eval('[data-testid=gallery] img', images => images.length), models.length);
    for (const model of models) {
      await page.waitForSelector('[role=listbox]', { hidden: true });
      await page.click('#model');
      await page.waitForSelector('[role=listbox][data-state=open] [role=option]', { visible: true });
      assert.equal(await page.$$eval('[role=option]', options => options.length), models.length);
      await decode('[role=option] img');
      const option = (await page.$$('[role=option]'))[models.indexOf(model)];
      assert.ok(await option.evaluate((element, name) => element.textContent.includes(name), model), `${vendor} ${model}: option label`);
      await option.click();
      await page.waitForFunction(model => document.querySelector('[data-testid=selection]').textContent === model, {}, model);
      await page.waitForSelector('[role=listbox]', { hidden: true });
      await decode('[data-testid=preview] img');
      assert.equal(await page.$eval('[data-testid=preview] img', image => new URL(image.src).pathname), modelCatalogEntry(vendor, model).preview);
    }
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
      await settle();
      await page.screenshot({ path: path.join(output, `${vendor}-${theme}.png`), fullPage: true });
    }
    results.push({ vendor, models: models.length, allThumbnailsDecoded: true, allPreviewsSelectedAndDecoded: true });
  }
  await page.select('#vendor', 'polycom');
  await page.waitForFunction(() => document.querySelector('[data-testid=selection]')?.textContent === 'No model selected');
  await page.setViewport({ width: 390, height: 844 });
  await page.waitForSelector('[role=listbox]', { hidden: true });
  await page.click('#model');
  await page.waitForSelector('[role=listbox][data-state=open]', { visible: true });
  await (await page.$$('[role=option]')).at(-1).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=selection]').textContent === 'Rove 40');
  await page.waitForSelector('[role=listbox]', { hidden: true });
  await decode('[data-testid=preview] img');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.click('#model');
  await page.waitForSelector('[role=listbox][data-state=open]', { visible: true });
  await settle();
  await page.screenshot({ path: path.join(output, 'model-picker-mobile.png') });
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ results, mobileSelection: 'PASS', mobileOverflow: 'PASS', browserErrors: errors }, null, 2) + '\n');
  console.log(JSON.stringify(results));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') });
  console.error(await page?.evaluate(() => ({ active: document.activeElement?.outerHTML, text: document.body.textContent.slice(0, 2000) })));
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
