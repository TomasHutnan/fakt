// Compares an English pack (packs/en/<id>.yaml) with its Slovak original (packs/<id>.yaml).
// Slovak is the master: facts must match (error), a changed or missing card is a warning.
import { createHash } from "node:crypto";
import type { Option, Pack, Question } from "../src/content/types.ts";

/** Fingerprint of everything a player reads or that decides the answer. Sources and tags may change freely. */
export function basisOf(q: Question): string {
  const { source: _s, tags: _t, ...rest } = q;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex").slice(0, 8);
}

/** Authoring keys of the English YAML that the game does not need. */
export interface EnglishExtras {
  /** Question id -> fingerprint of the Slovak card it was written from. */
  basis: Record<string, string>;
  /** Question id -> why its facts or options differ from the Slovak card (or why it has none). */
  adapted: Record<string, string>;
  /** Slovak question id -> why there is no English version. */
  omitted: Record<string, string>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function extrasOf(raw: unknown): EnglishExtras {
  const out: EnglishExtras = { basis: {}, adapted: {}, omitted: {} };
  if (!isObj(raw)) return out;
  if (isObj(raw.omitted)) for (const [k, v] of Object.entries(raw.omitted)) out.omitted[k] = String(v ?? "");
  for (const q of Array.isArray(raw.questions) ? raw.questions : []) {
    if (!isObj(q) || typeof q.id !== "string") continue;
    if (q.basis !== undefined) out.basis[q.id] = String(q.basis);
    if (typeof q.adapted === "string" && q.adapted.trim()) out.adapted[q.id] = q.adapted.trim();
  }
  return out;
}

/** Numbers in a text, whatever the language's separators: "1 234,5" and "1,234.5" are both "1234.5". */
export function numbersIn(raw: string, lang: "sk" | "en"): string[] {
  const text = raw.replace(/\b(k?m)[23]\b/g, "$1"); // "km2" is a unit, not a 2
  const t =
    lang === "sk"
      ? text.replace(/(?<!\d)\d{1,3}(?:[\s\u00a0\u202f]\d{3})+(?!\d)/g, (n) => n.replace(/\s/g, "")).replace(/(\d),(?=\d)/g, "$1.")
      : text.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  // A minus counts only before a number that starts a word: "10-20" and "1990 – 1999" are ranges.
  return (t.match(/(?:(?<![^\s(])[-−–])?\d+(?:\.\d+)?/g) ?? []).map((n) => n.replace(/^[−–]/, "-")).sort();
}

// Words that measure something, by canonical name. Counted things ("gólov", "štátov") are not
// listed: whether they are translated well is for the reviewer, not for this check.
const MEASURES: Record<string, string> = Object.fromEntries(
  Object.entries({
    thousand: "tis. tisíc tisíce thousand",
    million: "mil. milión milióny milióna miliónov million",
    billion: "mld. miliarda miliardy miliárd billion",
    year: "rok rokov roky ročne year years yearly",
    month: "mesiac mesiacov month months",
    day: "deň dni dní day days",
    hour: "h hodina hodiny hodín hour hours",
    min: "min min. minúta minúty minút minute minutes",
    s: "s sekunda sekundy sekúnd second seconds",
    mm: "mm", cm: "cm", m: "m meter metre metrov metres", km: "km kilometrov kilometres",
    "km²": "km² km2", "m²": "m² m2", "m³": "m³ m3", ha: "ha hektárov hectares",
    mg: "mg", g: "g gramov grams", kg: "kg", t: "t ton tonne tonnes",
    ml: "ml", l: "l litrov liter litre litres", kcal: "kcal", "°C": "°C", "°": "° degrees stupňov", "%": "% percent",
    W: "W", kW: "kW", MW: "MW", GW: "GW", kWh: "kWh", MWh: "MWh", kB: "kB", MB: "MB", GB: "GB", TB: "TB",
    EUR: "€ eur euro euros", eurocent: "eurocentov cents", USD: "USD $ dolárov dollars", GBP: "GBP £ libier pounds", CZK: "Kč CZK", CSK: "Kčs", SKK: "Sk", BTC: "BTC",
    SHU: "SHU",
  }).flatMap(([name, words]) => [name, ...words.split(" ")].map((w) => [w, name])),
);

/** The measures in a unit, in canonical names: "mil. km2" and "million km²" are both "million km²". */
export function unitKey(unit: string): string {
  return unit
    .replace(/\bm n\. m\./, "m")
    .split(/\s+|\//)
    .map((w) => MEASURES[w] ?? "")
    .filter(Boolean)
    .join(" ");
}

function unitError(sk: string | undefined, en: string | undefined): boolean {
  // A year card ("rok", "rok narodenia") needs no unit in English.
  if (!sk) return !!en;
  if (/^rok( |$)/.test(sk)) return !!en && unitKey(en).replace(/^year$/, "") !== "";
  return !en || unitKey(sk) !== unitKey(en);
}

const options = (q: Question): Option[] =>
  q.type === "pick" ? [...q.correct, ...q.wrong] : q.type === "choice" ? [q.correct, ...q.wrong] : [];

/** Texts of a card in a fixed order, to compare line by line. */
function texts(q: Question): string[] {
  const own = [q.prompt, q.note ?? ""];
  if (q.type === "number" || q.type === "country") return [...own, q.why];
  if (q.type === "map") return [...own, q.place, q.why];
  if (q.type === "order") return [...own, ...q.items.map((i) => [i.text, i.label ?? "", i.why ?? ""].join(" "))];
  return [...own, ...options(q).map((o) => `${o.text} ${o.why}`)];
}

function factErrors(sk: Question, en: Question): string[] {
  if (sk.type !== en.type) return [`type is ${en.type}, the Slovak card is ${sk.type}`];
  const out: string[] = [];
  const same = (what: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${what}: ${JSON.stringify(b)}, the Slovak card has ${JSON.stringify(a)}`);
  };
  same("asOf", sk.asOf, en.asOf);
  if ("unit" in sk || "unit" in en) {
    const [a, b] = [sk, en].map((q) => ("unit" in q ? q.unit : undefined));
    if (unitError(a, b)) same("unit", a, b);
  }
  if (sk.type === "number" && en.type === "number") {
    same("answer", sk.answer, en.answer);
    same("scale", sk.scale, en.scale);
    same("tolerance", sk.tolerance, en.tolerance);
  } else if (sk.type === "order" && en.type === "order") {
    same("direction", sk.direction, en.direction);
    same("item values", sk.items.map((i) => i.value), en.items.map((i) => i.value));
  } else if (sk.type === "pick" && en.type === "pick") {
    same("number of correct options", sk.correct.length, en.correct.length);
    same("number of wrong options", sk.wrong.length, en.wrong.length);
  } else if (sk.type === "map" && en.type === "map") {
    same("map", sk.map, en.map);
    same("coordinates", [sk.lat, sk.lon], [en.lat, en.lon]);
    same("tolerance", sk.tolerance, en.tolerance);
  } else if (sk.type === "country" && en.type === "country") {
    same("map", sk.map, en.map);
    same("country", sk.country, en.country);
  } else if (sk.type === "choice" && en.type === "choice") {
    same("number of wrong options", sk.wrong.length, en.wrong.length);
  }
  return out;
}

export function compareTranslation(sk: Pack, en: Pack, extras: EnglishExtras): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const key of ["category", "adult", "defaultOn", "license"] as const)
    if (sk[key] !== en[key]) errors.push(`${key}: ${en[key]}, the Slovak pack has ${sk[key]}`);
  if ([...(sk.warnings ?? [])].sort().join() !== [...(en.warnings ?? [])].sort().join()) errors.push("warnings differ from the Slovak pack");

  const slovak = new Map(sk.questions.map((q) => [q.id, q]));
  const english = new Set(en.questions.map((q) => q.id));
  for (const q of en.questions) {
    const orig = slovak.get(q.id);
    const adapted = extras.adapted[q.id];
    if (!orig) {
      if (!adapted) errors.push(`${q.id}: no Slovak card has this id (a new English card needs adapted: <why>)`);
      continue;
    }
    if (!extras.basis[q.id]) errors.push(`${q.id}: no basis (run node scripts/stamp-en.ts ${en.id} ${q.id})`);
    else if (extras.basis[q.id] !== basisOf(orig)) warnings.push(`${q.id}: the Slovak card has changed since; update the text, then stamp it again`);
    if (adapted) continue;
    const facts = factErrors(orig, q);
    errors.push(...facts.map((f) => `${q.id}: ${f}`));
    if (facts.length) continue;
    const a = texts(orig);
    const b = texts(q);
    a.forEach((line, i) => {
      const from = numbersIn(line, "sk").join(" ");
      const to = numbersIn(b[i]!, "en").join(" ");
      if (from !== to) warnings.push(`${q.id}: numbers differ: [${from}] → [${to}] in “${b[i]!.slice(0, 80)}”`);
    });
  }
  for (const q of sk.questions)
    if (!english.has(q.id) && !extras.omitted[q.id]) warnings.push(`${q.id}: no English version (translate it, or list it under omitted: with a reason)`);
  for (const id of Object.keys(extras.omitted)) {
    if (english.has(id)) errors.push(`${id}: is both translated and omitted`);
    else if (!slovak.has(id)) warnings.push(`${id}: omitted, but the Slovak pack has no such card`);
  }
  return { errors, warnings };
}
