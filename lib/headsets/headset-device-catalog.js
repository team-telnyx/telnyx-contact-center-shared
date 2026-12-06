import { HEADSET_PORTFOLIO } from "./headset-portfolio.js";

const artwork = id => ({ light: `/images/headsets/light/${id}.webp`, dark: `/images/headsets/dark/${id}.webp` });

// Visual identification only. Catalog membership never grants call-control support.
const LEGACY_EPOS_DEVICE_CATALOG = [
  {
    id: "epos-sc230-usb-ctrl-ii", vendor: "epos", vendorLabel: "EPOS/Sennheiser",
    name: "SC230 USB CTRL II", aliases: ["sc230 usb ctrl ii", "sc 230 usb ctrl ii"],
    role: "headset", images: artwork("epos-sc230-usb-ctrl-ii"),
    status: "Call audio", capabilities: [],
  },
  {
    id: "epos-btd-800-usb",
    vendor: "epos",
    vendorLabel: "EPOS",
    name: "BTD 800 USB for Lync",
    aliases: ["btd 800", "btd800", "btd 800 usb", "btd 800 usb for lync", "1000227"],
    productIds: ["1000227"],
    role: "dongle",
    pairedModelIds: ["epos-mb-pro-2"],
    images: artwork("epos-btd-800-usb"),
    status: "Detected by EPOS Connect as the Bluetooth USB dongle",
    capabilities: ["Bluetooth link", "EPOS Connect bridge", "Call-control transport"],
  },
  {
    id: "epos-mb-pro-2",
    vendor: "epos",
    vendorLabel: "EPOS",
    name: "MB Pro 2",
    aliases: ["mb pro 2", "mbpro2", "mobile business pro 2"],
    role: "headset",
    images: artwork("epos-mb-pro-2"),
    status: "Wireless stereo headset paired through BTD 800",
    capabilities: ["Answer / hang up", "Mute", "Battery", "Call audio"],
  },
  {
    id: "epos-sc260-usb-ii", vendor: "epos", vendorLabel: "EPOS/Sennheiser",
    name: "SC260 USB CTRL II / MS II",
    aliases: ["sc260 usb ctrl ii", "sc 260 usb ctrl ii", "sc260 usb ms ii", "sc 260 usb ms ii"],
    role: "headset", images: artwork("epos-sc260-usb-ii"),
  },
  {
    id: "epos-sc660-usb", vendor: "epos", vendorLabel: "EPOS/Sennheiser",
    name: "SC660 USB", aliases: ["sc660 usb", "sc 660 usb"],
    excludedAliases: ["anc"],
    role: "headset", images: artwork("epos-sc660-usb"),
  },
  {
    id: "epos-impact-860", vendor: "epos", vendorLabel: "EPOS",
    name: "IMPACT 860", aliases: ["impact 860"],
    excludedAliases: ["anc"],
    role: "headset", images: artwork("epos-impact-860"),
  },
  {
    id: "epos-adapt-260", vendor: "epos", vendorLabel: "EPOS",
    name: "ADAPT 260", aliases: ["adapt 260"],
    role: "headset", images: artwork("epos-adapt-260"),
  },
];

