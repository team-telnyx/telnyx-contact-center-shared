# Shared phone artwork

All 91 selectable models use model-specific generated product illustrations from
`studio-v2/`: 39 Poly/Polycom, 42 Yealink and 10 AudioCodes models. The shared
catalog is `lib/hardphones/model-catalog.mjs`. `StationArtwork` serves the same
assets in provisioning, model selection, inventory, login and change-phone views.

The four approved illustrations generated on 2026-10-20 remain the style
reference: Poly VVX 300, Yealink T22P, AudioCodes 420HD and AudioCodes 440HD.
The 2026-10-22 refresh creates 87 separate illustrations: replacements for 64
legacy sets and artwork for 23 previously uncovered models. Superseded phone
originals, thumbnails and previews are removed from the working project.
Manufacturer logos remain separately in `logos/`.

## Files and provenance

- `studio-v2/source/`: generated PNGs with the reviewed transparent-edge cleanup described below.
- `studio-v2/thumbnails/`: 160 × 160 WebP, quality 92, full alpha quality.
- `studio-v2/previews/`: 640 × 480 WebP, quality 94, full alpha quality.
- `studio-v2/generation-2026-10-22.jsonl`: portable provenance for all 91 models, including retained originals, hardware references, prompts, generation dates and revision history. `generatedPath` stores the generator's output filename rather than a private local directory.
- [Alpha cleanup audit](../device-artwork-alpha-2026-10-22.json): source and result hashes, dimensions and pixel statistics for the user-approved technical cleanup on 2026-10-22. Generation dates remain unchanged.

The cleanup removes near-transparent background noise and hidden matte RGB,
limits white-matte removal to the outermost pixel ring, and corrects bright edge
colors from the adjacent product. It preserves all pixels at least four pixels
inside the original silhouette and does not resample the source. Both WebP sizes
were rebuilt from these cleaned PNGs. No superseded PNG copies are kept here.

These are generated illustrations based on hardware references, not manufacturer
photographs or technical drawings. Their presence does not certify CTI support.
Spelling aliases resolve to the same model; unknown devices retain the generic
device icon. The versioned URLs prevent reuse of old cached photographs.

## Adding or updating models

Every vendor/model addition must include its own studio illustration and both
optimized variants in the same change, as required by the project `AGENTS.md`.
Use a verified exact-model hardware reference and the approved studio set as a
style reference. Preserve integrated screens and keys; exclude optional external
accessories, marketing callouts and background residue. Record generation
provenance and visually inspect the result in both UI themes.
Include a contrasting dark background in edge inspection, including white
parts, polished metal and thin cables. Fully transparent source pixels must
contain zero RGB, with no low-alpha background speckles. Record technical edits
separately from generation provenance and update the alpha audit after changing
audited source files.

After saving new sources, create missing variants with:

```sh
node scripts/prepare-phone-artwork.mjs
```

Use `--force` only when intentionally rebuilding existing variants after source
replacement. The script fails if any selectable model has no source image.

```sh
node --test tests/hardphone-artwork.test.mjs
node tests/phone-artwork-browser/run.mjs
```

The coverage test checks every model, dimensions, genuine transparency, distinct
source files, provenance and absence of legacy assets. It is included by the
existing `hardphone-*.test.mjs` CI test pattern. The browser check selects every
model, decodes its thumbnail and preview, captures both themes, and checks mobile
layout and selection. Set `CHROME_PATH` to a local Chrome executable
when needed; screenshots default to `/tmp/phone-artwork-ui`.
