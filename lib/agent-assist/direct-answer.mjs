// Closed grammars only. Unrecognized phrases continue through model analysis.
// Unit aliases never imply conversion, default units or plausible value ranges.
const small =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
export function spokenCount(text) {
  const parts = text.toLowerCase().split(/[ -]/);
  if (parts.length === 1 && small.includes(parts[0])) return small.indexOf(parts[0]);
  const base = tens.indexOf(parts[0]);
  if (base < 2) return null;
  if (parts.length === 1) return base * 10;
  const last = small.indexOf(parts[1]);
  return parts.length === 2 && last > 0 && last < 10 ? base * 10 + last : null;
}

const units = new Map();
for (const group of [
  "kg kilogram kilograms",
  "lb lbs pound pounds",
  "g gram grams",
  "km kilometer kilometers kilometre kilometres",
  "mi mile miles",
  "cm centimeter centimeters centimetre centimetres",
  "mm millimeter millimeters",
  "l liter liters litre litres",
  "ml milliliter milliliters",
  "min minute minutes",
  "h hr hour hours",
]) {
  for (const token of group.split(" ")) units.set(token, group.split(" ")[0]);
}

export function measuredLabel(label) {
  const match = /^(.+?)\s*\(([^()]+)\)\s*$/u.exec(label);
  if (!match) return null;
  const spellings = match[2].toLowerCase().split(/\s*(?:\/|,|\bor\b)\s*/);
  const allowed = spellings.map((t) => units.get(t));
  return allowed.every(Boolean) ? { name: match[1].trim(), allowed, spellings } : null;
}

function quantity(raw) {
  const match = /^(\d+(?:\.\d+)?|[a-z]+(?:[ -][a-z]+)?)\s+([a-z]+)[.!]?$/i.exec(raw.trim());
  if (!match) return null;
  const amount = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(match[1]) ? Number(match[1]) : spokenCount(match[1]);
  const unit = units.get(match[2].toLowerCase());
  return amount !== null && unit ? { amount, unit } : null;
}

// A text field can specify permitted units in its label. Require the
// question to request exactly one of them before canonicalizing locally.
export function directMeasurement(label, question, transcript, normalize) {
  const field = measuredLabel(label);
  const answer = quantity(transcript);
  if (!field || !answer) return null;
  const [subject, asked, extra] = question.split(" in ");
  if (
    extra !== undefined ||
    !asked ||
    units.get(asked) !== answer.unit ||
    subject.replace(/^(?:what is |what s |please give |please state )?(?:the |your )?/u, "") !==
      normalize(field.name)
  )
    return null;
  const index = field.allowed.indexOf(answer.unit);
  if (index < 0 || index !== field.allowed.lastIndexOf(answer.unit)) return null;
  return answer.amount + " " + field.spellings[index];
}

// Ignore only grammatical words, retaining entity qualifiers and word order.
function subject(text) {
  return text
    .replace(/^(?:a|an|the) /u, "")
    .split(" ")
    .filter((t) => !["is", "are", "currently"].includes(t))
    .join(" ");
}

export function polarSubject(text) {
  return subject(text.replace(/^(?:is there|is anyone|does anyone need|do you need|any|is|are) /u, ""));
}

export function matchesPolarSubject(item, phrase, normalize) {
  if (!phrase || item.slot_type !== "boolean") return false;
  if (subject(normalize(item.label)) === phrase) return true;
  // An alias can name the subject of a request, but cannot supply a
  // different predicate such as approval, payment or completion.
  if (!/(?:^| )(?:needed|required|request|requested|wanted)$/u.test(normalize(item.label))) return false;
  const hints = Array.isArray(item.hints) ? item.hints : [];
  return hints.some(
    (h) =>
      typeof h === "string" &&
      /^[\p{L}\p{N} '’-]+$/u.test(h) &&
      normalize(h) === phrase &&
      !/^(yes|no|true|false|tak|nie|نعم|لا)$/u.test(phrase),
  );
}

// A declarative clause must restate the full predicate to establish a positive fact.
// An explicit denial may repeat the exact subject of the adjacent question.
export function polarity(item, clause, question, normalize) {
  const text = normalize(clause);
  if (
    text.startsWith("no ") &&
    question &&
    polarSubject(question) === subject(text.slice(3)) &&
    matchesPolarSubject(item, subject(text.slice(3)), normalize)
  )
    return false;
  if (/\b(?:is|are)\b/u.test(text) && subject(text) === subject(normalize(item.label))) return true;
  return null;
}