const RECENT_DEVICE_CATALOG = [
  ...LEGACY_EPOS_DEVICE_CATALOG,
  {
    id: "poly-bt600-usb-a", vendor: "poly", vendorLabel: "Poly/Plantronics",
    name: "BT600 USB-A", aliases: ["bt600", "bt 600"],
    excludedAliases: ["usb c", "usbc"],
    role: "dongle", pairedModelIds: ["poly-voyager-focus-uc", "poly-voyager-5200"],
    images: artwork("poly-bt600-usb-a"),
  },
  {
    id: "poly-voyager-focus-uc", vendor: "poly", vendorLabel: "Poly/Plantronics",
    name: "Voyager Focus UC", aliases: ["voyager focus uc", "voyager focus b825", "plt focus"],
    role: "headset", images: artwork("poly-voyager-focus-uc"),
  },
  {
    id: "jabra-pro-930-mono", vendor: "jabra", vendorLabel: "Jabra",
    name: "PRO 930", aliases: ["pro 930", "pro930"],
    excludedAliases: ["duo", "stereo"],
    role: "headset", images: artwork("jabra-pro-930-mono"),
  },
  {
    id: "jabra-evolve-20-stereo", vendor: "jabra", vendorLabel: "Jabra",
    name: "Evolve 20 Stereo", aliases: ["evolve 20 stereo", "evolve 20 uc stereo", "evolve 20 ms stereo", "evolve20 stereo"],
    excludedAliases: ["mono", "se"],
    role: "headset", images: artwork("jabra-evolve-20-stereo"),
  },
  {
    id: "jabra-evolve-40-stereo", vendor: "jabra", vendorLabel: "Jabra",
    name: "Evolve 40 Stereo", aliases: ["evolve 40 stereo", "evolve 40 uc stereo", "evolve 40 ms stereo", "evolve40 stereo"],
    excludedAliases: ["mono"],
    role: "headset", images: artwork("jabra-evolve-40-stereo"),
  },
  {
    id: "jabra-engage-65-stereo", vendor: "jabra", vendorLabel: "Jabra",
    name: "Engage 65 Stereo", aliases: ["engage 65 stereo", "engage65 stereo"],
    excludedAliases: ["mono", "convertible", "se"],
    role: "headset", images: artwork("jabra-engage-65-stereo"),
  },
  {
    id: "jabra-evolve2-65-stereo", vendor: "jabra", vendorLabel: "Jabra",
    name: "Evolve2 65 Stereo", aliases: ["evolve2 65 stereo", "evolve2 65 uc stereo", "evolve2 65 ms stereo"],
    excludedAliases: ["mono", "flex"],
    role: "headset", images: artwork("jabra-evolve2-65-stereo"),
  },
  {
    id: "poly-blackwire-3220", vendor: "poly", vendorLabel: "Poly/Plantronics",
    name: "Blackwire 3220", aliases: ["blackwire 3220", "blackwire c3220", "c3220", "c 3220"],
    role: "headset", images: artwork("poly-blackwire-3220"),
  },
  {
    id: "poly-blackwire-5220", vendor: "poly", vendorLabel: "Poly/Plantronics",
    name: "Blackwire 5220", aliases: ["blackwire 5220", "blackwire c5220", "c5220", "c 5220"],
    role: "headset", images: artwork("poly-blackwire-5220"),
  },
  {
    id: "poly-voyager-5200", vendor: "poly", vendorLabel: "Poly/Plantronics",
    name: "Voyager 5200", aliases: ["voyager 5200", "v5200"],
    role: "headset", images: artwork("poly-voyager-5200"),
  },
  {
    id: "poly-savi-8220", vendor: "poly", vendorLabel: "Poly/Plantronics",
    name: "Savi 8220", aliases: ["savi 8220", "savi w8220", "savi 8220 uc", "savi 8220 office"],
    role: "headset", images: artwork("poly-savi-8220"),
  },
  {
    id: "poly-voyager-focus-2", vendor: "poly", vendorLabel: "Poly/Plantronics",
    name: "Voyager Focus 2", aliases: ["voyager focus 2", "voyager focus2", "vfocus2"],
    role: "headset", images: artwork("poly-voyager-focus-2"),
  },
];

// Keep recent illustrations and adapter pairing metadata while adding portfolio aliases.
const portfolioById = new Map(HEADSET_PORTFOLIO.map(entry => [entry.id, entry]));
export const HEADSET_DEVICE_CATALOG = [
  ...RECENT_DEVICE_CATALOG.map(entry => {
    const addition = portfolioById.get(entry.id);
    return addition ? { ...entry,
      aliases: [...new Set([...entry.aliases, ...addition.aliases])],
      productIds: [...new Set([...(entry.productIds || []), ...addition.productIds])],
    } : entry;
  }),
  ...HEADSET_PORTFOLIO.filter(entry => !RECENT_DEVICE_CATALOG.some(old => old.id === entry.id))
    .map(entry => ({ ...entry, vendorLabel: { epos: "EPOS/Sennheiser", jabra: "Jabra", poly: "HP Poly" }[entry.vendor],
      role: "headset", images: artwork(entry.id) })),
];
export const EPOS_DEVICE_CATALOG = HEADSET_DEVICE_CATALOG.filter(entry => entry.vendor === "epos");

