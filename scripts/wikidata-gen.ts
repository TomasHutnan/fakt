// Wikidata card generator: drafts pick / order / number / choice cards from Wikidata (CC0) for a writer to finish.
//
// Usage:
//   npm run wikidata:gen -- --list                       list topics
//   node scripts/wikidata-gen.ts <topic…|all> [options]
// Options:
//   --min-fame=N     override the topic's fame bar (pageviews or sitelinks, per topic)
//   --refresh        ignore the local cache and ask Wikidata / the pageview API again
//   --stdout         print YAML to stdout instead of drafts/wikidata-<topic>.yaml
//   --verbose        also list every kept item with its fame
//
// Output is a DRAFT (drafts/, gitignored), never a pack: the writer opens the sources in each card,
// checks every option, rewrites the "why" lines and moves the good cards into a pack. Details and the
// workflow: scripts/wikidata/README.md.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { validatePack } from "../src/content/validate.ts";
import {
  articleTitle, byRelCard, chooseSubjects, collectItems, extProps, extUrl, fmt, isFamous, numberCards, orderByRelCard, orderCards,
  pickLabel, rankCard, splitCard, subjectsOf, whoRelCards,
  type Card, type Item, type Ref, type Topic,
} from "./wikidata/cards.ts";
import { pageviews, ROOT, sparql, type Binding } from "./wikidata/fetch.ts";
import { TOPICS } from "./wikidata/topics.ts";

const OUT_DIR = join(ROOT, "drafts");
const CHUNK = 40;

const wikisOf = (t: Topic) => [...new Set(["sk", "cs", ...(t.fame.wikis ?? [])])];

