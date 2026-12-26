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
      ? text.replace(/(\d)[\s\u00a0\u202f](?=\d{3}(?!\d))/g, "$1").replace(/(\d),(?=\d)/g, "$1.")
      : text.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  // A minus counts only before a number that starts a word: "10-20" and "1990 – 1999" are ranges.
  return (t.match(/(?:(?<![^\s(])[-−–])?\d+(?:\.\d+)?/g) ?? []).map((n) => n.replace(/^[−–]/, "-")).sort();
}

const SCALES: Record<string, string> = { "tis.": "thousand", tisíc: "thousand", "mil.": "million", milión: "million", miliónov: "million", "mld.": "billion", miliárd: "billion" };

/** What a unit measures, comparable across languages: its scale word and symbol. Plain words ("obyvateľov") only count as "a word". */
export function unitKey(unit: string | undefined, lang: "sk" | "en"): string {
  if (!unit || unit === "rok") return ""; // English year cards have no unit
  const u = unit.replace(/\bm n\. m\./, "m").replace(/\b(k?m)([23])\b/g, (_, m: string, n: string) => m + (n === "2" ? "²" : "³"));
  return u
    .split(/\s+/)
    .map((w) => (lang === "sk" ? (SCALES[w] ?? w) : w))
    .map((w) => (/^(thousand|million|billion)$/.test(w) || /^[^\p{L}]+$/u.test(w) || /^°?(k|c|m)?(m|g|l|h|s|t|W|C|Hz)[²³]?(\/(h|s))?$/.test(w) ? w : "word"))
    .filter((w, i, all) => w !== all[i - 1])
    .join(" ");
}

const options = (q: Question): Option[] =>
  q.type === "pick" ? [...q.correct, ...q.wrong] : q.type === "choice" ? [q.correct, ...q.wrong] : [];

/** Texts of a card in a fixed order, to compare line by line. */
function texts(q: Question): string[] {
  const own = [q.prompt, q.note ?? ""];
  if (q.type === "number") return [...own, q.why];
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
    if (unitKey(a, "sk") !== unitKey(b, "en")) same("unit", a, b);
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