const normalize = value => String(value || "").toLowerCase()
  .replace(/\+/g, " plus ")
  .replace(/\b(sc|pro|evolve|engage|btd|bt)([0-9]{2,})/g, "$1 $2")
  .replace(/[^a-z0-9]+/g, " ")
  .replace(/\b(?:duo|binaural)\b/g, "stereo")
  .replace(/\b(?:monaural|monoaural)\b/g, "mono")
  .replace(/\bwl\b/g, "wireless")
  .trim().replace(/\s+/g, " ");
const words = value => new Set(normalize(value).split(" ").filter(Boolean));
const variantWords = new Set(["mono", "stereo", "convertible", "anc", "flex", "se", "te", "ii", "iii", "classic", "fold", "white", "black", "plus", "wireless"]);
const indexedCatalog = HEADSET_DEVICE_CATALOG.map(entry => {
  const aliases = entry.aliases.map(words);
  const acceptedVariants = new Set(aliases.flatMap(alias => [...alias].filter(word => variantWords.has(word))));
  return { entry, aliases, acceptedVariants };
});

export function findHeadsetCatalogEntry(device = {}) {
  const safe = device || {};
  const text = normalize([safe.model, safe.productName].filter(Boolean).join(" "));
  const input = words(text);
  // Contradictory device fields cannot be resolved by catalog order or a product ID.
  if (input.has("mono") && input.has("stereo")) return null;
  if (input.has("wired") && input.has("wireless")) return null;
  const explicitVendor = safe.vendor || (/\b(?:jabra)\b/.test(text) ? "jabra"
    : /\b(?:epos|sennheiser)\b/.test(text) ? "epos"
    : /\b(?:poly|plantronics|plt)\b/.test(text) ? "poly" : null);
  const matches = [];
  for (const { entry, aliases, acceptedVariants } of indexedCatalog) {
    if (explicitVendor && explicitVendor !== entry.vendor) continue;
    // SC USB/CTRL generations have different housings; a bare SC model cannot
    // stand in for an unspecified USB variant.
    if (entry.vendor === "epos" && /^epos-(?:impact-)?sc-?\d+$/.test(entry.id)
      && input.has("usb") && !aliases.some(alias => alias.has("usb"))) continue;
    if (entry.excludedAliases?.some(alias => normalize(alias).split(" ").every(word => input.has(word)))) continue;
    if ([...input].some(word => variantWords.has(word) && !acceptedVariants.has(word))) continue;
    const exactProduct = entry.productIds?.includes(String(safe.productId || ""));
    let score = exactProduct ? 10000 : 0;
    for (const alias of aliases) {
      if ([...alias].every(word => input.has(word))) score = Math.max(score, alias.size + [...alias].filter(word => /^\d+$/.test(word)).length * 10);
    }
    if (score) matches.push({ entry, score });
  }
  matches.sort((a, b) => b.score - a.score);
  if (!matches.length || (matches[1] && matches[0].score === matches[1].score)) return null;
  return matches[0].entry;
}

export function getDeviceCatalogForVendor(vendor) {
  return HEADSET_DEVICE_CATALOG.filter(entry => entry.vendor === vendor);
}

export function getPairedHeadsetModels(device) {
  const adapter = findHeadsetCatalogEntry(device);
  return HEADSET_DEVICE_CATALOG.filter(entry => entry.vendor === device?.vendor
    && entry.role === "headset" && adapter?.pairedModelIds?.includes(entry.id));
}

/** Presentation only: a user-selected model never changes endpoint identity or capabilities. */
export function getHeadsetDisplay(device, pairedModelId) {
  const paired = getPairedHeadsetModels(device).find(entry => entry.id === pairedModelId);
  return {
    name: paired?.name || device?.model || device?.productName,
    artworkDevice: paired ? { vendor: paired.vendor, model: paired.name } : device,
    adapterName: paired ? device.model || device.productName : null,
    modelSource: paired ? "user" : "device",
    pairedModelId: paired?.id || "",
  };
}