function poolQuery(t: Topic, country?: string): string {
  const wikis = wikisOf(t);
  return `SELECT ?item ?lsk ?lcs ?lmul ?len ?sl ?val ?t ?grp ?grpl ${wikis.map((w) => `?w${w}`).join(" ")} WHERE {
  { SELECT DISTINCT ?item ?sl ?val ?t ?grp ?grpl WHERE {
    ${country ? t.body.replace("%CTY%", "wd:" + country) : t.body}
    ?item wikibase:sitelinks ?sl . FILTER(?sl >= ${t.fetchMin ?? 3})
  } }
  OPTIONAL { ?item rdfs:label ?lsk FILTER(lang(?lsk) = "sk") }
  OPTIONAL { ?item rdfs:label ?lcs FILTER(lang(?lcs) = "cs") }
  OPTIONAL { ?item rdfs:label ?lmul FILTER(lang(?lmul) = "mul") }
  OPTIONAL { ?item rdfs:label ?len FILTER(lang(?len) = "en") }
  ${wikis.map((w) => `OPTIONAL { ?w${w} schema:about ?item ; schema:isPartOf <https://${w}.wikipedia.org/> }`).join("\n  ")}
} LIMIT 20000`.replace(/\s+/g, " ");
}

/** Runs a per-chunk query; a chunk that times out is split and retried, and a single item that still fails is skipped. */
async function chunked(qids: string[], query: (part: string[]) => string, refresh: boolean, log: (s: string) => void): Promise<Binding[]> {
  const rows: Binding[] = [];
  const run = async (part: string[]): Promise<void> => {
    try {
      rows.push(...(await sparql(query(part), refresh)).rows);
    } catch (e) {
      if (part.length <= 1) return log(`skipped ${part.join(" ")}: ${(e as Error).message}`);
      const half = Math.ceil(part.length / 2);
      await run(part.slice(0, half));
      await run(part.slice(half));
    }
  };
  for (const part of chunks(qids)) await run(part);
  return rows;
}

const values = (qids: string[]) => `VALUES ?item { ${qids.map((q) => "wd:" + q).join(" ")} }`;
const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, k) => xs.slice(k * CHUNK, (k + 1) * CHUNK));

async function relations(prop: string, qids: string[], refresh: boolean, log: (s: string) => void): Promise<Map<string, Ref[]>> {
  const out = new Map<string, Ref[]>();
  {
    const rows = await chunked(qids, (part) => `SELECT ?item ?rel ?lsk ?lcs ?lmul ?len ?g WHERE { ${values(part)} ?item wdt:${prop} ?rel .
      OPTIONAL { ?rel rdfs:label ?lsk FILTER(lang(?lsk) = "sk") } OPTIONAL { ?rel rdfs:label ?lcs FILTER(lang(?lcs) = "cs") }
      OPTIONAL { ?rel rdfs:label ?lmul FILTER(lang(?lmul) = "mul") } OPTIONAL { ?rel rdfs:label ?len FILTER(lang(?len) = "en") } OPTIONAL { ?rel wdt:P21 ?g } }`.replace(/\s+/g, " "), refresh, log);
    for (const r of rows) {
      const item = r.item!.value.split("/").pop()!, qid = r.rel!.value.split("/").pop()!;
      if (!/^Q\d+$/.test(qid)) continue; // "unknown value" blank node
      const list = out.get(item) ?? out.set(item, []).get(item)!;
      if (list.some((x) => x.qid === qid)) continue;
      const l = pickLabel(r);
      list.push({ qid, name: l.name ?? qid, labelLang: l.lang, female: r.g?.value.endsWith("/Q6581072") });
    }
  }
  return out;
}

async function externalLinks(props: string[], qids: string[], refresh: boolean, log: (s: string) => void): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const ps = props.filter((p) => extProps.includes(p));
  if (!ps.length || !qids.length) return out;
  {
    const rows = await chunked(qids, (part) => `SELECT ?item ${ps.map((_, k) => `?x${k}`).join(" ")} WHERE { ${values(part)} ${ps.map((p, k) => `OPTIONAL { ?item wdt:${p} ?x${k} }`).join(" ")} }`, refresh, log);
    for (const r of rows) {
      const item = r.item!.value.split("/").pop()!;
      const list = out.get(item) ?? out.set(item, []).get(item)!;
      ps.forEach((p, k) => {
        const id = r[`x${k}`]?.type === "literal" ? r[`x${k}`]!.value : undefined; // not an "unknown value" blank node
        const url = id && extUrl(p, id);
        if (url && !list.includes(url)) list.push(url);
      });
    }
  }
  return out;
}

/** Yearly sk+cs Wikipedia pageviews of entities (people, bands, studios), by QID. */
async function entityViews(qids: string[], refresh: boolean, log: (s: string) => void): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const titles: Record<string, Map<string, string>> = { sk: new Map(), cs: new Map() };
  {
    const rows = await chunked(qids, (part) => `SELECT ?item ?wsk ?wcs WHERE { ${values(part)} OPTIONAL { ?wsk schema:about ?item ; schema:isPartOf <https://sk.wikipedia.org/> } OPTIONAL { ?wcs schema:about ?item ; schema:isPartOf <https://cs.wikipedia.org/> } }`, refresh, log);
    for (const r of rows) for (const w of ["sk", "cs"]) if (r[`w${w}`]) titles[w]!.set(r.item!.value.split("/").pop()!, articleTitle(r[`w${w}`]!.value));
  }
  for (const w of ["sk", "cs"]) {
    const pv = await pageviews(w, [...titles[w]!.values()], refresh);
    for (const [qid, title] of titles[w]!) out.set(qid, (out.get(qid) ?? 0) + (pv.get(title) ?? 0));
  }
  return out;
}

/** Prompts of the packs in packs/, to flag drafts that ask what a pack already asks. */
function existingPrompts(): { where: string; text: string }[] {
  const dir = join(ROOT, "packs");
  const out: { where: string; text: string }[] = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".yaml"))) {
    const p = parse(readFileSync(join(dir, f), "utf8")) as { id: string; questions?: { id: string; prompt: string }[] };
    for (const qn of p.questions ?? []) out.push({ where: `${p.id}/${qn.id}`, text: qn.prompt.toLowerCase() });
  }
  return out;
}

