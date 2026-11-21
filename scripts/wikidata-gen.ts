// Wikidata card generator (proof of concept): drafts pick / order / number cards from SPARQL.
//
// Usage:
//   npm run wikidata:gen -- --list                      list topics
//   (same as: node scripts/wikidata-gen.ts --list)
//   node scripts/wikidata-gen.ts <topic|all> [options]   (npm run wikidata:gen -- <topic>)
// Options:
//   --min-sitelinks=N   override the topic's fame threshold (Wikipedia/Wikimedia sitelinks)
//   --refresh           ignore the local cache and query Wikidata again
//   --stdout            print YAML to stdout instead of drafts/wikidata-<topic>.yaml
//   --verbose           also list the items that were kept, with their sitelinks
//
// Output is a DRAFT pack (never written to packs/). A human or agent must read every card:
// check that the items are famous enough, the Slovak labels are right (labels that fell back
// to cs/en carry a "FIXME" comment), decoys are really false, and the numbers match the source.
// The generator only proves the pipeline; it does not make a card publishable.
//
// Data: Wikidata (CC0). Responses are cached in .cache/wikidata/ (gitignored); queries run one
// at a time with a pause between them and a generic User-Agent, so reruns do not hit the endpoint.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { validatePack } from "../src/content/validate.ts";

const ROOT = join(import.meta.dirname, "..");
const CACHE_DIR = join(ROOT, ".cache", "wikidata");
const OUT_DIR = join(ROOT, "drafts");
const ENDPOINT = "https://query.wikidata.org/sparql";
const USER_AGENT = "fakt-quiz-wikidata-gen/0.1 (https://github.com/TomasHutnan/fakt)";
const PAUSE_MS = 2000;
/** Rows below this many sitelinks are never fetched (the per-topic threshold is applied on top). */
const FETCH_MIN_SITELINKS = 3;
const TODAY = new Date().toISOString().slice(0, 7);

// ---------------------------------------------------------------- topic table

interface Topic {
  id: string;
  title: string;
  /** Pattern that binds ?item, ?val (number, already normalised), optionally ?t (point in time) and ?cty/?ctyl (country, for split cards). */
  body: string;
  /** Run the query once per country (QIDs), replacing %CTY% in the body: whole-world class scans time out on WDQS. */
  countries?: string[];
  /** Multiply ?val by this (m² to km²). */
  scale?: number;
  /** Rows below this many sitelinks are not even fetched (keeps big topics under the result limit). */
  fetchMin?: number;
  unit: string;
  direction: "asc" | "desc";
  /** Fame filter: minimum Wikimedia sitelinks, and whether an skwiki article is required. */
  minSitelinks: number;
  requireSkWiki?: boolean;
  /** Stricter fame bar for split-card decoys (Slovak items are judged by minSitelinks: Hron has only 50, the Sára has 53 and nobody knows it). */
  outMinSitelinks?: number;
  /** Second fame guard: drop items whose value is below this (Mošovce, a village, has 97 sitelinks). */
  minValue?: number;
  /** Singular noun phrase used in "why" lines, e.g. "m n. m.". */
  decimals?: number;
  pick?:
    | { kind: "rank"; prompt: string; top: number; gap: number; decoys: number }
    | { kind: "split"; prompt: string; each: number; whyIn: string; whyOut: (country: string) => string };
  order?: { prompt: string; count: number; minRelGap: number; cards: number; note?: string };
  number?: { prompt: (name: string) => string; tolerance: number; scale: "log" | "linear"; round: number; cards: number };
  /** Known data problems, printed with the run so a human is not surprised. */
  caveats: string[];
}

const SK = "wd:Q214";

