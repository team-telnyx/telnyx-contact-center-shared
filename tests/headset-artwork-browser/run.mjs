import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import puppeteer from 'puppeteer';
import { HEADSET_DEVICE_CATALOG } from '../../lib/headsets/headset-device-catalog.js';

const output = process.env.HEADSET_ARTWORK_UI_OUTPUT || '/tmp/headset-artwork-ui';
await fs.mkdir(output, { recursive: true });
const bundle = await build({ entryPoints: ['tests/headset-artwork-browser/entry.jsx'], bundle: true, write: false,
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
for (const entry of HEADSET_DEVICE_CATALOG) for (const asset of Object.values(entry.images))
  assets.set(asset, await fs.readFile(path.join('public', asset)));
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
  for (const vendor of ['epos', 'jabra', 'poly']) {
    const entries = HEADSET_DEVICE_CATALOG.filter(entry => entry.vendor === vendor);
    await page.select('#vendor', vendor);
    await page.waitForFunction(id => document.querySelector('[data-testid=gallery] article')?.dataset.entry === id, {}, entries[0].id);
    await decode('[data-testid=gallery] img');
    assert.equal(await page.$$eval('[data-testid=gallery] img', images => images.length), entries.length * 2);
    for (const entry of entries) {
      const selector = `[data-entry="${entry.id}"]`;
      assert.equal(await page.$eval(selector + ' [data-headset-artwork]', el => el.dataset.headsetArtwork), entry.id);
      assert.equal(await page.$eval(selector + ' img', img => new URL(img.src).pathname), entry.images.light);
    }
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
      await settle();
      const visible = await page.$$eval('[data-testid=gallery] img', images => images.filter(img => getComputedStyle(img).display !== 'none').map(img => new URL(img.src).pathname));
      assert.deepEqual(visible, entries.map(entry => entry.images[theme]));
      await page.screenshot({ path: path.join(output, `${vendor}-${theme}.png`), fullPage: true });
    }
    assert.equal(await page.$$eval('[data-testid=unknown] img', images => images.length), 0);
    assert.ok(await page.$('[data-testid=unknown] svg'));
    results.push({ vendor, entries: entries.length, bothThemesDecoded: true, exactCatalogMapping: true });
  }
  await page.setViewport({ width: 390, height: 844 });
  await settle();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: path.join(output, 'headsets-mobile.png') });
  assert.deepEqual(errors, []);
  // A failed image must render the neutral fallback instead of a broken image.
  await page.setRequestInterception(true);
  page.on('request', request => request.url().includes('/poly-blackwire-3220.webp')
    ? request.respond({ status: 404, body: '' }) : request.continue());
  await page.reload();
  await page.select('#vendor', 'poly');
  await page.waitForSelector('[data-entry="poly-blackwire-3220"] svg');
  assert.equal(await page.$$eval('[data-entry="poly-blackwire-3220"] img', images => images.length), 0);
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ results, mobileOverflow: 'PASS', unknownFallback: 'PASS', failedImageFallback: 'PASS', browserErrors: errors }, null, 2) + '\n');
  console.log(JSON.stringify(results));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') });
  console.error(await page?.evaluate(() => ({ active: document.activeElement?.outerHTML, text: document.body.textContent.slice(0, 2000) })));
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
