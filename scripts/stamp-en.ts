// Records which Slovak card each English card was written from (basis: <fingerprint>).
// Usage: node scripts/stamp-en.ts <pack-id> [question-id…]
// Without question ids it stamps only cards that have no basis yet, so a card whose Slovak
// original changed stays flagged until someone has looked at it and names it here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { validatePack } from "../src/content/validate.ts";
import { basisOf, extrasOf } from "./translation.ts";

const [packId, ...only] = process.argv.slice(2);
if (!packId) {
  console.error("Usage: node scripts/stamp-en.ts <pack-id> [question-id…]");
  process.exit(1);
}
const dir = join(import.meta.dirname, "..", "packs");
const file = join(dir, "en", `${packId}.yaml`);
const { pack: sk, errors } = validatePack(parse(readFileSync(join(dir, `${packId}.yaml`), "utf8")));
if (!sk) {
  console.error(errors.join("\n"));
  process.exit(1);
}
const text = readFileSync(file, "utf8");
const known = extrasOf(parse(text)).basis;
const basis = new Map(sk.questions.map((q) => [q.id, basisOf(q)]));
const done: string[] = [];

const out: string[] = [];
let indent = "";
let stamping = false; // inside a card that gets a new basis: its old line is dropped
for (const line of text.split(/\r?\n/)) {
  const id = /^( *)- id: *["']?([a-z0-9-]+)["']? *$/.exec(line);
  if (line.startsWith(`${indent}- `)) stamping = false; // the next card
  if (id) indent = id[1]!;
  if (id) stamping = basis.has(id[2]!) && (only.length ? only.includes(id[2]!) : !known[id[2]!]);
  else if (stamping && line.startsWith(`${indent}  basis:`)) continue;
  out.push(line);
  if (id && stamping) {
    out.push(`${id[1]}  basis: "${basis.get(id[2]!)}"`);
    done.push(id[2]!);
  }
}
writeFileSync(file, out.join("\n"));
console.log(`${packId}: stamped ${done.length} card(s)${done.length ? `: ${done.join(", ")}` : ""}`);
const missed = only.filter((id) => !done.includes(id));
if (missed.length) {
  console.error(`not found: ${missed.join(", ")}`);
  process.exit(1);
}
