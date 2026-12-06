import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareHeadsetArtwork } from '../scripts/prepare-headset-artwork.mjs';

const assets = new URL('../public/images/headsets/', import.meta.url);

for (const [id, retainedRecentArtwork] of [['epos-sc230-usb-ctrl-ii', true], ['epos-adapt-360', false]]) {
  test(`artwork validation rejects stale thumbnails after replacing ${id}'s source`, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'headset-export-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    for (const directory of ['source', 'light', 'dark']) await mkdir(path.join(root, directory));
    await copyFile(new URL(`source/${id}.png`, assets), path.join(root, 'source', `${id}.png`));
    for (const theme of ['light', 'dark'])
      await copyFile(new URL(`${theme}/${id}.webp`, assets), path.join(root, theme, `${id}.webp`));
    const records = [{ id, retainedRecentArtwork }];
    const manifest = path.join(root, 'generation-2026-10-22.jsonl');
    await writeFile(manifest, records.map(record => JSON.stringify(record)).join('\n') + '\n');
    const catalog = [{ id, vendor: 'epos', vendorLabel: 'EPOS', name: id }];
    await prepareHeadsetArtwork({ root, catalog, check: true });

    // Both old thumbnails still decode, have alpha and agree with each other.
    // Replacing only the source must nevertheless fail the read-only check.
    const original = await readFile(path.join(root, 'light', `${id}.webp`));
    await copyFile(new URL('source/epos-adapt-560-ii.png', assets), path.join(root, 'source', `${id}.png`));
    await assert.rejects(prepareHeadsetArtwork({ root, catalog, check: true }), /asset does not match its source/);
    for (const theme of ['light', 'dark'])
      assert.deepEqual(await readFile(path.join(root, theme, `${id}.webp`)), original, '--check must not rewrite assets');

    // The latest generation record overrides the retained-original profile.
    records.push({ id });
    await writeFile(manifest, records.map(record => JSON.stringify(record)).join('\n') + '\n');
    await prepareHeadsetArtwork({ root, catalog, force: true });
    await prepareHeadsetArtwork({ root, catalog, check: true });
    assert.notDeepEqual(await readFile(path.join(root, 'light', `${id}.webp`)), original);
  });
}
