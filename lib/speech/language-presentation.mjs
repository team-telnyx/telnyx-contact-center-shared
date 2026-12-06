import { languages } from "../languages.js";

const codesByName = new Map(languages.map(({code, name}) => [name.toLowerCase(), code]));
// A few providers use English names or aliases rather than BCP 47 tags on the wire.
for (const [name, code] of Object.entries({
  "chinese,yue": "yue-HK", "filipino": "fil-PH", "nynorsk": "nn-NO", "māori": "mi-NZ",
})) codesByName.set(name, code);
const flagsByCode = new Map(languages.map(({code, flag}) => [code, flag]));

function countryFlag(region) {
  if (!/^[A-Z]{2}$/.test(region || "")) return null;
  return String.fromCodePoint(...[...region].map(char => 0x1f1e6 + char.charCodeAt(0) - 65));
}

export function languageOptionPresentation(option, uiLocale) {
  const value = String(option.value || "");
  if (["auto", "any", "multi"].includes(value)) return option;
  const code = codesByName.get(value.toLowerCase()) || value.replaceAll("_", "-");
  try {
    const locale = new Intl.Locale(code);
    const flag = countryFlag(locale.region) || flagsByCode.get(locale.language) ||
      countryFlag(locale.maximize().region) || option.flag;
    const label = option.label === value && !codesByName.has(value.toLowerCase())
      ? new Intl.DisplayNames(uiLocale, {type: "language"}).of(locale.baseName) : option.label;
    return {...option, flag, label};
  } catch {
    return option;
  }
}