const TOPICS: Topic[] = [
  {
    id: "sk-stity",
    title: "Najvyššie štíty Slovenska",
    body: `?item wdt:P31/wdt:P279* wd:Q8502 ; wdt:P17 ${SK} ; p:P2044 ?st . ?st a wikibase:BestRank ; psn:P2044/wikibase:quantityAmount ?val .`,
    unit: "m n. m.",
    direction: "desc",
    minSitelinks: 12,
    pick: { kind: "rank", prompt: "Ktoré z týchto vrchov patria medzi {top} najvyšších na Slovensku?", top: 6, gap: 1, decoys: 9 },
    order: { prompt: "Zoraď vrchy od najvyššieho.", count: 5, minRelGap: 0.04, cards: 2 },
    number: { prompt: (n) => `Aký vysoký je ${n}?`, tolerance: 0.03, scale: "log", round: 1, cards: 2 },
    caveats: [
      "Sitelinks are a weak fame signal for mountains: minor Tatra summits (Gerlachovská veža, Kasprov vrch) outrank Slovak household names; rank cards need a curated peak list or a human pass.",
      "Border peaks (Rysy) count as 'in Slovakia' via P17; Wikidata gives Rysy 2 501 m, Slovak sources 2 503 m: sources disagree.",
      "Several P2044 statements per mountain (different survey vintages) are common: the median is used and items whose values differ by more than 5 % are kept out of cards.",
      "Rank cards assume Wikidata lists every higher peak; a missing peak would make a decoy wrong. The gap parameter only softens this.",
    ],
  },
  {
    id: "sk-rieky",
    title: "Rieky a Slovensko",
    body: `VALUES ?cty { %CTY% } ?item wdt:P17 ?cty ; wdt:P31 wd:Q4022 ; p:P2043 ?st .
      ?st a wikibase:BestRank ; psn:P2043/wikibase:quantityAmount ?val .
      OPTIONAL { ?cty rdfs:label ?ctyl FILTER(lang(?ctyl) = "sk") }`,
    countries: ["Q214", "Q213", "Q40", "Q28", "Q36", "Q183", "Q212", "Q218", "Q403", "Q215"],
    scale: 1e-3,
    fetchMin: 15,
    unit: "km",
    direction: "desc",
    minSitelinks: 30,
    outMinSitelinks: 65,
    pick: {
      kind: "split",
      prompt: "Ktoré z týchto riek pretekajú Slovenskom?",
      each: 8,
      whyIn: "Preteká alebo tvorí hranicu Slovenska.",
      whyOut: (c) => `Preteká cez ${c}, nie cez Slovensko.`,
    },
    order: {
      prompt: "Zoraď rieky podľa celkovej dĺžky toku (nielen slovenskej časti), od najdlhšej.",
      count: 5,
      minRelGap: 0.08,
      cards: 1,
    },
    caveats: [
      "P2043 length is the WHOLE river (Dunaj 2 850 km), not the Slovak stretch; order prompts say so explicitly.",
      "'Through Slovakia' (P17) also covers rivers that only touch the border (Morava, Dunaj, Tisa): whyIn says so.",
      "Out-group rivers are the famous rivers of the neighbours plus DE/UA/RS/RO; a river with no P17 SK is assumed to not flow through Slovakia.",
    ],
  },
  {
    id: "sk-mesta",
    title: "Najväčšie mestá Slovenska",
    body: `?item wdt:P31/wdt:P279* wd:Q6784672 ; p:P1082 ?st .
      ?st ps:P1082 ?val ; wikibase:rank ?rk . FILTER(?rk != wikibase:DeprecatedRank && ?val >= 10000)
      OPTIONAL { ?st pq:P585 ?t }`,
    fetchMin: 15,
    unit: "obyvateľov",
    direction: "desc",
    minSitelinks: 15,
    requireSkWiki: true,
    minValue: 10000,
    pick: { kind: "rank", prompt: "Ktoré z týchto miest patria medzi {top} najľudnatejších na Slovensku?", top: 8, gap: 1, decoys: 8 },
    order: { prompt: "Zoraď mestá podľa počtu obyvateľov, od najľudnatejšieho.", count: 5, minRelGap: 0.1, cards: 2 },
    number: { prompt: (n) => `Koľko obyvateľov má mesto ${n}?`, tolerance: 0.08, scale: "log", round: 100, cards: 3 },
    caveats: [
      "Several P1082 statements per town: the one with the latest P585 date wins; statements without a date lose to dated ones.",
      "Q515 'city' covers Slovak towns only if they are typed as town/city or a subclass; check for missing towns in the kept list.",
      "Fame filter keeps big towns and tourist towns alike; a town can be famous (Štrbské Pleso is not a town) for non-population reasons.",
    ],
  },
  {
    id: "sk-hrady",
    title: "Hrady a zámky",
    body: `?item wdt:P31/wdt:P279* wd:Q23413 ; wdt:P17 ?cty .
      VALUES ?cty { ${SK} wd:Q213 wd:Q40 wd:Q28 wd:Q36 wd:Q183 }
      OPTIONAL { ?cty rdfs:label ?ctyl FILTER(lang(?ctyl) = "sk") }
      BIND(1 AS ?val)`,
    fetchMin: 5,
    unit: "",
    direction: "desc",
    minSitelinks: 8,
    outMinSitelinks: 45,
    pick: {
      kind: "split",
      prompt: "Ktoré z týchto hradov stoja na Slovensku?",
      each: 8,
      whyIn: "Stojí na území Slovenska.",
      whyOut: (c) => `Stojí v krajine ${c}, nie na Slovensku.`,
    },
    caveats: [
      "Castles without a P17 (only P131) are missing; ruins and palaces are mixed in with castles via P279*.",
      "Historic border changes: a castle in the Kingdom of Hungary era can be tagged with Hungary or Slovakia; check each decoy.",
      "Fame is by sitelinks only: a castle with many translated articles is not necessarily one a Slovak knows.",
    ],
  },
  {
    id: "svet-staty",
    title: "Najväčšie štáty sveta",
    body: `?item wdt:P31 wd:Q3624078 ; p:P2046 ?st . ?st a wikibase:BestRank ; psn:P2046/wikibase:quantityAmount ?val . FILTER NOT EXISTS { ?st pq:P518 [] } FILTER NOT EXISTS { ?item wdt:P576 [] }`,
    scale: 1e-6,
    unit: "km²",
    direction: "desc",
    minSitelinks: 100,
    pick: { kind: "rank", prompt: "Ktoré z týchto štátov patria medzi {top} najväčších na svete podľa rozlohy?", top: 10, gap: 1, decoys: 8 },
    order: { prompt: "Zoraď štáty podľa rozlohy, od najväčšieho.", count: 5, minRelGap: 0.12, cards: 2 },
    number: { prompt: (n) => `Aká je rozloha štátu ${n}?`, tolerance: 0.15, scale: "log", round: 1000, cards: 2 },
    caveats: [
      "Area statements disagree on land vs. total area and on disputed territory; the median is used; countries whose values differ by more than 5 % (disputed or part-statements) are kept out of cards, which can drop famous ones.",
      "Q3624078 'sovereign state' excludes dependencies; check the list if a famous territory (Greenland) is expected.",
    ],
  },
  {
    id: "svet-budovy",
    title: "Najvyššie budovy sveta",
    body: `?item wdt:P31 wd:Q11303 ; wdt:P571 ?inc ; p:P2048 ?st . ?st a wikibase:BestRank ; psn:P2048/wikibase:quantityAmount ?val .
      FILTER(?inc <= NOW()) FILTER NOT EXISTS { ?item wdt:P576 [] }`,
    fetchMin: 15,
    unit: "m",
    direction: "desc",
    minSitelinks: 25,
    pick: { kind: "rank", prompt: "Ktoré z týchto budov patria medzi {top} najvyšších na svete?", top: 8, gap: 1, decoys: 8 },
    order: { prompt: "Zoraď budovy od najvyššej.", count: 5, minRelGap: 0.08, cards: 2 },
    caveats: [
      "Height definitions differ (architectural, to tip, to roof); Wikidata mixes them. Spires and antennas inflate some towers.",
      "Only direct skyscrapers (Q11303) with an inception date in the past (P571) and no demolition date (P576) are queried; masts and towers are out. Even so, unfinished or never-built projects can slip through if their P571 is the start of construction: check each building stands.",
      "Chinese building names are often transliterated in Slovak labels (Šang-chaj chuan-čchiou ťin-žung čung-sin): unusable for players, a human must replace them.",
      "Without a class walk the list misses well-known buildings typed as 'building' or 'tower' only (Eiffelova veža, CN Tower).",
    ],
  },
];