async function generate(t: Topic, flags: { minFame?: number; refresh: boolean; verbose: boolean }, prompts: { where: string; text: string }[]) {
  const log = (s: string) => console.error("  " + s);
  const minFame = flags.minFame ?? t.fame.min;
  const rows: Binding[] = [];
  let cached = true;
  for (const c of t.countries ?? [undefined]) {
    const r = await sparql(poolQuery(t, c), flags.refresh);
    rows.push(...r.rows);
    cached &&= r.cached;
  }
  if (rows.length >= 20000) log("WARNING: the pool hit the 20000-row LIMIT and is truncated: raise fetchMin");
  const all = collectItems(t, rows);

  if (t.fame.by === "views") {
    for (const w of t.fame.wikis ?? ["sk", "cs"]) {
      const titles = all.map((i) => i.wiki[w]).filter((x): x is string => !!x);
      const pv = await pageviews(w, titles, flags.refresh);
      for (const i of all) if (i.wiki[w]) i.views += pv.get(i.wiki[w]!) ?? 0;
    }
    for (const i of all) i.fame = i.views;
  }

  const keep = isFamous(t, minFame);
  // Two kept items with the same label (Vysoká 2 559 m and Vysoká 754 m) cannot both be shown: drop both.
  const counts = new Map<string, number>();
  for (const i of all.filter(keep)) counts.set(i.name, (counts.get(i.name) ?? 0) + 1);
  const ambiguous = all.filter((i) => keep(i) && counts.get(i.name)! > 1);
  const famous = all.filter((i) => keep(i) && counts.get(i.name) === 1);
  const dropped = all.filter((i) => !keep(i));
  const fameName = t.fame.by === "views" ? "yearly sk+cs pageviews" : "sitelinks";
  console.error(`\n== ${t.id}: ${rows.length} rows, ${all.length} items (${cached ? "cache" : "fetched"}); fame ${fameName} >= ${minFame}${t.requireSkWiki ? " + skwiki" : ""}: kept ${famous.length}, dropped ${dropped.length}`);
  if (ambiguous.length) log(`ambiguous labels kept out: ${ambiguous.map((i) => `${i.name} (${i.qid})`).join("; ")}`);
  const show = (i: Item) => `${i.name} [${i.qid} ${t.fame.by === "views" ? "pv" : "sl"}=${i.fame}${i.value !== undefined ? ", " + fmt(i.value, t) : ""}${i.inGroup ? "" : ", out: " + i.group}]`;
  const near = [...dropped].filter((i) => i.warnings.length === 0).sort((a, b) => b.fame - a.fame).slice(0, 12);
  if (near.length) log(`just below the bar: ${near.map(show).join("; ")}`);
  if (flags.verbose) log(`kept: ${[...famous].sort((a, b) => b.fame - a.fame).map(show).join("; ")}`);
  const warned = all.filter((i) => i.warnings.length && i.fame >= minFame);
  if (warned.length) log(`kept out for data problems: ${warned.map((i) => `${i.name} ${i.warnings.join(", ")}`).join("; ")}`);
  for (const c of t.caveats) log(`caveat: ${c}`);

  // Relations and source links, only for the famous items (keeps the queries small).
  const qids = famous.map((i) => i.qid);
  for (const [name, prop] of Object.entries(t.rels ?? {})) {
    const rel = await relations(prop, qids, flags.refresh, log);
    for (const i of famous) i.rels[name] = rel.get(i.qid) ?? [];
  }
  const links = await externalLinks(t.ext ?? [], qids, flags.refresh, log);
  for (const i of famous) i.links = links.get(i.qid) ?? [];

  const cards: Card[] = [];
  const relSpecs = t.cards.filter((c) => c.kind === "byRel" || c.kind === "orderByRel" || c.kind === "whoRel");
  const subjectQids = new Set<string>();
  const pending: (() => Card[])[] = [];
  for (const spec of t.cards) {
    if (spec.kind === "rank") pending.push(() => [rankCard(t, spec, all, new Set(famous))].filter((c): c is Card => !!c));
    else if (spec.kind === "split") pending.push(() => [splitCard(t, spec, famous)].filter((c): c is Card => !!c));
    else if (spec.kind === "order") pending.push(() => orderCards(t, spec, famous));
    else if (spec.kind === "number") pending.push(() => numberCards(t, spec, famous));
  }
  // Relation cards: choose subjects first, fetch their source links in one go, then build.
  const subjectLinks = new Map<string, string[]>();
  const plans = [];
  for (const spec of relSpecs) {
    const subs = subjectsOf(spec.rel, famous, subjectLinks);
    // Auto subjects are ranked by their own fame: fetch pageviews for those with enough items.
    const min = spec.kind === "whoRel" ? spec.minSubjectItems : spec.auto?.minItems;
    if (min !== undefined) {
      const cands = [...subs.values()].filter((e) => e.items.length >= min).map((e) => e.s);
      const fame = await entityViews(cands.map((s) => s.qid), flags.refresh, log);
      for (const s of cands) s.fame = fame.get(s.qid) ?? 0;
    }
    const chosen = spec.kind === "whoRel" ? [...subs.values()].filter((e) => e.items.length >= spec.minSubjectItems) : chooseSubjects(spec, subs, spec.kind === "byRel" ? 3 : 4, log);
    for (const e of chosen) subjectQids.add(e.s.qid);
    plans.push({ spec, subs, chosen });
  }
  const decoysUsed = new Map<string, number>();
  const sl = await externalLinks(t.relExt ?? [], [...subjectQids], flags.refresh, log);
  for (const p of plans) for (const e of p.subs.values()) e.s.links = sl.get(e.s.qid) ?? [];
  for (const p of plans) {
    if (p.spec.kind === "byRel") { const spec = p.spec; pending.push(() => p.chosen.map((e) => byRelCard(t, spec, e, famous, decoysUsed)).filter((c): c is Card => !!c)); }
    else if (p.spec.kind === "orderByRel") { const spec = p.spec; pending.push(() => p.chosen.map((e) => orderByRelCard(t, spec, e)).filter((c): c is Card => !!c)); }
    else { const spec = p.spec; pending.push(() => whoRelCards(t, spec, famous, p.subs)); }
  }
  for (const build of pending) cards.push(...build());

  // Unique ids, and a comment where an existing pack already asks about the same thing.
  const ids = new Map<string, number>();
  let overlaps = 0;
  for (const c of cards) {
    const n = (ids.get(c.id) ?? 0) + 1;
    ids.set(c.id, n);
    if (n > 1) c.lines[0] = c.lines[0]!.replace(c.id, `${c.id}-${n}`);
    const hits = prompts.filter((p) => c.about.some((a) => a.length >= 4 && p.text.includes(a.toLowerCase()))).map((p) => p.where);
    if (hits.length) {
      overlaps++;
      c.lines.splice(1, 0, `    # OVERLAP: already asked in ${hits.slice(0, 3).join(", ")}${hits.length > 3 ? " …" : ""}`);
    }
  }
  if (overlaps) log(`${overlaps} cards overlap an existing pack (marked OVERLAP)`);

  const headLines = [
    `# DRAFT generated by scripts/wikidata-gen.ts from Wikidata (CC0) on ${new Date().toISOString().slice(0, 10)}. Topic "${t.id}", meant for category ${t.category}.`,
    `# NOT reviewed. For each card: open the non-Wikipedia source in "source" (ČSFD, Discogs, MobyGames…) and check every option`,
    `# against it, drop obscure options, rewrite the "why" lines into something worth reading, then move the card into a pack.`,
    `# Comments: pv = yearly sk+cs Wikipedia pageviews, sl = sitelinks, FIXME = label language the topic does not accept,`,
    `# "dates A–B" = Wikidata has several dates (the earliest is used), OVERLAP = an existing pack asks about the same thing.`,
    `id: wikidata-${t.id}-draft`,
    `title: ${JSON.stringify("NÁVRH: " + t.title)}`,
    `description: "Automaticky vygenerovaný návrh z Wikidat. Nepublikovať bez kontroly."`,
    `category: ${t.category}`,
    `lang: sk`,
    `defaultOn: false`,
    `author: "wikidata-gen"`,
    `version: 1`,
    `questions:`,
  ];
  if (!cards.length) headLines[headLines.length - 1] = "questions: []";
  const yaml = [...headLines, ...cards.map((c) => c.lines.join("\n"))].join("\n") + "\n";
  const res = validatePack(parse(yaml));
  const kinds = cards.reduce<Record<string, number>>((m, c) => ((m[/^ {4}type: (\w+)/m.exec(c.lines.join("\n"))?.[1] ?? "?"] = (m[/^ {4}type: (\w+)/m.exec(c.lines.join("\n"))?.[1] ?? "?"] ?? 0) + 1), m), {});
  log(`${cards.length} cards (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ")}); validator: ${res.pack ? "OK" : "FAILED"}`);
  for (const e of res.errors) log(`  error: ${e}`);
  for (const w of res.warnings) log(`  warning: ${w}`);
  return yaml;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
  const names = args.filter((a) => !a.startsWith("--"));
  if (args.includes("--list") || names.length === 0) {
    console.log("Topics:\n" + TOPICS.map((t) => `  ${t.id.padEnd(12)} ${t.category.padEnd(9)} ${t.title}`).join("\n") +
      "\nUsage: node scripts/wikidata-gen.ts <topic…|all> [--min-fame=N] [--refresh] [--stdout] [--verbose]");
    return;
  }
  const unknown = names.filter((n) => n !== "all" && !TOPICS.some((t) => t.id === n));
  if (unknown.length) throw new Error(`unknown topic: ${unknown.join(", ")} (try --list)`);
  const chosen = names.includes("all") ? TOPICS : TOPICS.filter((t) => names.includes(t.id));
  const flags = { minFame: flag("min-fame") ? Number(flag("min-fame")) : undefined, refresh: args.includes("--refresh"), verbose: args.includes("--verbose") };
  const prompts = existingPrompts();
  for (const t of chosen) {
    const yaml = await generate(t, flags, prompts);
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
