// Topic table of the Wikidata generator. A topic is a pool of items (one SPARQL pattern), a fame filter
// and the cards to draft from it. Culture topics feed the roadmap's culture packs; geography topics are
// the first proof of concept. See scripts/wikidata/README.md for how to add one.
import type { Item, Subject, Topic } from "./cards.ts";

const SK = "wd:Q214";
const CS_COUNTRIES = "wd:Q213 wd:Q214 wd:Q33946"; // Czechia, Slovakia, Czechoslovakia
const yr = (i: Item) => (i.value !== undefined ? ` z roku ${i.value}` : "");
const hral = (s: Subject) => (s.female ? "hrala" : "hral");

export const TOPICS: Topic[] = [
  // ------------------------------------------------------------ culture (roadmap: culture packs)
  {
    id: "filmy",
    title: "Kultové filmy SK/CZ",
    category: "kultura",
    body: `VALUES ?cls { wd:Q11424 wd:Q24869 } VALUES ?lang { wd:Q9056 wd:Q9058 } VALUES ?c { ${CS_COUNTRIES} }
      ?item wdt:P31 ?cls ; wdt:P364 ?lang ; wdt:P495 ?c .
      OPTIONAL { ?item wdt:P577 ?d BIND(YEAR(?d) AS ?val) }`,
    fetchMin: 4,
    years: true,
    fame: { by: "views", min: 4000, tiers: [40000, 12000] },
    labelOk: ["sk", "cs", "mul"],
    rels: { director: "P57", cast: "P161" },
    ext: ["P2529", "P345"],
    relExt: ["P2605"],
    cards: [
      { kind: "byRel", rel: "director", prompt: (s) => `Ktoré z týchto filmov režíroval${s.female ? "a" : ""} ${s.name}?`, auto: { minItems: 4, max: 10 }, each: 8, whyIn: (i) => `Film${yr(i)}`, whyOut: (_, o, f) => `Režíroval${f ? "a" : ""} ho ${o}` },
      { kind: "byRel", rel: "cast", prompt: (s) => `V ktorých z týchto filmov ${hral(s)} ${s.name}?`, auto: { minItems: 5, max: 12 }, each: 8, minRelCount: 6, whyIn: (i) => `Film${yr(i)}`, whyOut: (_, o) => `Hrajú v ňom napríklad ${o}` },
      { kind: "whoRel", rel: "director", prompt: (n) => `Kto režíroval film ${n}?`, cards: 8, minSubjectItems: 3, whyIn: (i) => `Film${yr(i)}`, whyOut: (s, ex) => `${s}: napríklad film ${ex}` },
      { kind: "order", prompt: "Zoraď filmy podľa roku premiéry, od najstaršieho.", count: 5, minGap: 4, cards: 4, direction: "asc" },
      { kind: "number", prompt: (n) => `V ktorom roku mal premiéru film ${n}?`, tolerance: 2, scale: "linear", round: 1, cards: 8, why: (i, v) => `Premiéra v roku ${v}` },
    ],
    caveats: [
      "Pool = feature films with Czech or Slovak as original language and CZ/SK/ČSSR as country of origin; foreign co-productions shot in Prague are out.",
      "Cast lists in Wikidata are incomplete: decoys need 6+ listed cast members, but every cast decoy must still be checked against the actor's ČSFD filmography (the card source).",
      "Premiere year = earliest P577 date (festival screenings can be a year before the cinema release): the comment shows 'dates A–B' when they differ.",
    ],
  },
  {
    id: "tv",
    title: "Slovenská a česká televízia",
    category: "kultura",
    body: `VALUES ?cls { wd:Q5398426 wd:Q15416 wd:Q1259759 } VALUES ?c { ${CS_COUNTRIES} }
      ?item wdt:P31 ?cls ; wdt:P495 ?c .
      OPTIONAL { ?item wdt:P580|wdt:P577 ?d BIND(YEAR(?d) AS ?val) }`,
    fetchMin: 3,
    years: true,
    fame: { by: "views", min: 2000, tiers: [30000, 10000] },
    labelOk: ["sk", "cs", "mul"],
    rels: { cast: "P161" },
    ext: ["P2529"],
    relExt: ["P2605"],
    cards: [
      { kind: "byRel", rel: "cast", prompt: (s) => `V ktorých z týchto seriálov a relácií účinkoval${s.female ? "a" : ""} ${s.name}?`, auto: { minItems: 4, max: 8 }, each: 8, minRelCount: 5, whyIn: (i) => (i.value !== undefined ? `Vysiela sa od roku ${i.value}` : "Patrí do filmografie"), whyOut: (_, o) => `Účinkujú v ňom napríklad ${o}` },
      { kind: "order", prompt: "Zoraď seriály a relácie podľa roku, keď ich začali vysielať, od najstaršieho.", count: 5, minGap: 4, cards: 3, direction: "asc" },
      { kind: "number", prompt: (n) => `V ktorom roku začali vysielať ${n}?`, tolerance: 2, scale: "linear", round: 1, cards: 8, why: (_, v) => `Prvý diel išiel v roku ${v}` },
    ],
    caveats: [
      "Slovak shows are thinly covered in Wikidata (start dates, cast); check the kept list for missing big names and draft those cards by hand.",
      "Start year = earliest P580/P577: a revived show (new series years later) keeps its first year.",
      "Sitcoms, soaps and entertainment shows are mixed: the order prompt says 'seriály a relácie'.",
    ],
  },
  {
    id: "tv-diely",
    title: "Seriály: počet dielov",
    category: "kultura",
    body: `VALUES ?cls { wd:Q5398426 wd:Q1259759 } VALUES ?c { ${CS_COUNTRIES} }
      ?item wdt:P31 ?cls ; wdt:P495 ?c ; p:P1113 ?st . ?st ps:P1113 ?val ; wikibase:rank ?rk . FILTER(?rk != wikibase:DeprecatedRank)
      OPTIONAL { ?st pq:P585 ?t }`,
    fetchMin: 3,
    unit: "dielov",
    fame: { by: "views", min: 3000, tiers: [30000, 10000] },
    labelOk: ["sk", "cs", "mul"],
    ext: ["P2529"],
    cards: [
      { kind: "order", prompt: "Zoraď seriály podľa počtu dielov, od najviac.", count: 5, minGap: 0.2, cards: 2, direction: "desc" },
      { kind: "number", prompt: (n) => `Koľko dielov má seriál ${n}?`, tolerance: 0.15, scale: "log", round: 1, cards: 6, why: (_, v) => `Podľa Wikidat ${v}` },
    ],
    caveats: [
      "Episode counts of running shows are stale in Wikidata: every number needs the broadcaster's or ČSFD's current count and an asOf.",
      "Some counts include specials or count double episodes once: check against the source.",
    ],
  },
  {
    id: "albumy",
    title: "Albumy slovenských a českých kapiel",
    category: "kultura",
    body: `VALUES ?c { ${CS_COUNTRIES} } VALUES ?cls { wd:Q482994 wd:Q208569 }
      ?perf wdt:P495|wdt:P27 ?c . ?item wdt:P175 ?perf ; wdt:P31 ?cls .
      OPTIONAL { ?item wdt:P577 ?d BIND(YEAR(?d) AS ?val) }`,
    fetchMin: 1,
    years: true,
    fame: { by: "views", min: 150, tiers: [3000, 800] },
    labelOk: ["sk", "cs", "mul"],
    rels: { performer: "P175" },
    ext: ["P1954"],
    relExt: ["P1953"],
    cards: [
      // Elán, Team, IMT Smile, Tublatanka, Desmod, Peha (roadmap: Slovak 80s/90s music), then the best-covered others.
      { kind: "byRel", rel: "performer", prompt: (s) => `Ktoré z týchto albumov vydal(a) ${s.name}?`, subjects: ["Q222107", "Q528227", "Q12021379", "Q928401", "Q2218009", "Q1632697"], auto: { minItems: 5, max: 10 }, each: 7, whyIn: (i) => `Album${yr(i)}`, whyOut: (_, o) => `Vydal ho interpret ${o}` },
      { kind: "orderByRel", rel: "performer", prompt: (s) => `Zoraď albumy interpreta ${s.name} podľa roku vydania, od najstaršieho.`, subjects: ["Q222107", "Q528227", "Q928401", "Q12021379"], auto: { minItems: 5, max: 6 }, count: 5, minGap: 3, direction: "asc" },
    ],
    caveats: [
      "Album articles get few pageviews, so the fame bar is low: the subject's best-known albums are what matters; drop albums nobody at the table would know.",
      "Prompts say 'vydal(a)' and 'interpreta X' to dodge Slovak gender and declension: rewrite them per band ('vydal Elán', 'albumy Elánu').",
      "Compilations and live albums are typed as albums too; Discogs master pages (option comments) tell them apart.",
    ],
  },
  {
    id: "kapely",
    title: "Kapely a speváci: rok vzniku",
    category: "kultura",
    body: `VALUES ?c { ${CS_COUNTRIES} } VALUES ?cls { wd:Q215380 wd:Q5741069 }
      ?item wdt:P31 ?cls ; wdt:P495 ?c ; wdt:P571 ?d BIND(YEAR(?d) AS ?val)`,
    fetchMin: 3,
    years: true,
    fame: { by: "views", min: 5000, tiers: [30000, 12000] },
    labelOk: ["sk", "cs", "mul"],
    ext: ["P1953"],
    cards: [
      { kind: "order", prompt: "Zoraď kapely podľa roku vzniku, od najstaršej.", count: 5, minGap: 3, cards: 4, direction: "asc" },
      { kind: "number", prompt: (n) => `V ktorom roku vznikla skupina ${n}?`, tolerance: 2, scale: "linear", round: 1, cards: 10, why: (_, v) => `Vznikla v roku ${v}` },
    ],
    caveats: [
      "Founding years differ between sources (first rehearsal, first name, first concert): the card's why should say which one.",
      "Check existing cards: sk-rap-pop already asks when Elán and Horkýže Slíže were founded.",
    ],
  },
  {
    id: "hry",
    title: "Hry zo Slovenska a Česka",
    category: "kultura",
    body: `VALUES ?c { wd:Q213 wd:Q214 } ?item wdt:P31 wd:Q7889 ; wdt:P178 ?dev . ?dev wdt:P17|wdt:P495 ?c .
      OPTIONAL { ?item wdt:P577 ?d BIND(YEAR(?d) AS ?val) }`,
    fetchMin: 3,
    years: true,
    fame: { by: "views", min: 500, tiers: [20000, 6000] },
    labelOk: ["sk", "cs", "mul", "en"],
    rels: { developer: "P178" },
    ext: ["P11688"],
    relExt: ["P4773"],
    cards: [
      { kind: "byRel", rel: "developer", prompt: (s) => `Ktoré z týchto hier vyvinulo štúdio ${s.name}?`, auto: { minItems: 3, max: 6 }, each: 7, whyIn: (i) => `Hra${yr(i)}`, whyOut: (_, o) => `Vyvinulo ju štúdio ${o}` },
      { kind: "order", prompt: "Zoraď hry podľa roku vydania, od najstaršej.", count: 5, minGap: 3, cards: 3, direction: "asc" },
      { kind: "number", prompt: (n) => `V ktorom roku vyšla hra ${n}?`, tolerance: 2, scale: "linear", round: 1, cards: 8, why: (_, v) => `Vyšla v roku ${v}` },
    ],
    caveats: [
      "Release year = earliest P577, which can be an early-access or one-platform date (Factorio 2016 early access, 1.0 in 2020): the comment shows 'dates A–B'.",
      "Studios renamed over time (Illusion Softworks → 2K Czech) are separate subjects: merge them by hand.",
      "English labels are fine for game titles; a studio decoy list can include foreign publishers if P178 lists them.",
    ],
  },

  // ------------------------------------------------------------ geography (first proof of concept)
  {
    id: "sk-stity",
    title: "Najvyššie štíty Slovenska",
    category: "zemepis",
    body: `?item wdt:P31/wdt:P279* wd:Q8502 ; wdt:P17 ${SK} ; p:P2044 ?st . ?st a wikibase:BestRank ; psn:P2044/wikibase:quantityAmount ?val .`,
    unit: "m n. m.",
    fame: { by: "views", min: 2000, tiers: [30000, 8000] },
    cards: [
      { kind: "rank", prompt: "Ktoré z týchto vrchov sú medzi {top} najvyššími na Slovensku?", top: 6, gap: 1, decoys: 9 },
      { kind: "order", prompt: "Zoraď vrchy od najvyššieho.", count: 5, minGap: 0.04, cards: 2, direction: "desc" },
      { kind: "number", prompt: (n) => `Aký vysoký je ${n}?`, tolerance: 0.03, scale: "log", round: 1, cards: 2, why: (_, v) => `Podľa Wikidat ${v}` },
    ],
    caveats: [
      "Minor Tatra summits rank high: the rank card stops at the first one below the fame bar, so it can be short.",
      "Border peaks (Rysy) count as 'in Slovakia' via P17; Wikidata gives Rysy 2 501 m, Slovak sources 2 503 m: sources disagree.",
      "Several P2044 statements per mountain are common: the median is used and items whose values differ by more than 5 % are kept out.",
    ],
  },
  {
    id: "sk-rieky",
    title: "Rieky a Slovensko",
    category: "zemepis",
    body: `VALUES ?grp { %CTY% } ?item wdt:P17 ?grp ; wdt:P31 wd:Q4022 ; p:P2043 ?st .
      ?st a wikibase:BestRank ; psn:P2043/wikibase:quantityAmount ?val .
      OPTIONAL { ?grp rdfs:label ?grpl FILTER(lang(?grpl) = "sk") }`,
    countries: ["Q214", "Q213", "Q40", "Q28", "Q36", "Q183", "Q212", "Q218", "Q403", "Q215"],
    scale: 1e-3,
    fetchMin: 15,
    unit: "km",
    fame: { by: "sitelinks", min: 30, outMin: 65, tiers: [80, 45] },
    cards: [
      { kind: "split", prompt: "Ktoré z týchto riek pretekajú Slovenskom?", each: 8, whyIn: "Preteká alebo tvorí hranicu Slovenska.", whyOut: (c) => `Preteká cez ${c}, nie cez Slovensko.` },
      { kind: "order", prompt: "Zoraď rieky podľa celkovej dĺžky toku (nielen slovenskej časti), od najdlhšej.", count: 5, minGap: 0.08, cards: 1, direction: "desc" },
    ],
    caveats: [
      "P2043 length is the WHOLE river (Dunaj 2 850 km), not the Slovak stretch; the order prompt says so.",
      "'Through Slovakia' (P17) also covers rivers that only touch the border (Morava, Dunaj, Tisa): whyIn says so.",
      "whyOut uses the sk country label in the nominative ('cez Česko'): fix the case by hand.",
    ],
  },
  {
    id: "sk-mesta",
    title: "Najväčšie mestá Slovenska",
    category: "zemepis",
    body: `?item wdt:P31/wdt:P279* wd:Q6784672 ; p:P1082 ?st .
      ?st ps:P1082 ?val ; wikibase:rank ?rk . FILTER(?rk != wikibase:DeprecatedRank && ?val >= 10000)
      OPTIONAL { ?st pq:P585 ?t }`,
    fetchMin: 15,
    unit: "obyvateľov",
    fame: { by: "sitelinks", min: 15, tiers: [80, 30] },
    requireSkWiki: true,
    minValue: 10000,
    cards: [
      { kind: "rank", prompt: "Ktoré z týchto miest sú medzi {top} najľudnatejšími na Slovensku?", top: 8, gap: 1, decoys: 8 },
      { kind: "order", prompt: "Zoraď mestá podľa počtu obyvateľov, od najľudnatejšieho.", count: 5, minGap: 0.1, cards: 2, direction: "desc" },
      { kind: "number", prompt: (n) => `Koľko obyvateľov má mesto ${n}?`, tolerance: 0.08, scale: "log", round: 100, cards: 3, why: (i, v) => `Podľa Wikidat ${v}${i.year ? ` (údaj z roku ${i.year})` : ""}` },
    ],
    caveats: [
      "Several P1082 statements per town: the one with the latest P585 date wins; check against ŠÚ SR (DATAcube) before use.",
    ],
  },
  {
    id: "sk-hrady",
    title: "Hrady a zámky",
    category: "historia",
    body: `?item wdt:P31/wdt:P279* wd:Q23413 ; wdt:P17 ?grp .
      VALUES ?grp { ${SK} wd:Q213 wd:Q40 wd:Q28 wd:Q36 wd:Q183 }
      OPTIONAL { ?grp rdfs:label ?grpl FILTER(lang(?grpl) = "sk") }`,
    fetchMin: 5,
    fame: { by: "sitelinks", min: 8, outMin: 45, tiers: [40, 15] },
    cards: [
      { kind: "split", prompt: "Ktoré z týchto hradov stoja na Slovensku?", each: 8, whyIn: "Stojí na území Slovenska.", whyOut: (c) => `Stojí v krajine ${c}, nie na Slovensku.` },
    ],
    caveats: [
      "Castles without a P17 (only P131) are missing; ruins and palaces are mixed in via P279*.",
      "Fame is by sitelinks only: a castle with many translated articles is not necessarily one a Slovak knows.",
    ],
  },
  {
    id: "svet-staty",
    title: "Najväčšie štáty sveta",
    category: "zemepis",
    body: `?item wdt:P31 wd:Q3624078 ; p:P2046 ?st . ?st a wikibase:BestRank ; psn:P2046/wikibase:quantityAmount ?val . FILTER NOT EXISTS { ?st pq:P518 [] } FILTER NOT EXISTS { ?item wdt:P576 [] }`,
    scale: 1e-6,
    unit: "km²",
    fame: { by: "sitelinks", min: 100, tiers: [200, 150] },
    cards: [
      { kind: "rank", prompt: "Ktoré z týchto štátov sú medzi {top} najväčšími na svete podľa rozlohy?", top: 10, gap: 1, decoys: 8 },
      { kind: "order", prompt: "Zoraď štáty podľa rozlohy, od najväčšieho.", count: 5, minGap: 0.12, cards: 2, direction: "desc" },
      { kind: "number", prompt: (n) => `Aká je rozloha štátu ${n}?`, tolerance: 0.15, scale: "log", round: 1000, cards: 2, why: (_, v) => `Podľa Wikidat ${v}` },
    ],
    caveats: [
      "Area statements disagree on land vs. total area and disputed territory: countries whose values differ by more than 5 % are kept out, which can drop famous ones.",
    ],
  },
  {
    id: "svet-budovy",
    title: "Najvyššie budovy sveta",
    category: "zemepis",
    body: `?item wdt:P31 wd:Q11303 ; wdt:P571 ?inc ; p:P2048 ?st . ?st a wikibase:BestRank ; psn:P2048/wikibase:quantityAmount ?val .
      FILTER(?inc <= NOW()) FILTER NOT EXISTS { ?item wdt:P576 [] }`,
    fetchMin: 15,
    unit: "m",
    fame: { by: "sitelinks", min: 25, tiers: [60, 35] },
    cards: [
      { kind: "rank", prompt: "Ktoré z týchto budov sú medzi {top} najvyššími na svete?", top: 8, gap: 1, decoys: 8 },
      { kind: "order", prompt: "Zoraď budovy od najvyššej.", count: 5, minGap: 0.08, cards: 2, direction: "desc" },
    ],
    caveats: [
      "Height definitions differ (architectural, to tip, to roof); check each against CTBUH.",
      "Chinese names are often transliterated in Slovak labels: unusable for players, replace by hand.",
    ],
  },
];