// ---------------------------------------------------------------- Wikidata access

interface Binding { [k: string]: { value: string; type: string } | undefined }

function buildQuery(t: Topic, country?: string): string {
  // Core pattern and fame cut-off run in a sub-select; labels and the skwiki check only for the survivors (keeps it under the 60 s limit).
  return `SELECT ?item ?lsk ?lcs ?len ?sl ?skw ?val ?t ?cty ?ctyl WHERE {
  { SELECT ?item ?sl ?val ?t ?cty ?ctyl WHERE {
    ${country ? t.body.replace("%CTY%", "wd:" + country) : t.body}
    ?item wikibase:sitelinks ?sl . FILTER(?sl >= ${t.fetchMin ?? FETCH_MIN_SITELINKS})
  } }
  OPTIONAL { ?item rdfs:label ?lsk FILTER(lang(?lsk) = "sk") }
  OPTIONAL { ?item rdfs:label ?lcs FILTER(lang(?lcs) = "cs") }
  OPTIONAL { ?item rdfs:label ?len FILTER(lang(?len) = "en") }
  ${t.requireSkWiki ? 'BIND(EXISTS { ?a schema:about ?item ; schema:isPartOf <https://sk.wikipedia.org/> } AS ?skw)' : ''}
}
LIMIT 5000`.replace(/\s+/g, " ");
}

