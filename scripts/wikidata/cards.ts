// Pure part of the Wikidata generator: turns SPARQL rows into items, applies the fame filter and
// builds draft cards as YAML lines. No network here (see fetch.ts), so it is unit tested.
import type { Category } from "../../src/content/types.ts";
import type { Binding } from "./fetch.ts";

/** mul = Wikidata's language-neutral label (names and titles the same in every language). */
export type Lang = "sk" | "cs" | "mul" | "en" | "qid";
export interface Ref { qid: string; name: string; labelLang: Lang; /** P21 female, for "hral" / "hrala". */ female?: boolean }

export interface Item {
  qid: string;
  name: string;
  /** Language the name came from; anything the topic does not accept gets a FIXME. */
  labelLang: Lang;
  sitelinks: number;
  /** Yearly user pageviews summed over the topic's wikis (0 when not fetched). */
  views: number;
  /** The number the fame filter uses: views or sitelinks, per topic. */
  fame: number;
  value?: number;
  /** Year of the statement used (population), when known. */
  year?: number;
  /** Shown in the comment, does not exclude the item (e.g. "dates 2018–2024"). */
  note?: string;
  inGroup: boolean;
  group?: string;
  rels: Record<string, Ref[]>;
  /** Non-Wikipedia pages about the item (ČSFD, Discogs, MobyGames, IMDb) for the writer to open. */
  links: string[];
  /** Wikipedia article titles by language. */
  wiki: Partial<Record<string, string>>;
  /** Data problems that keep the item out of cards. */
  warnings: string[];
}

export interface Subject extends Ref {
  links: string[];
  /** Yearly sk+cs pageviews of the subject's own article, when fetched: auto subjects are ranked by it. */
  fame?: number;
}

type Who = (i: Item) => string;
export type CardSpec =
  /** "Which are among the N highest": correct = unbroken run of usable items from rank 1, decoys from below. */
  | { kind: "rank"; prompt: string; top: number; gap: number; decoys: number; direction?: "asc" | "desc" }
  /** In-group (e.g. in Slovakia) vs famous items of other groups (neighbouring countries). */
  | { kind: "split"; prompt: string; each: number; whyIn: string; whyOut: (group: string) => string }
  /** Order famous items by value; several cards with disjoint items. minGap: relative, or absolute for year topics. */
  | { kind: "order"; prompt: string; count: number; minGap: number; cards: number; direction: "asc" | "desc" }
  | { kind: "number"; prompt: (name: string) => string; tolerance: number; scale: "log" | "linear"; round: number; cards: number; why: (i: Item, value: string) => string }
  /** "Which of these films did <director> make?": one pick card per subject (a related entity). */
  | { kind: "byRel"; rel: string; prompt: (s: Subject) => string; subjects?: string[]; auto?: { minItems: number; max: number }; each: number; minRelCount?: number; whyIn: Who; whyOut: (i: Item, others: string, female: boolean) => string }
  /** "Order <band>'s albums by year": one order card per subject. */
  | { kind: "orderByRel"; rel: string; prompt: (s: Subject) => string; subjects?: string[]; auto?: { minItems: number; max: number }; count: number; minGap: number; direction: "asc" | "desc" }
  /** "Who directed <film>?": one-of-four, decoys are other subjects of the same era. */
  | { kind: "whoRel"; rel: string; prompt: (name: string) => string; cards: number; minSubjectItems: number; whyIn: Who; whyOut: (subject: string, example: string) => string };

export interface Topic {
  id: string;
  title: string;
  /** Pack category the cards are meant for (only printed in the draft header). */
  category: Category;
  /** SPARQL pattern that binds ?item and optionally ?val (number), ?t (point in time), ?grp/?grpl (group and its sk label). */
  body: string;
  /** Run the query once per country QID, replacing %CTY% (whole-world class scans time out). */
  countries?: string[];
  /** Rows below this many sitelinks are not fetched (keeps big pools under the time limit). */
  fetchMin?: number;
  scale?: number;
  unit?: string;
  decimals?: number;
  /** Values are years: printed without grouping or unit, several dates take the earliest. */
  years?: boolean;
  fame: {
    by: "sitelinks" | "views";
    min: number;
    /** Stricter bar for out-group decoys in split cards. */
    outMin?: number;
    /** Wikis whose pageviews are summed (default sk, cs). */
    wikis?: string[];
    /** Fame at or above tiers[0] = difficulty 1, at or above tiers[1] = 2, below = 3. */
    tiers: [number, number];
  };
  requireSkWiki?: boolean;
  /** Second fame guard: drop items whose value is below this (villages with many sitelinks). */
  minValue?: number;
  /** Groups that count as "in" for split cards (default Slovakia). */
  inGroups?: string[];
  /** Label languages that need no FIXME (default sk; cs is right for Czech titles). */
  labelOk?: Lang[];
  /** Relations to fetch for famous items: name → property (director: P57). */
  rels?: Record<string, string>;
  /** External-id properties of items and of related entities whose pages go into sources. */
  ext?: string[];
  relExt?: string[];
  cards: CardSpec[];
  /** Known data problems, printed with every run. */
  caveats: string[];
}

