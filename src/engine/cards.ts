import type { Option, Pack, Question, QuestionType } from "../content/types.ts";
import { MAPS, type MapId } from "./geo.ts";
import type { CountryMapId } from "./countries.ts";
import { int, shuffle, type Rng } from "./rng.ts";

// A Card is one concrete play of a Question: options drawn and shuffled.

export const PICK_OPTIONS = 10;
export const PICK_MIN_CORRECT = 2;
export const PICK_MAX_CORRECT = 6;
export const ORDER_MIN = 4;
export const ORDER_MAX = 5;

interface CardBase {
  /** packId/questionId */
  key: string;
  packId: string;
  packTitle: string;
  /** Pack version the card was drawn from (missing in games saved before it existed). */
  packVersion?: number;
  prompt: string;
  difficulty: number;
  source: string;
  asOf?: string;
  note?: string;
}

export interface CardOption extends Option {
  correct: boolean;
}

export interface PickCard extends CardBase {
  type: "pick";
  options: CardOption[];
  correctCount: number;
}

export interface OrderCard extends CardBase {
  type: "order";
  direction: "asc" | "desc";
  unit?: string;
  /** Items in display (shuffled) order. */
  items: { text: string; value: number; label: string; why?: string }[];
  /** Indices into items in the correct order. */
  solution: number[];
}

export interface NumberCard extends CardBase {
  type: "number";
  answer: number;
  unit?: string;
  scale: "linear" | "log";
  tolerance: number;
  why: string;
}

export interface ChoiceCard extends CardBase {
  type: "choice";
  options: CardOption[];
}

/** "Higher or lower": the items of an order question one by one, each compared with the one before. */
export interface ChainCard extends CardBase {
  type: "chain";
  /** Whether the values are points in time (earlier/later) or amounts (more/less). */
  words: ChainWords;
  /** In play order; the first one is shown with its value. */
  items: { text: string; value: number; label: string; why?: string }[];
}

export type ChainWords = "time" | "amount";

export interface MapCard extends CardBase {
  type: "map";
  map: MapId;
  place: string;
  lat: number;
  lon: number;
  /** Kilometres off that still count as spot on. */
  tolerance: number;
  why: string;
}

export interface CountryCard extends CardBase {
  type: "country";
  map: CountryMapId;
  /** ISO 3166-1 alpha-2 code of the right country. */
  country: string;
  why: string;
}

export type Card = PickCard | OrderCard | NumberCard | ChoiceCard | ChainCard | MapCard | CountryCard;

/** Cards played step by step: right steps add up, a wrong one ends the turn, and the player may stop any time. */
export function isStepped(type: Card["type"]): boolean {
  return type === "pick" || type === "chain";
}

/** `lang`: the pack's language for labels baked into a card, the UI language elsewhere. */
export function formatNumber(n: number, lang = "sk"): string {
  return n.toLocaleString(lang === "en" ? "en-GB" : "sk-SK", { maximumFractionDigits: 6 });
}

/** A calendar year: by its unit, or, where there is none (English packs leave it out), by its size. */
export const isYear = (n: number, unit?: string) => (unit ? /^(rok|year)(\s|$)/i.test(unit) : Number.isInteger(n) && n >= 1000 && n <= 2100);

/** A card's number: years plainly (1996, not "1 996"), everything else as formatNumber. */
export function formatValue(n: number, lang: string, unit?: string): string {
  return isYear(n, unit) ? String(n) : formatNumber(n, lang);
}

/**
 * Decimal places a guess needs to be able to land within tolerance: 0 when the
 * tolerance is a whole unit or more (log scale: relative to the answer).
 */
export function numberDecimals(card: Pick<NumberCard, "answer" | "scale" | "tolerance">): number {
  const abs = card.scale === "log" ? Math.abs(card.answer) * card.tolerance : card.tolerance;
  if (!(abs > 0) || abs >= 1) return 0;
  return Math.min(6, Math.ceil(-Math.log10(abs) - 1e-9));
}

function cardBase(pack: Pack, q: Question): CardBase {
  return {
    key: `${pack.id}/${q.id}`,
    packId: pack.id,
    packTitle: pack.title,
    packVersion: pack.version,
    prompt: q.prompt,
    difficulty: q.difficulty,
    source: q.source,
    ...(q.asOf ? { asOf: q.asOf } : {}),
    ...(q.note ? { note: q.note } : {}),
  };
}

type OrderQ = Extract<Question, { type: "order" }>;

function labelled(pack: Pack, q: OrderQ, it: OrderQ["items"][number]): OrderCard["items"][number] {
  return {
    text: it.text,
    value: it.value,
    label: it.label ?? (q.unit && !isYear(it.value, q.unit) ? `${formatNumber(it.value, pack.lang)} ${q.unit}` : formatValue(it.value, pack.lang ?? "sk", q.unit)),
    ...(it.why ? { why: it.why } : {}),
  };
}

