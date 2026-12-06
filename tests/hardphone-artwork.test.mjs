import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { VENDOR_MODELS, PHONE_MODEL_CATALOG, modelCatalogEntry } from '../lib/hardphones/model-catalog.mjs';

const assetRoot = new URL('../public/images/hardphones/', import.meta.url);
const publicFile = source => new URL(`../public${source}`, import.meta.url);

test('every selectable phone has its own studio source, transparent thumbnail and preview', async () => {
  assert.deepEqual(Object.keys(PHONE_MODEL_CATALOG).sort(), Object.keys(VENDOR_MODELS).sort());
  const hashes = new Set();
  for (const [vendor, models] of Object.entries(VENDOR_MODELS)) {
    assert.deepEqual(Object.keys(PHONE_MODEL_CATALOG[vendor]).sort(), [...models].sort());
    for (const model of models) {
      const entry = modelCatalogEntry(vendor, model);
      assert.ok(entry, `${vendor} ${model}: missing catalog entry`);
      assert.match(entry.image, /^\/images\/hardphones\/studio-v2\/source\/[^/]+\.png$/);
      for (const [key, dimensions] of [['image', null], ['thumbnail', [160, 160]], ['preview', [640, 480]]]) {
        const buffer = await readFile(publicFile(entry[key]));
        const metadata = await sharp(buffer).metadata();
        assert.equal(metadata.hasAlpha, true, `${entry[key]}: alpha channel missing`);
        if (dimensions) {
          assert.equal(metadata.format, 'webp');
          assert.deepEqual([metadata.width, metadata.height], dimensions, entry[key]);
        } else {
          assert.equal(metadata.format, 'png');
          assert.ok(Math.min(metadata.width, metadata.height) >= 1024, entry.image);
          const hash = createHash('sha256').update(buffer).digest('hex');
          assert.ok(!hashes.has(hash), `${vendor} ${model}: another model's source was reused`);
          hashes.add(hash);
        }
        const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        let transparent = 0;
        let opaque = 0;
        for (let i = 3; i < data.length; i += info.channels) {
          if (data[i] === 0) transparent++;
          if (data[i] >= 240) opaque++;
        }
        assert.ok(transparent > info.width * info.height * 0.05, `${entry[key]}: missing transparent background`);
        assert.ok(opaque > info.width * info.height * 0.05, `${entry[key]}: empty artwork`);
        for (const pixel of [0, info.width - 1, (info.height - 1) * info.width, info.width * info.height - 1]) {
          // Generated PNG alpha can contain one or two quantization levels above zero.
          assert.ok(data[pixel * info.channels + 3] <= 2, `${entry[key]}: nontransparent corner`);
        }
      }
    }
  }
});

test('studio files and generation provenance cover exactly the selectable models', async () => {
  const expected = Object.entries(VENDOR_MODELS).flatMap(([vendor, models]) => models.map(model =>
    modelCatalogEntry(vendor, model).image.split('/').at(-1).replace(/\.png$/, ''))).sort();
  const records = [];
  for (const name of await readdir(new URL('studio-v2/', assetRoot))) {
    if (!/^generation.*\.jsonl?$/.test(name)) continue;
    const contents = await readFile(new URL(`studio-v2/${name}`, assetRoot), 'utf8');
    records.push(...(name.endsWith('.jsonl') ? contents.trim().split('\n').map(line => JSON.parse(line)) : JSON.parse(contents).assets));
  }
  assert.deepEqual([...new Set(records.map(asset => asset.id))].sort(), expected);
  for (const asset of records) assert.ok(asset.prompt && asset.generatedPath, asset.id);
  for (const [directory, extension] of [['source', '.png'], ['thumbnails', '.webp'], ['previews', '.webp']]) {
    const files = (await readdir(new URL(`studio-v2/${directory}/`, assetRoot))).sort();
    assert.deepEqual(files, expected.map(id => id + extension).sort(), `${directory}: missing or obsolete artwork`);
  }
  const rootFiles = await readdir(assetRoot);
  assert.deepEqual(rootFiles.filter(name => /\.(png|jpe?g|webp)$/i.test(name)), [], 'Legacy phone originals remain');
  assert.ok(!rootFiles.includes('thumbnails') && !rootFiles.includes('previews'), 'Legacy variant directories remain');
});