// ---------------------------------------------------------------- external links

const EXT: Record<string, (id: string) => string> = {
  P2529: (id) => `https://www.csfd.cz/film/${id}/`, // ČSFD film (also series)
  P2605: (id) => `https://www.csfd.cz/tvurce/${id}/`, // ČSFD person
  P345: (id) => `https://www.imdb.com/${id.startsWith("nm") ? "name" : id.startsWith("co") ? "company" : "title"}/${id}/`,
  P1953: (id) => `https://www.discogs.com/artist/${id}`,
  P1954: (id) => `https://www.discogs.com/master/${id}`,
  P11688: (id) => `https://www.mobygames.com/game/${id}/`,
  P4773: (id) => `https://www.mobygames.com/company/${id}/`,
};
export const extProps = Object.keys(EXT);
export const extUrl = (prop: string, id: string) => EXT[prop]?.(id);
export const wdUrl = (qid: string) => `https://www.wikidata.org/wiki/${qid}`;

// ---------------------------------------------------------------- items

const qidOf = (b: { value: string } | undefined) => b?.value.split("/").pop() ?? "";
export const articleTitle = (url: string) => decodeURIComponent(url.split("/wiki/")[1] ?? "");

export function pickLabel(b: Binding, prefix = "l"): { name?: string; lang: Lang } {
  for (const lang of ["sk", "cs", "mul", "en"] as const) {
    // Labels sometimes keep a Wikipedia disambiguation: "Špecialisti (TV seriál)".
    const v = b[`${prefix}${lang}`]?.value.replace(/\s+\([^()]*\)$/, "");
    if (v) return { name: v, lang };
  }
  return { lang: "qid" };
}

export function collectItems(t: Topic, rows: Binding[]): Item[] {
  const byItem = new Map<string, Binding[]>();
  for (const r of rows) {
    const id = qidOf(r.item);
    (byItem.get(id) ?? byItem.set(id, []).get(id)!).push(r);
  }
  const inGroups = t.inGroups ?? ["Q214"];
  const split = t.cards.some((c) => c.kind === "split");
  const items: Item[] = [];
  for (const [qid, rs] of byItem) {
    const first = rs[0]!;
    const warnings: string[] = [];
    let value: number | undefined, year: number | undefined, note: string | undefined;
    // Unknown values come back as blank nodes and odd dates do not parse: both are skipped, not NaN.
    const cands = rs
      .filter((r) => r.val)
      .map((r) => ({ v: Number(r.val!.value) * (t.scale ?? 1), t: r.t ? Date.parse(r.t.value) : NaN }))
      .filter((c) => Number.isFinite(c.v))
      .map((c) => ({ v: c.v, t: Number.isFinite(c.t) ? c.t : -Infinity }));
    if (cands.length && t.years) {
      const ys = [...new Set(cands.map((c) => c.v))].sort((a, b) => a - b);
      value = ys[0];
      if (ys.length > 1) note = `dates ${ys[0]}–${ys[ys.length - 1]}`;
    } else if (cands.length) {
      // Statements with a date beat undated ones, the latest date wins; several values of that vintage take the median,
      // and if they differ by more than 5 % (survey vintages, land vs. total area) the item stays out of cards.
      const latest = Math.max(...cands.map((c) => c.t));
      const same = cands.filter((c) => c.t === latest).map((c) => c.v).sort((a, b) => a - b);
      value = same[Math.floor((same.length - 1) / 2)];
      if (same.length > 1 && same[same.length - 1]! / same[0]! > 1.05)
        warnings.push(`values disagree (${[...new Set(same)].map((v) => Math.round(v * 10) / 10).join(" / ")})`);
      if (Number.isFinite(latest)) year = new Date(latest).getUTCFullYear();
    }
    const label = pickLabel(first);
    const groups = rs.filter((r) => r.grp).map((r) => ({ q: qidOf(r.grp), label: r.grpl?.value }));
    const inGroup = !split || groups.some((g) => inGroups.includes(g.q));
    const outGroup = groups.find((g) => !inGroups.includes(g.q));
    const wiki: Item["wiki"] = {};
    for (const r of rs) for (const k of Object.keys(r)) if (k.startsWith("w") && k.length === 3 && r[k]) wiki[k.slice(1)] = articleTitle(r[k]!.value);
    items.push({
      qid,
      name: label.name ?? qid,
      labelLang: label.lang,
      sitelinks: Number(first.sl!.value),
      views: 0,
      fame: Number(first.sl!.value),
      value,
      year,
      note,
      inGroup,
      group: inGroup ? undefined : outGroup?.label ?? outGroup?.q,
      rels: {},
      links: [],
      wiki,
      warnings,
    });
  }
  return items;
}

