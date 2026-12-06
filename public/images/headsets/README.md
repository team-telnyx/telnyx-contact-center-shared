# Headset artwork

Generated with the built-in `image_gen` tool on 2026-10-19, 2026-10-20 and 2026-10-22. These are product illustrations based on visual references, not manufacturer photographs or a hardware compatibility claim. The catalog contains 188 entries: 169 new illustrations and 19 retained recent illustrations (including two USB adapters).

- `source/`: generated PNGs with the reviewed transparent-edge cleanup described below.
- `light/` and `dark/`: 320 × 320 transparent WebP assets used by the application.
- `catalog.html`: side-by-side theme preview for all 188 catalog entries.
- `generation-2026-10-22.jsonl`: portable provenance for all 188 entries, official references and generation revisions; the last record for an ID identifies its final render.
- [Alpha cleanup audit](../device-artwork-alpha-2026-10-22.json): original and cleaned source hashes, dimensions and pixel statistics for the user-approved technical cleanup on 2026-10-22. Original generation dates are retained.
- [Reviewed portfolio](portfolio-2026-10-22.json): 181 model/physical-variant groups from the official EPOS US/GB catalog, Jabra business buy pages, and HP global/regional product pages and commercial portfolio documentation. Twelve of these groups use retained recent artwork; seven other recent entries remain available for existing devices.

Both theme directories intentionally contain the same transparent product render. The `HeadsetArtwork` component supplies a solid neutral light or dark background. This avoids product geometry changing when switching themes. On 2026-10-22, technical alpha cleanup removed background noise, hidden matte RGB and bright edge contamination. White-matte removal is limited to the outermost pixel ring; every pixel at least four pixels inside the original silhouette is unchanged. The source dimensions and device designs are preserved. Both theme exports were rebuilt with Sharp from the cleaned PNGs. Unused manufacturer images from `epos/` have been removed. The application uses only the new artwork.

The portable manifest includes the original generation dates of retained artwork. `generatedPath` is the original generator output filename; `reference-cache/` identifies temporary reference filenames, with official URLs recorded separately. It contains no private home or generator-directory paths and remains available in the public mirror.

`node scripts/prepare-headset-artwork.mjs --check` compares each thumbnail with a fresh export of its source, including the verified quality 88 settings of retained originals and quality 94 for new renders. The last generation manifest record selects the export profile. After regenerating a source, record its new generation; record technical edits separately in the alpha audit without changing the generation date. Run the script with `--force` to replace stale thumbnails.

## Models and references

