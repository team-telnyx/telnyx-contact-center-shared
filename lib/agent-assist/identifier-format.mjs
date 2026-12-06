// Store the optional format in the existing portable validation field.
// Never evaluate a user-provided regular expression. Unknown formats and
// additional free-form rules keep the existing human review requirement.
const prefix = "@identifier ";
export function identifierRules(raw) {
  const text = String(raw ?? "");
  if (!text.startsWith(prefix)) return { mask: "", instructions: text };
  const [first, ...rest] = text.split("\n");
  return { mask: first.slice(prefix.length), instructions: rest.join("\n") };
}
export function withIdentifierMask(mask, instructions = "") {
  return [mask.trim() ? prefix + mask : "", instructions].filter(Boolean).join("\n");
}
export function validMask(mask) {
  if (typeof mask !== "string" || mask.length > 512) return false;
  const variants = mask.split("|");
  return (
    variants.length <= 8 &&
    variants.every((m) => /^[AaX#./_ -]{1,96}$/.test(m) && /^[AaX#]/.test(m) && /[AaX#]$/.test(m))
  );
}
const classes = { A: /[A-Z]/, a: /[a-z]/, X: /[a-zA-Z0-9]/, "#": /[0-9]/ };
export function matchesIdentifier(mask, value) {
  return (
    typeof value === "string" &&
    validMask(mask) &&
    mask
      .split("|")
      .some(
        (m) =>
          m.length === value.length &&
          [...m].every((token, i) => (classes[token] ? classes[token].test(value[i]) : token === value[i])),
      )
  );
}
export function literalIdentifier(item, transcript) {
  if (item.slot_type !== "text") return null;
  const { mask, instructions } = identifierRules(item.slot_validation);
  if (instructions.trim() || !validMask(mask)) return null;
  const text = transcript.trim().replace(/[.!]$/u, "").trim();
  if (/^(?:yes|no|ok|okay|unknown|none|tak|nie)$/iu.test(text)) return null;
  if (matchesIdentifier(mask, text)) return text;
  const restated = /^(?:(?:my|the|our) )?(.+?)(?: is |:\s*)(.+)$/iu.exec(text);
  if (
    restated &&
    restated[1].toLowerCase() === item.label.trim().toLowerCase() &&
    matchesIdentifier(mask, restated[2])
  )
    return restated[2];
  return null;
}

// A correction keyword inside a configured label is not itself a
// correction. Require an exact whole-field declaration on an empty slot.
export function namesOpenIdentifier(items, transcript, slots) {
  const m = /^(?:(?:my|the|our) )?(.+?)(?: is |:\s*)(.+?)[.!]?$/iu.exec(transcript.trim());
  if (!m) return false;
  const fields = items.filter((i) => i.type === "slot" && i.label?.trim().toLowerCase() === m[1].toLowerCase());
  const field = fields[0];
  return (
    fields.length === 1 &&
    field.current_status === "pending" &&
    !field.is_manual_edit &&
    !field.mcp_binding &&
    !field.is_correction &&
    field.slot_name &&
    slots[field.slot_name] == null &&
    literalIdentifier(field, transcript) === m[2]
  );
}

// Separator and case reconstruction is a proposal only. Require the same
// alphanumeric sequence and exactly one output across every allowed mask.
const digitWords = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
export function proposeIdentifier(item, raw) {
  const { mask, instructions } = identifierRules(item.slot_validation);
  if (item.slot_type !== "text" || !validMask(mask) || instructions.trim() || raw.length > 200) return null;
  let text = raw.trim().replace(/[.!]$/u, "").trim();
  const named = /^(?:(?:my|the|our) )?(.+?)(?: is |:\s*)(.+)$/iu.exec(text);
  if (named) {
    if (named[1].toLowerCase() !== item.label.trim().toLowerCase()) return null;
    text = named[2];
  }
  if (
    !/^[a-z0-9][a-z0-9 ._/-]*[a-z0-9]$/i.test(text) ||
    /\b(?:or|and|not|wrong|maybe|about|minus|plus|negative)\b/i.test(text) ||
    /[.]\s+|[-./_]{2}/u.test(text)
  )
    return null;
  const parts = text.replace(/([a-z])dash(?=\d)/gi, "$1-").split(/\s+/u);
  const compact = parts
    .map((t) => {
      const n = digitWords.indexOf(t.toLowerCase());
      if (n >= 0) return String(n);
      return /^(?:dash|hyphen)$/i.test(t) ? "-" : t;
    })
    .join("")
    .replace(/[-./_]/g, "");
  if (!/[0-9]/.test(compact)) return null;
  const results = new Set();
  for (const variant of mask.split("|")) {
    let index = 0,
      candidate = "";
    for (const token of variant) {
      if (!classes[token]) {
        candidate += token;
        continue;
      }
      const ch = compact[index++] ?? "";
      candidate += token === "A" ? ch.toUpperCase() : token === "a" ? ch.toLowerCase() : ch;
    }
    if (index === compact.length && matchesIdentifier(variant, candidate)) results.add(candidate);
  }
  return results.size === 1 ? [...results][0] : null;
}