export function isFamous(t: Topic, minFame: number): (i: Item) => boolean {
  return (i) =>
    i.warnings.length === 0 &&
    i.fame >= (i.inGroup ? minFame : Math.max(minFame, t.fame.outMin ?? 0)) &&
    (!t.requireSkWiki || !!i.wiki.sk) &&
    (t.minValue === undefined || (i.value ?? -Infinity) >= t.minValue);
}

// ---------------------------------------------------------------- formatting

const NBSP = " ";
export function fmt(v: number, t: Topic): string {
  if (t.years) return String(v);
  const d = t.decimals ?? 0;
  const [int, frac] = v.toFixed(d).split(".");
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return `${grouped}${frac ? "," + frac : ""}${t.unit ? NBSP + t.unit : ""}`;
}
const q = (s: string) => JSON.stringify(s);
export const sentence = (s: string) => (/[.!?]$/.test(s) ? s : s + ".");
const fameTag = (t: Topic, i: Item) => (t.fame.by === "views" ? `pv=${i.views}` : `sl=${i.sitelinks}`);
function tag(t: Topic, i: Item): string {
  const ok = t.labelOk ?? ["sk"];
  const parts = [i.qid, fameTag(t, i)];
  if (!ok.includes(i.labelLang)) parts.push(`FIXME label from ${i.labelLang}`);
  else if (i.labelLang !== "sk") parts.push(`label ${i.labelLang}`);
  if (i.note) parts.push(i.note);
  if (i.links[0]) parts.push(i.links[0]);
  return `  # ${parts.join(" ")}`;
}
export function difficulty(t: Topic, items: Item[]): 1 | 2 | 3 {
  const f = items.map((i) => i.fame).sort((a, b) => a - b)[Math.floor(items.length / 2)] ?? 0;
  return f >= t.fame.tiers[0] ? 1 : f >= t.fame.tiers[1] ? 2 : 3;
}
const joinNames = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} a ${names[names.length - 1]}`);
const sources = (...lists: string[][]) => [...new Set(lists.flat())].join("; ");
const TODAY = new Date().toISOString().slice(0, 7);

export interface Card {
  id: string;
  lines: string[];
  /** Names the card is about (subject or items), for the overlap check against existing packs. */
  about: string[];
}

function head(t: Topic, id: string, type: string, prompt: string, diff: number, src: string, asOf: boolean): string[] {
  const L = [`  - id: ${id}`, `    type: ${type}`, `    prompt: ${q(prompt)}`, `    difficulty: ${diff}`, `    source: ${q(src)}`];
  if (asOf) L.push(`    asOf: ${q(TODAY)}`);
  L.push(`    tags: [draft, wikidata]`);
  return L;
}
const opt = (t: Topic, i: Item, why: string) => `      - { text: ${q(i.name)}, why: ${q(sentence(why))} }${tag(t, i)}`;
/** Facts that change (population, area of a growing list, rankings) need asOf; years of past releases do not. */
const needsAsOf = (t: Topic) => !t.years;

// ---------------------------------------------------------------- value cards

export function rankCard(t: Topic, spec: Extract<CardSpec, { kind: "rank" }>, all: Item[], usable: Set<Item>): Card | null {
  // Ranks count ALL items, famous or not: an unknown item above the line would make a "decoy" true.
  const dir = (spec.direction ?? "desc") === "desc" ? -1 : 1;
  const sorted = all.filter((i) => i.value !== undefined).sort((a, b) => dir * (a.value! - b.value!));
  let top = 0;
  while (top < spec.top && top < sorted.length && usable.has(sorted[top]!)) top++;
  if (top < 3) return null;
  const correct = sorted.slice(0, top);
  const cutoff = correct[top - 1]!.value!;
  const wrong = sorted.slice(top + spec.gap).filter((i) => usable.has(i) && Math.abs(i.value! - cutoff) / Math.abs(cutoff) > 0.01).slice(0, spec.decoys);
  if (correct.length + wrong.length < 10) return null;
  const rank = (i: Item) => sorted.indexOf(i) + 1;
  const id = `${t.id}-rank`;
  const L = head(t, id, "pick", spec.prompt.replace("{top}", String(top)), difficulty(t, [...correct, ...wrong]), sources(correct.flatMap((i) => i.links), [wdUrl(correct[0]!.qid)]), needsAsOf(t));
  L.push(`    correct:`, ...correct.map((i) => opt(t, i, `${fmt(i.value!, t)}, ${rank(i)}. miesto v poradí`)));
  L.push(`    wrong:`, ...wrong.map((i) => opt(t, i, `${fmt(i.value!, t)}, ${rank(i)}. miesto, teda mimo prvých ${top}`)));
  return { id, lines: L, about: [] };
}

export function splitCard(t: Topic, spec: Extract<CardSpec, { kind: "split" }>, items: Item[]): Card | null {
  const byFame = (a: Item, b: Item) => b.fame - a.fame;
  const ins = items.filter((i) => i.inGroup).sort(byFame).slice(0, spec.each);
  // Decoys: round-robin over the other groups so they do not all come from one country.
  const per = new Map<string, Item[]>();
  for (const i of items.filter((i) => !i.inGroup).sort(byFame)) (per.get(i.group ?? "?") ?? per.set(i.group ?? "?", []).get(i.group ?? "?")!).push(i);
  const outs: Item[] = [];
  for (let k = 0; outs.length < spec.each && k < 50; k++) for (const list of per.values()) if (list[k] && outs.length < spec.each) outs.push(list[k]!);
  if (ins.length < 4 || outs.length < 4 || ins.length + outs.length < 10) return null;
  const id = `${t.id}-split`;
  const L = head(t, id, "pick", spec.prompt, difficulty(t, [...ins, ...outs]), sources([wdUrl(ins[0]!.qid)]), false);
  L.push(`    correct:`, ...ins.map((i) => opt(t, i, spec.whyIn)));
  L.push(`    wrong:`, ...outs.map((i) => opt(t, i, spec.whyOut(i.group ?? "iná krajina"))));
  return { id, lines: L, about: [] };
}

/** Greedy over the pool (most famous first): keep items whose value is at least minGap from every kept one. */
export function spacedSet(pool: Item[], count: number, minGap: number, absolute: boolean): Item[] {
  const chosen: Item[] = [];
  for (const i of pool) {
    if (i.value === undefined) continue;
    const far = (c: Item) => (absolute ? Math.abs(c.value! - i.value!) >= minGap : Math.abs(c.value! - i.value!) / Math.max(Math.abs(c.value!), Math.abs(i.value!)) >= minGap);
    if (chosen.every(far)) chosen.push(i);
    if (chosen.length === count) break;
  }
  return chosen;
}

function orderLines(t: Topic, id: string, prompt: string, direction: "asc" | "desc", set: Item[], extraSources: string[]): string[] {
  set.sort((a, b) => (direction === "desc" ? b.value! - a.value! : a.value! - b.value!));
  const L = head(t, id, "order", prompt, difficulty(t, set), sources(extraSources, set.flatMap((i) => i.links.slice(0, 1)), set.map((i) => wdUrl(i.qid))), needsAsOf(t));
  L.splice(3, 0, `    direction: ${direction}`, ...(t.unit && !t.years ? [`    unit: ${q(t.unit)}`] : []));
  L.push(`    items:`);
  const p = 10 ** (t.decimals ?? 0);
  for (const i of set) {
    const label = t.years || !t.unit ? "" : `, label: ${q(fmt(i.value!, t))}`;
    L.push(`      - { text: ${q(i.name)}, value: ${Math.round(i.value! * p) / p}${label}, why: ${q(sentence(`${i.name}: ${fmt(i.value!, t)}`))} }${tag(t, i)}`);
  }
  return L;
}

export function orderCards(t: Topic, spec: Extract<CardSpec, { kind: "order" }>, famous: Item[]): Card[] {
  const out: Card[] = [];
  let pool = famous.filter((i) => i.inGroup).sort((a, b) => b.fame - a.fame);
  for (let n = 1; n <= spec.cards; n++) {
    const set = spacedSet(pool, spec.count, spec.minGap, !!t.years);
    if (set.length < Math.max(4, spec.count - 1)) break;
    pool = pool.filter((i) => !set.includes(i));
    const id = `${t.id}-order-${n}`;
    out.push({ id, lines: orderLines(t, id, spec.prompt, spec.direction, set, []), about: [] });
  }
  return out;
}

export function numberCards(t: Topic, spec: Extract<CardSpec, { kind: "number" }>, famous: Item[]): Card[] {
  const out: Card[] = [];
  const seen = new Set<number>();
  for (const i of famous.filter((i) => i.inGroup && i.value !== undefined).sort((a, b) => b.fame - a.fame)) {
    if (out.length >= spec.cards) break;
    if (seen.has(i.value!)) continue;
    seen.add(i.value!);
    const id = `${t.id}-number-${out.length + 1}`;
    const answer = Math.round(i.value! / spec.round) * spec.round;
    const L = head(t, id, "number", spec.prompt(i.name), difficulty(t, [i]), sources(i.links, [wdUrl(i.qid)]), false);
    L.splice(3, 0, `    answer: ${answer}`, ...(t.unit && !t.years ? [`    unit: ${q(t.unit)}`] : []), `    scale: ${spec.scale}`, `    tolerance: ${spec.tolerance}`);
    if (needsAsOf(t)) L.push(`    asOf: ${q(i.year ? String(i.year) : TODAY)}`);
    L.push(`    why: ${q(sentence(spec.why(i, fmt(i.value!, t))))}${tag(t, i)}`);
    out.push({ id, lines: L, about: [i.name] });
  }
  return out;
}

// ---------------------------------------------------------------- relation cards

/** Subjects of a relation (directors, bands, studios) with the famous items that have them. */
export function subjectsOf(rel: string, famous: Item[], subjectLinks: Map<string, string[]>): Map<string, { s: Subject; items: Item[] }> {
  const m = new Map<string, { s: Subject; items: Item[] }>();
  for (const i of famous)
    for (const r of i.rels[rel] ?? []) {
      const e = m.get(r.qid) ?? m.set(r.qid, { s: { ...r, links: subjectLinks.get(r.qid) ?? [] }, items: [] }).get(r.qid)!;
      e.items.push(i);
    }
  return m;
}

export function chooseSubjects(spec: { subjects?: string[]; auto?: { minItems: number; max: number } }, subs: Map<string, { s: Subject; items: Item[] }>, minItems: number, log: (s: string) => void) {
  const out: { s: Subject; items: Item[] }[] = [];
  for (const qid of spec.subjects ?? []) {
    const e = subs.get(qid);
    if (!e || e.items.length < minItems) log(`subject ${e?.s.name ?? qid} (${qid}) has ${e?.items.length ?? 0} famous items, needs ${minItems}: skipped`);
    else out.push(e);
  }
  if (spec.auto) {
    const ranked = [...subs.values()]
      .filter((e) => e.items.length >= Math.max(minItems, spec.auto!.minItems) && !out.includes(e))
      // A famous person beats one with many films: character actors in 40 films are not who players know.
      .sort((a, b) => (b.s.fame ?? 0) - (a.s.fame ?? 0) || b.items.length - a.items.length || b.items.reduce((s, i) => s + i.fame, 0) - a.items.reduce((s, i) => s + i.fame, 0));
    out.push(...ranked.slice(0, Math.max(0, spec.auto.max - out.length)));
  }
  return out;
}

/** Distance of an item's year from the subject's active years (0 inside): decoys of the same era are more plausible. */
function eraDistance(i: Item, span: [number, number] | null): number {
  if (!span || i.value === undefined) return 0;
  return i.value < span[0] ? span[0] - i.value : i.value > span[1] ? i.value - span[1] : 0;
}
function span(items: Item[]): [number, number] | null {
  const ys = items.map((i) => i.value).filter((v): v is number => v !== undefined);
  return ys.length ? [Math.min(...ys), Math.max(...ys)] : null;
}
const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);

/** used: how often each item was already a decoy in this run, so cards do not all share the same few. */
export function byRelCard(t: Topic, spec: Extract<CardSpec, { kind: "byRel" }>, subject: { s: Subject; items: Item[] }, famous: Item[], used = new Map<string, number>()): Card | null {
  const byFame = (a: Item, b: Item) => b.fame - a.fame;
  const correct = [...subject.items].sort(byFame).slice(0, spec.each);
  const names = new Set(correct.map((i) => i.name));
  const era = t.years ? span(correct) : null;
  // Decoys must have the relation filled in (an item with no director is not known to be someone else's),
  // and with a rich enough list when lists are often incomplete (cast).
  const wrong = famous
    .filter((i) => !subject.items.includes(i) && !names.has(i.name))
    .filter((i) => (i.rels[spec.rel]?.length ?? 0) >= (spec.minRelCount ?? 1))
    // A self-titled decoy ("Lucie" by Lucie) names its own answer.
    .filter((i) => !i.rels[spec.rel]!.some((r) => r.name.toLowerCase() === i.name.toLowerCase()))
    .sort((a, b) => Math.floor(eraDistance(a, era) / 10) - Math.floor(eraDistance(b, era) / 10) || (used.get(a.qid) ?? 0) - (used.get(b.qid) ?? 0) || byFame(a, b))
    .slice(0, spec.each);
  if (correct.length < 3 || wrong.length < 3 || correct.length + wrong.length < 10) return null;
  for (const i of wrong) used.set(i.qid, (used.get(i.qid) ?? 0) + 1);
  const id = `${t.id}-${spec.rel}-${slug(subject.s.name)}`;
  const L = head(t, id, "pick", spec.prompt(subject.s), difficulty(t, correct), sources(subject.s.links, [wdUrl(subject.s.qid)]), false);
  L.push(`    correct:`, ...correct.map((i) => opt(t, i, spec.whyIn(i))));
  L.push(`    wrong:`, ...wrong.map((i) => opt(t, i, whyOutOf(spec, i))));
  return { id, lines: L, about: [subject.s.name] };
}

function whyOutOf(spec: Extract<CardSpec, { kind: "byRel" }>, i: Item): string {
  const shown = i.rels[spec.rel]!.slice(0, 2);
  return spec.whyOut(i, joinNames(shown.map((r) => r.name)), shown.every((r) => r.female));
}

export function orderByRelCard(t: Topic, spec: Extract<CardSpec, { kind: "orderByRel" }>, subject: { s: Subject; items: Item[] }): Card | null {
  const set = spacedSet([...subject.items].sort((a, b) => b.fame - a.fame), spec.count, spec.minGap, !!t.years);
  if (set.length < 4) return null;
  const id = `${t.id}-order-${slug(subject.s.name)}`;
  return { id, lines: orderLines(t, id, spec.prompt(subject.s), spec.direction, set, subject.s.links), about: [subject.s.name] };
}

export function whoRelCards(t: Topic, spec: Extract<CardSpec, { kind: "whoRel" }>, famous: Item[], subs: Map<string, { s: Subject; items: Item[] }>): Card[] {
  const pool = [...subs.values()].filter((e) => e.items.length >= spec.minSubjectItems);
  const out: Card[] = [];
  for (const i of [...famous].sort((a, b) => b.fame - a.fame)) {
    if (out.length >= spec.cards) break;
    const rs = i.rels[spec.rel] ?? [];
    if (rs.length !== 1) continue; // co-directed items make "who" ambiguous
    const right = pool.find((e) => e.s.qid === rs[0]!.qid);
    if (!right) continue;
    const era = t.years && i.value !== undefined ? ([i.value, i.value] as [number, number]) : null;
    const others = pool
      .filter((e) => e !== right && !e.items.includes(i))
      .sort((a, b) => Math.min(...a.items.map((x) => eraDistance(x, era))) - Math.min(...b.items.map((x) => eraDistance(x, era))) || (b.s.fame ?? 0) - (a.s.fame ?? 0) || b.items.length - a.items.length)
      .slice(0, 3);
    if (others.length < 3) continue;
    const id = `${t.id}-who-${slug(i.name)}`;
    const L = head(t, id, "choice", spec.prompt(i.name), difficulty(t, [i]), sources(i.links, right.s.links, [wdUrl(i.qid)]), false);
    L.push(`    correct: { text: ${q(right.s.name)}, why: ${q(sentence(spec.whyIn(i)))} }${tag(t, i)}`);
    L.push(`    wrong:`);
    for (const e of others) {
      const ex = [...e.items].sort((a, b) => b.fame - a.fame)[0]!;
      L.push(`      - { text: ${q(e.s.name)}, why: ${q(sentence(spec.whyOut(e.s.name, ex.name)))} }  # ${e.s.qid}${e.s.labelLang === "sk" ? "" : " label " + e.s.labelLang}`);
    }
    out.push({ id, lines: L, about: [i.name] });
  }
  return out;
}
