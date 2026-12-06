import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { HEADSET_DEVICE_CATALOG } from '../lib/headsets/headset-device-catalog.js';

export async function prepareHeadsetArtwork({
  root = fileURLToPath(new URL('../public/images/headsets/', import.meta.url)),
  catalog = HEADSET_DEVICE_CATALOG,
  check = false,
  force = false,
} = {}) {
  const records = (await fs.readFile(path.join(root, 'generation-2026-10-22.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line));
  // Preserve the verified export settings of recent originals; revisions use the last record.
  const qualities = new Map(records.map(record => [record.id, record.retainedRecentArtwork ? 88 : 94]));
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  const rows = [];
  for (const entry of catalog) {
    const source = path.join(root, 'source', `${entry.id}.png`);
    const metadata = await sharp(source).metadata();
    if (!metadata.hasAlpha) throw new Error(`${entry.id}: source must have transparency`);
    const expected = await sharp(source).resize(320, 320, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: qualities.get(entry.id) ?? 94, alphaQuality: 100 }).toBuffer();
    for (const theme of ['light', 'dark']) {
      const destination = path.join(root, theme, `${entry.id}.webp`);
      if (check) {
        const actual = await fs.readFile(destination);
        const image = await sharp(actual).metadata();
        if (image.width !== 320 || image.height !== 320 || !image.hasAlpha) throw new Error(`${entry.id}: invalid ${theme} asset`);
        if (!actual.equals(expected)) throw new Error(`${entry.id}: ${theme} asset does not match its source; regenerate with --force`);
        if (theme === 'dark' && !actual.equals(await fs.readFile(path.join(root, 'light', `${entry.id}.webp`))))
          throw new Error(`${entry.id}: theme geometry differs`);
      } else {
        await fs.mkdir(path.dirname(destination), { recursive: true });
        if (force || !await fs.access(destination).then(() => true, () => false))
          await fs.writeFile(destination, expected);
      }
    }
    rows.push(`<article data-vendor="${entry.vendor}"><h2>${escape(entry.vendorLabel)} · ${escape(entry.name)}</h2><div class="pair"><figure class="light"><img loading="lazy" src="light/${entry.id}.webp" alt="${escape(entry.name)}"><figcaption>Light</figcaption></figure><figure class="dark"><img loading="lazy" src="dark/${entry.id}.webp" alt="${escape(entry.name)}"><figcaption>Dark</figcaption></figure></div></article>`);
  }
  if (!check) await fs.writeFile(path.join(root, 'catalog.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Headset artwork catalog</title><style>body{margin:24px;font:14px system-ui;background:#fafafa;color:#18181b}h1{font-size:26px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:16px}article{border:1px solid #d4d4d8;border-radius:12px;overflow:hidden}h2{font-size:14px;margin:14px}.pair{display:flex}figure{margin:0;width:50%;text-align:center;padding-bottom:10px}.light{background:#f4f4f5;color:#18181b}.dark{background:#3f3f46;color:#fafafa}img{width:100%;height:190px;object-fit:contain}select{margin-bottom:20px;padding:8px}</style><h1>Headset artwork catalog</h1><p>${rows.length} entries · generated product illustrations · reviewed portfolio dated 2026-10-22</p><label>Vendor <select id="vendor"><option value="">All</option><option value="epos">EPOS/Sennheiser</option><option value="jabra">Jabra</option><option value="poly">HP Poly</option></select></label><main>${rows.join('\n')}</main><script>document.getElementById('vendor').addEventListener('change',event=>document.querySelectorAll('article').forEach(card=>card.hidden=!!event.target.value&&card.dataset.vendor!==event.target.value));</script></html>\n`);
  console.log(`${check ? 'Validated' : 'Exported'} ${rows.length} headset artwork entries.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareHeadsetArtwork({ check: process.argv.includes('--check'), force: process.argv.includes('--force') });
}
