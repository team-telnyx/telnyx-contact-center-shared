// Shared phone artwork catalog. Product imagery is independent of CTI capability.
const POLY_UCS_DOCS = "https://docs.poly.com/bundle/poly-ucs-ag-6-4-5/page/r-ucs-supported-phone-models.html";
const POLY_EDGE_DOCS = "https://docs.poly.com/bundle/poly-edge-e-ag-current/page/r-poly-edge-e-supported-features.html";
const AUDIOCODES_DOCS = "https://www.audiocodes.com/library/technical-documents?productFamilyGroup=1639";
const YEALINK_EOL_DOCS = "https://www.yealink.com/en/products_list_18.html";

export const VENDOR_MODELS = {
  polycom: [
    "VVX 101", "VVX 150", "VVX 201", "VVX 250", "VVX 300", "VVX 301", "VVX 310", "VVX 311", "VVX 350",
    "VVX 400", "VVX 401", "VVX 410", "VVX 411", "VVX 450", "VVX 500", "VVX 501", "VVX 600", "VVX 601",
    "CCX 350", "CCX 400", "CCX 500", "CCX 505", "CCX 600", "CCX 700",
    "Edge E100", "Edge E220", "Edge E300", "Edge E320", "Edge E350", "Edge E400", "Edge E450", "Edge E500", "Edge E550",
    "Edge B10", "Edge B20", "Edge B30", "Rove 20", "Rove 30", "Rove 40",
  ],
  yealink: [
    "T19", "T19P", "T19P E2", "T20P", "T21", "T21P", "T21P E2", "T22P", "T23P", "T23G", "T26P", "T27P", "T27G", "T28P", "T29G",
    "T31P", "T33G", "T32G", "T38G", "T40P", "T40G", "T41P", "T41S", "T42G", "T42S", "T43U", "T46G", "T46S", "T46U",
    "T48G", "T48S", "T48U", "T52S", "T53", "T53W", "T54S", "T54W", "T56A", "T57W", "T58A", "T58V", "T58W",
  ],
  audiocodes: ["405", "405HD", "420HD", "425HD", "430HD", "C430HD", "440HD", "445HD", "450HD", "C450HD"],
};

function phoneImage(vendor, model) {
  const prefix = vendor === "polycom" ? "poly" : vendor;
  const filename = `${prefix}-${model.toLowerCase().replaceAll(" ", "-")}`;
  return `/images/hardphones/studio-v2/source/${filename}.png`;
}

function polyDocs(model) {
  return model.startsWith("Edge") ? POLY_EDGE_DOCS : POLY_UCS_DOCS;
}

function yealinkDocs(model) {
  const productDocs = {
    T31P: "https://www.yealink.com/en/product-detail/ip-phone-t31p",
    T33G: "https://www.yealink.com/en/product-detail/ip-phone-t33g",
    T43U: "https://www.yealink.com/en/product-detail/ip-phone-t43u",
    T46U: "https://www.yealink.com/en/product-detail/ip-phone-t46u",
    T48U: "https://www.yealink.com/en/product-detail/ip-phone-t48u",
    T53W: "https://www.yealink.com/en/product-detail/ip-phone-t53w",
    T54W: "https://www.yealink.com/en/product-detail/ip-phone-t54w",
    T57W: "https://www.yealink.com/en/product-detail/ip-phone-t57w",
    T58W: "https://www.yealink.com/en/product-detail/ip-phone-t58w",
  };
  return productDocs[model] || YEALINK_EOL_DOCS;
}

export const PHONE_MODEL_CATALOG = {
  polycom: Object.fromEntries(VENDOR_MODELS.polycom.map((model) => [model, { image: phoneImage("polycom", model), docs: polyDocs(model) }])),
  yealink: Object.fromEntries(VENDOR_MODELS.yealink.map((model) => [model, { image: phoneImage("yealink", model), docs: yealinkDocs(model) }])),
  audiocodes: {
    "405": { image: phoneImage("audiocodes", "405"), docs: AUDIOCODES_DOCS },
    "405HD": { image: phoneImage("audiocodes", "405HD"), docs: "https://www.audiocodes.com/products/ip-phones/405hd-ip-phone" },
    "420HD": { image: phoneImage("audiocodes", "420HD"), docs: AUDIOCODES_DOCS },
    "425HD": { image: phoneImage("audiocodes", "425HD"), docs: "https://www.audiocodes.com/products/ip-phones/425hd-ip-phone" },
    "430HD": { image: phoneImage("audiocodes", "430HD"), docs: AUDIOCODES_DOCS },
    "C430HD": { image: phoneImage("audiocodes", "C430HD"), docs: "https://www.audiocodes.com/products/ip-phones/c430hd-ip-phone" },
    "440HD": { image: phoneImage("audiocodes", "440HD"), docs: AUDIOCODES_DOCS },
    "445HD": { image: phoneImage("audiocodes", "445HD"), docs: "https://www.audiocodes.com/products/ip-phones/445hd-ip-phone" },
    "450HD": { image: phoneImage("audiocodes", "450HD"), docs: AUDIOCODES_DOCS },
    "C450HD": { image: phoneImage("audiocodes", "C450HD"), docs: "https://www.audiocodes.com/products/ip-phones/c450hd-ip-phone" },
  },
};

const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
export function modelCatalogEntry(vendor, model) {
  const vendorKey = ["poly", "polycom", "hp poly"].includes(String(vendor || "").toLowerCase()) ? "polycom" : normalize(vendor);
  const models = PHONE_MODEL_CATALOG[vendorKey] || {};
  const modelKey = normalize(model).replace(/^(polycom|poly|yealink|audiocodes|sip)/, "");
  const match = Object.keys(models).find(name => normalize(name) === modelKey);
  if (!match) return null;
  const entry = models[match];
  return { ...entry, model: match, vendor: vendorKey,
    thumbnail: entry.image?.replace(/(?:\/source)?\/([^/]+)\.png$/, "/thumbnails/$1.webp") || null,
    preview: entry.image?.replace(/(?:\/source)?\/([^/]+)\.png$/, "/previews/$1.webp") || null,
  };
}
