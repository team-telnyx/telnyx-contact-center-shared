import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { PHONE_MODEL_CATALOG } from '../lib/hardphones/model-catalog.mjs';
import { HEADSET_DEVICE_CATALOG } from '../lib/headsets/headset-device-catalog.js';

const root = new URL('../', import.meta.url);
const report = JSON.parse(await readFile(new URL('public/images/device-artwork-alpha-2026-10-22.json', root), 'utf8'));

test('alpha cleanup provenance covers every current phone and headset source', () => {
  const expected = [
    ...Object.values(PHONE_MODEL_CATALOG).flatMap(models => Object.values(models).map(entry => `public${entry.image}`)),
    ...HEADSET_DEVICE_CATALOG.map(entry => `public/images/headsets/source/${entry.id}.png`),
  ].sort();
  assert.deepEqual(report.assets.map(entry => entry.file).sort(), expected);
  assert.doesNotMatch(JSON.stringify(report), /\/Users\/|\/tmp\/|\/private\//);
});

test('cleaned PNGs have no hidden matte RGB or near-transparent background noise', async () => {
  for (const entry of report.assets) {
    const buffer = await readFile(new URL(entry.file, root));
    assert.equal(createHash('sha256').update(buffer).digest('hex'), entry.resultSha256, entry.file);
    const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [entry.width, entry.height], entry.file);
    let hiddenMatte = 0;
    let nearTransparentNoise = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      if (alpha === 0 && data[i] + data[i + 1] + data[i + 2] !== 0) hiddenMatte++;
      if (alpha > 0 && alpha <= 8) nearTransparentNoise++;
    }
    assert.equal(hiddenMatte, 0, `${entry.file}: hidden matte RGB`);
    assert.equal(nearTransparentNoise, 0, `${entry.file}: near-transparent noise`);
  }
});
