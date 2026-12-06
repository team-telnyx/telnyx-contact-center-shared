import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { VENDOR_MODELS, modelCatalogEntry } from '../lib/hardphones/model-catalog.mjs';

const root = fileURLToPath(new URL('../public', import.meta.url));
const force = process.argv.includes('--force');
const variants = [
  { key: 'thumbnail', width: 160, height: 160, quality: 92 },
  { key: 'preview', width: 640, height: 480, quality: 94 },
];
let written = 0;
for (const [vendor, models] of Object.entries(VENDOR_MODELS)) {
  for (const model of models) {
    const entry = modelCatalogEntry(vendor, model);
    if (!entry?.image) throw new Error(`Missing artwork mapping: ${vendor} ${model}`);
    const source = path.join(root, entry.image);
    await access(source); // A missing original must fail, never silently skip a model.
    for (const { key, width, height, quality } of variants) {
      const target = path.join(root, entry[key]);
      if (!force && await access(target).then(() => true, () => false)) continue;
      await mkdir(path.dirname(target), { recursive: true });
      await sharp(source)
        .resize(width, height, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp({ quality, alphaQuality: 100 })
        .toFile(target);
      written++;
    }
  }
}
console.log(`Prepared ${written} WebP variants; all configured models have source artwork.`);