let lastRequest = 0;
async function runQuery(sparql: string, refresh: boolean): Promise<{ rows: Binding[]; cached: boolean }> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = join(CACHE_DIR, createHash("sha256").update(sparql).digest("hex").slice(0, 20) + ".json");
  if (!refresh && existsSync(file)) return { rows: JSON.parse(readFileSync(file, "utf8")), cached: true };
  const wait = lastRequest + PAUSE_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  console.error(`  querying Wikidata (not cached)...`);
  for (let attempt = 1; ; attempt++) {
    lastRequest = Date.now();
    const res = await fetch(`${ENDPOINT}?format=json&query=${encodeURIComponent(sparql)}`, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/sparql-results+json" },
      signal: AbortSignal.timeout(100_000),
    });
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= 3) throw new Error(`Wikidata answered ${res.status}`);
      const retry = Number(res.headers.get("retry-after")) || 10 * attempt;
      console.error(`  Wikidata answered ${res.status}, waiting ${retry} s`);
      await new Promise((r) => setTimeout(r, retry * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`Wikidata answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    let rows: Binding[];
    try {
      rows = ((await res.json()) as { results: { bindings: Binding[] } }).results.bindings;
    } catch {
      throw new Error("Wikidata returned unreadable JSON (query timeout or too large a result?): raise the topic's fetchMin");
    }
    writeFileSync(file, JSON.stringify(rows));
    return { rows, cached: false };
  }
}

// ---------------------------------------------------------------- items

interface Item {
  qid: string;
  name: string;
  /** Language the name came from; anything but sk needs a human. */
  labelLang: "sk" | "cs" | "en" | "qid";
  sitelinks: number;
  skWiki: boolean;
  value: number;
  /** Year of the statement used (population), when known. */
  year?: number;
  inGroup: boolean;
  country?: string;
  warnings: string[];
}

function collectItems(t: Topic, rows: Binding[]): Item[] {
  const byItem = new Map<string, Binding[]>();
  for (const r of rows) {
    const id = r.item!.value.split("/").pop()!;
    (byItem.get(id) ?? byItem.set(id, []).get(id)!).push(r);
  }
  const items: Item[] = [];
  for (const [qid, rs] of byItem) {
    const first = rs[0]!;
    // Value choice: statements with a date beat undated ones, the latest date wins; ties take the largest value.
    const cands = rs.map((r) => ({ v: Number(r.val!.value) * (t.scale ?? 1), t: r.t ? Date.parse(r.t.value) : -Infinity }));
    const latest = [...cands].sort((a, b) => b.t - a.t)[0]!.t;
    const sameVintage = cands.filter((c) => c.t === latest).map((c) => c.v).sort((a, b) => a - b);
    const best = { v: sameVintage[Math.floor((sameVintage.length - 1) / 2)]!, t: latest };
    const warnings: string[] = [];
    // Several values of the same vintage (survey vintages, land vs total area): take the median, and keep the item out of cards if they differ by more than 5 %.
    if (sameVintage.length > 1 && sameVintage[sameVintage.length - 1]! / sameVintage[0]! > 1.05)
      warnings.push(`values disagree (${[...new Set(sameVintage)].map((v) => Math.round(v * 10) / 10).join(" / ")})`);
    const lsk = first.lsk?.value, lcs = first.lcs?.value, len = first.len?.value;
    const name = lsk ?? lcs ?? len ?? qid;
    const countries = rs.filter((r) => r.cty).map((r) => ({ q: r.cty!.value.split("/").pop()!, label: r.ctyl?.value }));
    const inGroup = !t.pick || t.pick.kind !== "split" || countries.some((c) => c.q === "Q214");
    items.push({
      qid,
      name,
      labelLang: lsk ? "sk" : lcs ? "cs" : len ? "en" : "qid",
      sitelinks: Number(first.sl!.value),
      skWiki: t.requireSkWiki ? first.skw?.value === "true" : true, // only checked when the topic requires it (the EXISTS test is slow on WDQS)
      value: best.v,
      year: Number.isFinite(best.t) ? new Date(best.t).getUTCFullYear() : undefined,
      inGroup,
      country: inGroup ? undefined : countries[0]?.label ?? countries[0]?.q,
      warnings,
    });
  }
  return items;
}

const famous = (t: Topic, minSl: number) => (i: Item) => i.warnings.length === 0 && i.sitelinks >= (i.inGroup ? minSl : Math.max(minSl, t.outMinSitelinks ?? 0)) && (!t.requireSkWiki || i.skWiki) && i.value >= (t.minValue ?? -Infinity);

// ---------------------------------------------------------------- formatting

const nbsp = " ";
function fmt(v: number, t: Topic): string {
  const d = t.decimals ?? 0;
  const [int, frac] = v.toFixed(d).split(".");
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, nbsp);
  return `${grouped}${frac ? "," + frac : ""}${t.unit ? nbsp + t.unit : ""}`;
}
const q = (s: string) => JSON.stringify(s);
const fix = (i: Item) => (i.labelLang === "sk" ? "" : `  # FIXME label from ${i.labelLang}`);
const tag = (i: Item) => `  # ${i.qid} sl=${i.sitelinks}${i.skWiki ? "" : " no-skwiki"}${i.warnings.length ? " WARN " + i.warnings.join("; ") : ""}`;
const difficulty = (items: Item[]) => {
  const sl = items.map((i) => i.sitelinks).sort((a, b) => a - b)[Math.floor(items.length / 2)]!;
  return sl >= 80 ? 1 : sl >= 30 ? 2 : 3;
};
const sentence = (s: string) => (s.endsWith(".") ? s : s + ".");

// ---------------------------------------------------------------- card builders (each returns YAML lines)

/**
 * Rank cards ("which are among the N highest"): ranks are counted over ALL Wikidata items, famous or not,
 * otherwise an unknown item above the line would make a "decoy" true. The correct list is the longest
 * unbroken run of usable (famous, unambiguous) items from rank 1, at most p.top; decoys come from below the line.
 */
function pickRank(t: Topic, allSorted: Item[], usable: Set<Item>, n: number): string[] | null {
  const p = t.pick;
  if (!p || p.kind !== "rank") return null;
  let top = 0;
  while (top < p.top && usable.has(allSorted[top]!)) top++;
  if (top < 3) return null;
  const correct = allSorted.slice(0, top);
  const cutoff = correct[top - 1]!.value;
  // Decoys: usable items below the line, skipping the gap and anything within 1 % of the cutoff value.
  const wrong = allSorted.slice(top + p.gap).filter((i) => usable.has(i) && Math.abs(i.value - cutoff) / cutoff > 0.01).slice(0, p.decoys);
  if (correct.length + wrong.length < 10) return null;
  const rank = (i: Item) => allSorted.indexOf(i) + 1;
  const L: string[] = [];
  L.push(`  - id: ${t.id}-pick-${n}`, `    type: pick`, `    prompt: ${q(p.prompt.replace("{top}", String(top)))}`, `    difficulty: ${difficulty([...correct, ...wrong])}`);
  L.push(`    source: ${q(queryUrl(t))}`, `    asOf: ${q(TODAY)}`, `    tags: [draft, wikidata]`, `    correct:`);
  for (const i of correct) L.push(`      - { text: ${q(i.name)}, why: ${q(sentence(`${fmt(i.value, t)}, ${rank(i)}. miesto v poradí`))} }${fix(i)}${tag(i)}`);
  L.push(`    wrong:`);
  for (const i of wrong) L.push(`      - { text: ${q(i.name)}, why: ${q(sentence(`${fmt(i.value, t)}, ${rank(i)}. miesto, teda mimo prvých ${top}`))} }${fix(i)}${tag(i)}`);
  return L;
}

function pickSplit(t: Topic, items: Item[], n: number): string[] | null {
  const p = t.pick;
  if (!p || p.kind !== "split") return null;
  const byFame = (a: Item, b: Item) => b.sitelinks - a.sitelinks;
  const ins = items.filter((i) => i.inGroup).sort(byFame).slice(0, p.each);
  // Decoys: round-robin over the neighbouring countries so they are not all from one place.
  const perCountry = new Map<string, Item[]>();
  for (const i of items.filter((i) => !i.inGroup).sort(byFame)) (perCountry.get(i.country ?? "?") ?? perCountry.set(i.country ?? "?", []).get(i.country ?? "?")!).push(i);
  const outs: Item[] = [];
  for (let k = 0; outs.length < p.each && k < 50; k++)
    for (const list of perCountry.values()) if (list[k] && outs.length < p.each) outs.push(list[k]!);
  if (ins.length < 4 || outs.length < 4) return null;
  const L: string[] = [];
  L.push(`  - id: ${t.id}-pick-${n}`, `    type: pick`, `    prompt: ${q(p.prompt)}`, `    difficulty: ${difficulty([...ins, ...outs])}`);
  L.push(`    source: ${q(queryUrl(t))}`, `    asOf: ${q(TODAY)}`, `    tags: [draft, wikidata]`, `    correct:`);
  for (const i of ins) L.push(`      - { text: ${q(i.name)}, why: ${q(p.whyIn)} }${fix(i)}${tag(i)}`);
  L.push(`    wrong:`);
  for (const i of outs) L.push(`      - { text: ${q(i.name)}, why: ${q(p.whyOut(i.country ?? "iná krajina"))} }${fix(i)}${tag(i)}`);
  return L;
}

/** Greedy: walk the pool by fame, keep items whose value differs from every kept one by minRelGap. */
function pickOrderSet(pool: Item[], count: number, minRelGap: number): Item[] {
  const chosen: Item[] = [];
  for (const i of pool) {
    if (chosen.every((c) => Math.abs(c.value - i.value) / Math.max(Math.abs(c.value), Math.abs(i.value)) >= minRelGap)) chosen.push(i);
    if (chosen.length === count) break;
  }
  return chosen;
}

function orderCard(t: Topic, pool: Item[], n: number): { lines: string[]; used: Item[] } | null {
  const o = t.order;
  if (!o) return null;
  const set = pickOrderSet(pool, o.count, o.minRelGap);
  if (set.length < Math.max(4, o.count - 1)) return null;
  set.sort((a, b) => (t.direction === "desc" ? b.value - a.value : a.value - b.value));
  const L: string[] = [];
  L.push(`  - id: ${t.id}-order-${n}`, `    type: order`, `    prompt: ${q(o.prompt)}`, `    direction: ${t.direction}`);
  if (t.unit) L.push(`    unit: ${q(t.unit)}`);
  L.push(`    difficulty: ${difficulty(set)}`, `    source: ${q(queryUrl(t))}`, `    asOf: ${q(TODAY)}`, `    tags: [draft, wikidata]`, `    items:`);
  const v = (i: Item) => Math.round(i.value * 10 ** (t.decimals ?? 0)) / 10 ** (t.decimals ?? 0);
  for (const i of set)
    L.push(`      - { text: ${q(i.name)}, value: ${v(i)}, label: ${q(fmt(i.value, t))}, why: ${q(sentence(`${i.name}: ${fmt(i.value, t)}`))} }${fix(i)}${tag(i)}`);
  return { lines: L, used: set };
}

function numberCard(t: Topic, i: Item, n: number): string[] | null {
  const m = t.number;
  if (!m) return null;
  const answer = Math.round(i.value / m.round) * m.round;
  const L: string[] = [];
  L.push(`  - id: ${t.id}-number-${n}`, `    type: number`, `    prompt: ${q(m.prompt(i.name))}`, `    answer: ${answer}`);
  if (t.unit) L.push(`    unit: ${q(t.unit)}`);
  L.push(`    scale: ${m.scale}`, `    tolerance: ${m.tolerance}`, `    asOf: ${q(i.year ? String(i.year) : TODAY)}`);
  L.push(`    why: ${q(sentence(`Podľa Wikidat ${fmt(i.value, t)}${i.year ? ` (údaj z roku ${i.year})` : ""}`))}`, `    difficulty: ${difficulty([i])}`);
  L.push(`    source: ${q(`https://www.wikidata.org/wiki/${i.qid}`)}`, `    tags: [draft, wikidata]${fix(i)}${tag(i)}`);
  return L;
}

function queryUrl(t: Topic): string {
  return "https://query.wikidata.org/#" + encodeURIComponent(buildQuery(t, t.countries?.[0]));
}

// ---------------------------------------------------------------- main

async function generate(t: Topic, flags: { minSl?: number; refresh: boolean; verbose: boolean }) {
  const minSl = flags.minSl ?? t.minSitelinks;
  const rows: Binding[] = [];
  let cached = true;
  for (const c of t.countries ?? [undefined]) {
    const r = await runQuery(buildQuery(t, c), flags.refresh);
    rows.push(...r.rows);
    cached &&= r.cached;
  }
  if (rows.length >= 5000) console.error("  WARNING: result hit the 5000-row LIMIT, the list is truncated; raise the topic's fetchMin");
  const all = collectItems(t, rows);
  const keep = famous(t, minSl);
  // Two kept items with the same label (Vysoká 2 559 m and Vysoká 754 m) cannot both be shown: drop them from cards.
  const counts = new Map<string, number>();
  for (const i of all.filter(keep)) counts.set(i.name, (counts.get(i.name) ?? 0) + 1);
  const ambiguous = all.filter((i) => keep(i) && counts.get(i.name)! > 1);
  const kept = all.filter((i) => keep(i) && counts.get(i.name) === 1);
  if (ambiguous.length) console.error(`  ambiguous labels excluded from cards: ${ambiguous.map((i) => `${i.name} (${i.qid})`).join("; ")}`);
  const dropped = all.filter((i) => !keep(i));
  console.error(`\n== ${t.id}: ${rows.length} rows, ${all.length} items (${cached ? "cache" : "fetched"}); fame filter sitelinks>=${minSl}${t.requireSkWiki ? " + skwiki" : ""}: kept ${kept.length}, dropped ${dropped.length}`);
  const show = (i: Item) => `${i.name} [${i.qid} sl=${i.sitelinks}${i.skWiki ? "" : " no-skwiki"}, ${fmt(i.value, t)}${i.inGroup ? "" : ", out: " + i.country}]`;
  if (dropped.length) {
    const top = [...dropped].sort((a, b) => b.sitelinks - a.sitelinks).slice(0, 15);
    console.error(`  dropped (top ${top.length} by fame, closest to the threshold): ${top.map(show).join("; ")}`);
  }
  if (flags.verbose) console.error(`  kept: ${[...kept].sort((a, b) => b.sitelinks - a.sitelinks).map(show).join("; ")}`);
  const fallbacks = kept.filter((i) => i.labelLang !== "sk");
  if (fallbacks.length) console.error(`  label fallbacks (FIXME): ${fallbacks.map((i) => `${i.name} (${i.labelLang}, ${i.qid})`).join("; ")}`);
  const warned = kept.filter((i) => i.warnings.length);
  if (warned.length) console.error(`  data warnings: ${warned.map((i) => `${i.name} ${i.warnings.join(", ")}`).join("; ")}`);
  for (const c of t.caveats) console.error(`  caveat: ${c}`);

  const dir = t.direction === "desc" ? -1 : 1;
    const byFame = [...kept].sort((a, b) => b.sitelinks - a.sitelinks);
  const cards: (string[] | null)[] = [];
  const allSorted = [...all].sort((a, b) => dir * (a.value - b.value));
  cards.push(pickRank(t, allSorted, new Set(kept), 1), pickSplit(t, kept, 1));
  if (t.order) {
    let pool = byFame.filter((i) => i.inGroup);
    for (let n = 1; n <= t.order.cards; n++) {
      const c = orderCard(t, pool, n);
      if (c) pool = pool.filter((i) => !c.used.includes(i));
      cards.push(c?.lines ?? null);
    }
  }
  if (t.number) {
    const seen = new Set<number>();
    let n = 0;
    for (const i of byFame.filter((i) => i.inGroup)) {
      if (n >= t.number.cards) break;
      if (seen.has(i.value)) continue;
      seen.add(i.value);
      const c = numberCard(t, i, ++n);
      if (c) cards.push(c);
    }
  }
  const made = cards.filter((c): c is string[] => c !== null);
  const head = [
    `# DRAFT generated by scripts/wikidata-gen.ts from Wikidata (CC0) on ${new Date().toISOString().slice(0, 10)}.`,
    `# NOT reviewed: every card needs a human/agent pass (fame, Slovak labels, decoys really false, numbers vs source).`,
    `# Comments: "FIXME" = label did not come from skwiki/sk label; "sl" = Wikimedia sitelinks; "WARN" = Wikidata data disagrees.`,
    `id: wikidata-${t.id}-draft`,
    `title: ${q("NÁVRH: " + t.title)}`,
    `description: "Automaticky vygenerovaný návrh z Wikidat. Nepublikovať bez kontroly."`,
    `lang: sk`,
    `defaultOn: false`,
    `author: "wikidata-gen"`,
    `version: 1`,
    `questions:`,
  ];
  const yaml = [...head, ...made.map((c) => c.join("\n"))].join("\n") + "\n";

  const res = validatePack(parse(yaml));
  console.error(`  ${made.length} cards; validator: ${res.pack ? "OK" : "FAILED"}`);
  for (const e of res.errors) console.error(`    error: ${e}`);
  for (const w of res.warnings) console.error(`    warning: ${w}`);
  return { yaml, cards: made.length };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
  const names = args.filter((a) => !a.startsWith("--"));
  if (args.includes("--list") || names.length === 0) {
    console.log("Topics:\n" + TOPICS.map((t) => `  ${t.id.padEnd(14)} ${t.title}`).join("\n") + "\nUsage: node scripts/wikidata-gen.ts <topic|all> [--min-sitelinks=N] [--refresh] [--stdout] [--verbose]");
    return;
  }
  const chosen = names.includes("all") ? TOPICS : TOPICS.filter((t) => names.includes(t.id));
  const unknown = names.filter((n) => n !== "all" && !TOPICS.some((t) => t.id === n));
  if (unknown.length) throw new Error(`unknown topic: ${unknown.join(", ")} (try --list)`);
  const flags = { minSl: flag("min-sitelinks") ? Number(flag("min-sitelinks")) : undefined, refresh: args.includes("--refresh"), verbose: args.includes("--verbose") };
  for (const t of chosen) {
    const { yaml } = await generate(t, flags);
    if (args.includes("--stdout")) process.stdout.write(yaml);
    else {
      mkdirSync(OUT_DIR, { recursive: true });
      const out = join(OUT_DIR, `wikidata-${t.id}.yaml`);
      writeFileSync(out, yaml);
      console.error(`  wrote ${out}`);
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
