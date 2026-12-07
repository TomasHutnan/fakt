// Lists cards for the content sweeps (2026-12): pick reasons that name other options
// (loose match, includes inflected forms) and cards whose only sources are Wikipedia/Wikidata.
// Usage: node scripts/sweep-report.ts [--json] [pack-id ...]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { validatePack } from "../src/content/validate.ts";
import { namedOptions } from "../src/content/spoilers.ts";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const only = new Set(args.filter((a) => !a.startsWith("--")));
const dir = join(import.meta.dirname, "..", "packs");

const WIKI = /^https?:\/\/([a-z-]+\.)?(m\.)?(wikipedia\.org|wikidata\.org|wikiquote\.org|wikimedia\.org)\//i;

/** Sources split on "; " (a ";" inside a URL stays) and whitespace-separated URLs; true when every one is a wiki page. */
export function wikiOnly(source: string): boolean {
  const parts = source.split(/;\s+|;(?=https?:)|\s+(?=https?:)/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => WIKI.test(p));
}

interface PackReport {
  pack: string;
  file: string;
  cards: number;
  wikiOnly: string[];
  spoilers: { id: string; option: string; names: string[] }[];
}

const reports: PackReport[] = [];
for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
  const { pack } = validatePack(parse(readFileSync(join(dir, file), "utf8")));
  if (!pack || (only.size && !only.has(pack.id))) continue;
  const r: PackReport = { pack: pack.id, file: `packs/${file}`, cards: pack.questions.length, wikiOnly: [], spoilers: [] };
  for (const q of pack.questions) {
    if (wikiOnly(q.source)) r.wikiOnly.push(q.id);
    if (q.type !== "pick") continue;
    const texts = [...q.correct, ...q.wrong].map((o) => o.text);
    for (const c of q.correct) {
      const names = namedOptions(c.why, c.text, texts, true);
      if (names.length) r.spoilers.push({ id: q.id, option: c.text, names });
    }
  }
  reports.push(r);
}

if (asJson) {
  console.log(JSON.stringify(reports, null, 2));
} else {
  reports.sort((a, b) => b.wikiOnly.length + b.spoilers.length - (a.wikiOnly.length + a.spoilers.length));
  let w = 0, s = 0, n = 0;
  console.log("pack                              cards  wiki-only  spoilers");
  for (const r of reports) {
    w += r.wikiOnly.length; s += r.spoilers.length; n += r.cards;
    console.log(`${r.pack.padEnd(34)}${String(r.cards).padStart(5)}${String(r.wikiOnly.length).padStart(11)}${String(r.spoilers.length).padStart(10)}`);
  }
  console.log(`${"total".padEnd(34)}${String(n).padStart(5)}${String(w).padStart(11)}${String(s).padStart(10)}`);
}
