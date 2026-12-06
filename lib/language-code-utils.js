export function normalizeLanguageCode(language, { fallback = null, preserveAuto = true } = {}) {
  const value = String(language || "").trim();
  if (!value) return fallback;

  const lower = value.replace(/_/g, "-").toLowerCase();
  if (preserveAuto && (lower === "auto" || lower === "multi" || lower === "auto-detect")) {
    return lower === "auto-detect" ? "auto_detect" : lower;
  }
  if (!preserveAuto && (lower === "auto" || lower === "multi" || lower === "auto-detect" || lower === "auto_detect")) {
    return fallback;
  }

  const base = lower.split("-")[0];
  return base || fallback;
}

export function normalizeSttLanguageCode(language, { supportedCodes = [], fallback = "en" } = {}) {
  const normalizedSupported = (supportedCodes || []).map((code) => String(code || "").trim()).filter(Boolean);
  const value = String(language || "").trim();
  if (!value) return fallback;

  if (normalizedSupported.includes(value)) return value;

  const lower = value.replace(/_/g, "-").toLowerCase();
  const exact = normalizedSupported.find((code) => code.toLowerCase() === lower);
  if (exact) return exact;

  // Accept saved aliases without falling back to English when a catalog uses
  // another spelling for the same automatic mode.
  if (["auto", "multi", "auto-detect"].includes(lower)) {
    const automatic = normalizedSupported.find((code) => ["auto", "multi", "auto_detect", "auto-detect"].includes(code));
    if (automatic) return automatic;
  }

  const base = normalizeLanguageCode(lower, { fallback: null });
  if (base && normalizedSupported.includes(base)) return base;
  const preferredRegion = { ar: "ar-SA", de: "de-DE", en: "en-US", es: "es-ES", fr: "fr-FR", nl: "nl-NL", pt: "pt-PT" }[base];
  if (preferredRegion && normalizedSupported.includes(preferredRegion)) return preferredRegion;
  if (normalizeLanguageCode(fallback) === base && normalizedSupported.includes(fallback)) return fallback;
  const regional = normalizedSupported.find((code) => code.toLowerCase().split("-")[0] === base);
  if (regional) return regional;

  return fallback;
}