| Illustration | Reference |
| --- | --- |
| Sennheiser SC230 USB CTRL II | [SC230 reference photograph](https://www.best4systems.de/media/catalog/product/cache/7f9fe02aa86503e0bfcc054c1c99973a/s/e/sennheiser-sc230-usb-ctrl-vl_4.jpg); headset geometry only, without inline controller |
| EPOS / Sennheiser MB Pro 2 | Historical repository reference (removed) `epos/mb-pro-2.png` |
| EPOS BTD 800 USB | Historical repository reference (removed) `epos/btd-800-usb.png` |
| Jabra Evolve2 65 Stereo, black | [Jabra product reference](https://www.jabra.com/supportpages/jabra-evolve2-65) |
| Poly Voyager Focus 2 | [HP product reference](https://jp.ext.hp.com/accessories/business/poly/voyager_focus2_chs/) |
| jabra-pro-930-mono | [Visual reference](https://cdn11.bigcommerce.com/s-u3uxlvxq3h/images/stencil/original/products/3591/20945/930-65-509-105-2__87038.1584427640.jpg?c=1) |
| jabra-evolve-20-stereo | [Visual reference](https://images-na.ssl-images-amazon.com/images/I/41pA98%2BrdEL.jpg) |
| jabra-evolve-40-stereo | [Visual reference](https://rukminim2.flixcart.com/image/832/832/xif0q/headphone/y/a/4/evolve-40-uc-wired-over-the-ear-headset-bluetooth-headset-black-original-imagvcthzrqtmwgx.jpeg?crop=false&q=70) |
| jabra-engage-65-stereo | [Visual reference](https://images.kaina24.lt/8556/46/ausines-jabra-engage-65-stereo-juodos.jpg) |
| epos-sc260-usb-ii | [Visual reference](https://www.speedcomputers.biz/wa-data/public/shop/products/20/85/198520/images/331026/331026.750x0.jpg) |
| epos-sc660-usb | [Visual reference](https://www.bircom.com/cdn/shop/files/IMPACTSC660USBML_B2_3Dview_connectivity_1000x1000_46a056df-79ff-4c79-88f4-7837911f9935.webp?v=1694691130) |
| epos-impact-860 | [Visual reference](https://headsetadvisor.com/cdn/shop/files/Epos_Impact_860.png?v=1721058474&width=1600) |
| epos-adapt-260 | [Visual reference](https://cdn.cs.1worldsync.com/57/bf/57bf6773-55dc-42fc-9476-29bcdac1bd4c.jpg) |
| poly-blackwire-3220 | [Visual reference](https://smarthold.cl/cdn/shop/files/Audifono_Poly_3220_Stereo_Usb_8X228A6.png?v=1783140090&width=416) |
| poly-blackwire-5220 | [Visual reference](https://product.hstatic.net/200000521905/product/8372c88ff9b64b87aacc3e6f01f5f0be_ba57f5624e214216be2872b3fb7cd918_grande.png) |
| poly-voyager-5200 | [Visual reference](https://media.power-cdn.net/images/h-e93d37c756163df628c5c17f27f368fb/products/3265645/3265645_3_1200x1200_w_g.jpg) |
| poly-savi-8220 | [Visual reference](https://cdn.cs.1worldsync.com/f1/8a/f18a856d-7561-4af3-af7a-ee07eec2e466.jpg) |

The original 2026-10-20 selection was expanded on 2026-10-22. The reviewed snapshot covers 56 EPOS, 65 Jabra and 60 HP Poly physical model groups. Separate mono/stereo, ANC, Classic, Flex, Fold and SE bodies receive separate artwork. Certification, connector, regional radio and bundle SKUs share an image only when the headset body is unchanged. Canonical product colors are used, with separate black and white ADAPT E1 images. This is a dated catalog snapshot, not a live stock or support-lifecycle guarantee. Gaming headsets, speakerphones and accessories other than the two existing adapters are outside this business headset catalog.

Legacy generic PRO 930 names retain their mono interpretation; explicit Duo/Stereo labels now select the separate stereo image. Unknown or contradictory variants keep the neutral icon. Artwork matching does not infer a paired headset or enable call control.

The BT600 USB-A and original Voyager Focus UC (B825) illustrations were added after the physical-device session. The USB-C adapter and Focus 2 are different products. BT600 alone does not identify its paired headset: the user can explicitly choose Voyager Focus UC in the advanced panel.

- [BT600 USB-A reference](https://hp.widen.net/content/jh4yya7ffv/png/jh4yya7ffv.png?color=ffffff00&dpi=72&h=600&w=800)
- [Voyager Focus UC reference](https://www.cmp-net.com/shop/img/produkte/43992b.jpg)

## Extending the catalog

Add an exact named model to `lib/headsets/headset-portfolio.js` and record its official source and SKU mapping in the dated portfolio audit. Use the shared style from the generation manifests: square, three-quarter product view, matte materials, soft upper-left key and subtle edge lighting, transparent background, no props or labels. Preserve the model's ear-cup count, headband and microphone geometry. Inspect the render against its exact reference, save its source and both theme assets, and review the preview in both themes. Every new vendor/model must include these assets in the same change, as required by `AGENTS.md`.

Run `node scripts/prepare-headset-artwork.mjs` to export thumbnails and rebuild the gallery, `node scripts/prepare-headset-artwork.mjs --check` to validate the image files, and `node --test tests/headset-catalog.test.mjs` to validate recognition and coverage. The browser fixture is `tests/headset-artwork-browser/run.mjs`.

Inspect edges on contrasting backgrounds, especially white bodies, polished
metal bands, transparent hooks and thin cables. Fully transparent PNG pixels
must contain zero RGB, without low-alpha background noise. Update the alpha
audit after changing an audited source. `tests/hardphone-artwork-alpha.test.mjs`
checks these properties across both device catalogs.

Match named product fields with token boundaries and vendor filtering. An explicit catalog product-number whitelist preserves BTD 800 dongle identification. Do not identify a headset from its serial number or assume which headset is paired to a USB dongle. Ambiguous or unknown variants retain the neutral icon. In particular, the stereo Evolve2 65 artwork requires an explicit stereo model label; it must not represent a mono or Flex variant. Catalog matching never enables call-control capabilities.
