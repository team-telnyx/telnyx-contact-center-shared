// Sort the visible names independently of wire IDs and provider preference order.
export function sortSpeechOptions(options, locale) {
  const collator = new Intl.Collator(locale, {sensitivity: "base", numeric: true});
  return [...options].sort((a, b) => collator.compare(a.label, b.label) || collator.compare(a.value, b.value));
}