export function makeCard(pack: Pack, q: Question, rng: Rng): Card {
  const base = cardBase(pack, q);
  switch (q.type) {
    case "pick": {
      const total = Math.min(PICK_OPTIONS, q.correct.length + q.wrong.length);
      // Number of correct options: 2..6, limited by what the question has.
      const lo = Math.max(PICK_MIN_CORRECT, total - q.wrong.length);
      const hi = Math.min(PICK_MAX_CORRECT, q.correct.length, total - PICK_MIN_CORRECT);
      const k = int(rng, lo, Math.max(lo, hi));
      const correct = shuffle(rng, q.correct).slice(0, k).map((o) => ({ ...o, correct: true }));
      const wrong = shuffle(rng, q.wrong).slice(0, total - k).map((o) => ({ ...o, correct: false }));
      return { ...base, type: "pick", options: shuffle(rng, [...correct, ...wrong]), correctCount: k };
    }
    case "order": {
      const n = Math.min(q.items.length, int(rng, ORDER_MIN, ORDER_MAX));
      const chosen = shuffle(rng, q.items).slice(0, n);
      const items = chosen.map((it) => labelled(pack, q, it));
      const dir = q.direction ?? "desc";
      const solution = items
        .map((_, i) => i)
        .sort((a, b) => (dir === "desc" ? items[b].value - items[a].value : items[a].value - items[b].value));
      return { ...base, type: "order", direction: dir, items, solution, ...(q.unit ? { unit: q.unit } : {}) };
    }
    case "number":
      return {
        ...base,
        type: "number",
        answer: q.answer,
        scale: q.scale,
        tolerance: q.tolerance,
        why: q.why,
        ...(q.unit ? { unit: q.unit } : {}),
      };
    case "map":
      return { ...base, type: "map", map: q.map, place: q.place, lat: q.lat, lon: q.lon, tolerance: q.tolerance ?? MAPS[q.map].tolerance, why: q.why };
    case "country":
      return { ...base, type: "country", map: q.map, country: q.country, why: q.why };
    case "choice": {
      const wrong = shuffle(rng, q.wrong).slice(0, 3).map((o) => ({ ...o, correct: false }));
      return { ...base, type: "choice", options: shuffle(rng, [{ ...q.correct, correct: true }, ...wrong]) };
    }
  }
}

/** Items in a chain at most (one shown, the rest guessed). */
export const CHAIN_MAX = 6;

/**
 * "Higher or lower" card from an order question. A random order often puts far-apart items
 * next to each other, which makes the guess too easy, so the best of many shuffles is taken:
 * no step across more than half of the list, the last one between neighbours.
 */
export function makeChainCard(pack: Pack, q: OrderQ, rng: Rng): ChainCard {
  const pool = shuffle(rng, q.items).slice(0, CHAIN_MAX);
  const sorted = pool.map((it) => it.value).sort((a, b) => a - b);
  let items = pool;
  let ease = Infinity;
  for (let i = 0; i < 60 && ease > 0; i++) {
    const next = shuffle(rng, pool);
    const e = chainEase(next.map((it) => sorted.indexOf(it.value)));
    if (e < ease) [items, ease] = [next, e];
  }
  return { ...cardBase(pack, q), type: "chain", words: chainWords(q), items: items.map((it) => labelled(pack, q, it)) };
}

/** 0 = no step gives itself away; `ranks` are positions in the sorted list, in play order. */
export function chainEase(ranks: number[]): number {
  const far = Math.ceil(ranks.length / 2);
  const steps = ranks.slice(1).map((r, i) => r - ranks[i]);
  const excess = steps.reduce((n, d, i) => n + Math.max(0, Math.abs(d) - (i === steps.length - 1 ? 1 : far)), 0);
  const oneWay = steps.every((d) => d > 0) || steps.every((d) => d < 0);
  return excess + (oneWay ? 1 : 0);
}

/** Years, calendar days and film minutes come earlier or later; everything else is more or less. */
function chainWords(q: OrderQ): ChainWords {
  return q.unit ? (/^(rok|year|minúta|minute)(\s|$)/i.test(q.unit) ? "time" : "amount") : q.direction === "asc" || q.items.every((it) => isYear(it.value)) ? "time" : "amount";
}

/** Whether item `step + 1` has a higher value (or comes later) than item `step`. */
export function chainUp(card: ChainCard, step: number): boolean {
  return card.items[step + 1].value > card.items[step].value;
}

/** Guesses that were right. */
export function chainFound(card: ChainCard, guesses: boolean[]): number {
  return guesses.filter((up, i) => up === chainUp(card, i)).length;
}

export interface DeckFilter {
  packIds: string[];
  difficulties: number[];
  types: QuestionType[];
  /** Keys of questions already played; avoided until a pack runs out. */
  seen: Set<string>;
}

export interface DeckEntry {
  pack: Pack;
  question: Question;
}

/** All eligible questions, unseen first, each group shuffled. */
export function buildDeck(packs: Pack[], filter: DeckFilter, rng: Rng): DeckEntry[] {
  const all: DeckEntry[] = [];
  for (const pack of packs) {
    if (!filter.packIds.includes(pack.id)) continue;
    for (const question of pack.questions) {
      if (!filter.difficulties.includes(question.difficulty)) continue;
      if (!filter.types.includes(question.type)) continue;
      all.push({ pack, question });
    }
  }
  const fresh = all.filter((e) => !filter.seen.has(`${e.pack.id}/${e.question.id}`));
  const used = all.filter((e) => filter.seen.has(`${e.pack.id}/${e.question.id}`));
  return [...interleave(shuffle(rng, fresh)), ...interleave(shuffle(rng, used))];
}

/**
 * Avoid two questions from the same pack in a row where possible: always take the
 * earliest entry from another pack than the last one. Linear: the entries skipped
 * on the way are all from one pack and wait in `held` (in order).
 */
export function interleave(entries: DeckEntry[]): DeckEntry[] {
  const out: DeckEntry[] = [];
  const held: DeckEntry[] = [];
  let h = 0;
  let next = 0;
  while (out.length < entries.length) {
    const last = out[out.length - 1]?.pack.id;
    if (h < held.length && held[h].pack.id !== last) {
      out.push(held[h++]);
      continue;
    }
    while (next < entries.length && entries[next].pack.id === last) held.push(entries[next++]);
    if (next < entries.length) out.push(entries[next++]);
    else out.push(held[h++]);
  }
  return out;
}
