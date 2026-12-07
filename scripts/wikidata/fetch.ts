// Network access for the Wikidata generator: SPARQL (query.wikidata.org) and Wikipedia pageviews
// (wikimedia.org REST API). Every answer is cached in .cache/wikidata/ (gitignored), so reruns are free
// and the endpoints only see a first run. Requests are polite: generic User-Agent, a pause between
// SPARQL queries, few parallel pageview requests, and backoff on 429/5xx.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..");
const CACHE_DIR = join(ROOT, ".cache", "wikidata");
const ENDPOINT = "https://query.wikidata.org/sparql";
const USER_AGENT = "fakt-quiz-wikidata-gen/0.2 (https://github.com/TomasHutnan/fakt)";
const PAUSE_MS = 2000;
const PV_PARALLEL = 2;

export interface Binding { [k: string]: { value: string; type: string } | undefined }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 20);

async function get(url: string, accept: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: accept }, signal: AbortSignal.timeout(100_000) });
    if (res.status !== 429 && res.status < 500) return res;
    if (attempt >= 3) throw new Error(`${new URL(url).host} answered ${res.status}`);
    const retry = Number(res.headers.get("retry-after")) || 10 * attempt;
    console.error(`  ${new URL(url).host} answered ${res.status}, waiting ${retry} s`);
    await sleep(retry * 1000);
  }
}

let lastQuery = 0;
export async function sparql(query: string, refresh: boolean): Promise<{ rows: Binding[]; cached: boolean }> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = join(CACHE_DIR, hash(query) + ".json");
  if (!refresh && existsSync(file)) return { rows: JSON.parse(readFileSync(file, "utf8")), cached: true };
  const wait = lastQuery + PAUSE_MS - Date.now();
  if (wait > 0) await sleep(wait);
  console.error(`  querying Wikidata (not cached)...`);
  lastQuery = Date.now();
  const res = await get(`${ENDPOINT}?format=json&query=${encodeURIComponent(query)}`, "application/sparql-results+json");
  lastQuery = Date.now();
  if (!res.ok) throw new Error(`Wikidata answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let rows: Binding[];
  try {
    rows = ((await res.json()) as { results: { bindings: Binding[] } }).results.bindings;
  } catch {
    throw new Error("Wikidata returned unreadable JSON (query timeout or too large a result?): narrow the pool or raise fetchMin");
  }
  writeFileSync(file, JSON.stringify(rows));
  return { rows, cached: false };
}

/** The last 12 full months, as the REST API wants them (YYYYMMDD00). */
export function pageviewRange(today = new Date()): { start: string; end: string } {
  const y = today.getUTCFullYear(), m = today.getUTCMonth(); // m = current month, 0-based
  const endDay = new Date(Date.UTC(y, m, 0)); // last day of the previous month
  const startDay = new Date(Date.UTC(y - 1, m, 1));
  const f = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "") + "00";
  return { start: f(startDay), end: f(endDay) };
}

/** Yearly user pageviews per article title on <wiki>.wikipedia.org. Missing articles count 0. */
export async function pageviews(wiki: string, titles: string[], refresh: boolean): Promise<Map<string, number>> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const { start, end } = pageviewRange();
  const file = join(CACHE_DIR, `pv-${wiki}-${start}-${end}.json`);
  // The file is shared by every call of a run: --refresh refetches this call's titles but keeps the rest.
  const cache: Record<string, number> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const todo = [...new Set(titles)].filter((t) => refresh || !(t in cache));
  if (todo.length) console.error(`  fetching ${wiki}.wikipedia pageviews for ${todo.length} articles...`);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < todo.length) {
      const title = todo[next++]!;
      const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/${wiki}.wikipedia/all-access/user/${encodeURIComponent(title.replaceAll(" ", "_"))}/monthly/${start}/${end}`;
      const res = await get(url, "application/json");
      if (res.status === 404) cache[title] = 0;
      else if (!res.ok) throw new Error(`pageviews answered ${res.status} for ${wiki}:${title}`);
      else cache[title] = ((await res.json()) as { items: { views: number }[] }).items.reduce((s, i) => s + i.views, 0);
      if (++done % 200 === 0) {
        console.error(`    ${done}/${todo.length}`);
        writeFileSync(file, JSON.stringify(cache));
      }
    }
  };
  await Promise.all(Array.from({ length: PV_PARALLEL }, worker));
  if (todo.length) writeFileSync(file, JSON.stringify(cache));
  return new Map(titles.map((t) => [t, cache[t] ?? 0]));
}
