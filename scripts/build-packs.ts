// Validates packs/*.yaml and packs/en/*.yaml and writes public/packs/<id>.<hash>.json plus
// index.json (English ones to public/packs/en/).
// Usage: node scripts/build-packs.ts [--check] [file ...]
//   --check  validate only, write nothing
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { validatePack } from "../src/content/validate.ts";
import { CATEGORIES, type Pack, type PackMeta, type QuestionType } from "../src/content/types.ts";
import { compareTranslation, extrasOf } from "./translation.ts";

const args = process.argv.slice(2);
const check = args.includes("--check");
const only = args.filter((a) => !a.startsWith("--"));
const root = join(import.meta.dirname, "..");
const srcDir = join(root, "packs");
const enDir = join(srcDir, "en");
const outDir = join(root, "public", "packs");

const yamlIn = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /\.ya?ml$/.test(f))
        .sort()
        .map((f) => join(dir, f))
    : [];
const isEnglish = (file: string) => resolve(dirname(file)) === enDir;

let failed = 0;
const fail = (name: string, errors: string[]) => {
  console.error(`✗ ${name}`);
  for (const e of errors) console.error(`    ${e}`);
  failed++;
};

function read(file: string, spoilers: boolean): { pack: Pack | null; raw: unknown; errors: string[]; warnings: string[] } {
  let raw: unknown;
  try {
    raw = parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { pack: null, raw: null, errors: [`YAML error: ${(e as Error).message}`], warnings: [] };
  }
  return { raw, ...validatePack(raw, { spoilers, lang: isEnglish(file) ? "en" : "sk" }) };
}

function build(files: string[], label: string): { index: PackMeta[]; outputs: [string, string][] } {
  const index: PackMeta[] = [];
  const outputs: [string, string][] = [];
  const ids = new Set<string>();
  for (const file of files) {
    const english = isEnglish(file);
    const name = `${english ? "en/" : ""}${basename(file)}`;
    const { pack, raw, errors, warnings } = read(file, true);
    if (pack && !pack.category) errors.push(`built-in packs need a category (${CATEGORIES.join(", ")})`);
    if (pack && ids.has(pack.id)) errors.push(`pack id "${pack.id}" is used by another file`);
    if (pack && (pack.lang === "en") !== english) errors.push(`lang is ${pack.lang}: English packs live in packs/en/, the others in packs/`);
    // The Slovak original is found by file name, so a different name would skip the comparison.
    if (pack && english && basename(file) !== `${pack.id}.yaml`) errors.push(`the file must be named ${pack.id}.yaml`);
    if (pack && english) {
      const original = join(srcDir, basename(file));
      // An English pack without a Slovak original stands on its own.
      if (existsSync(original)) {
        const sk = read(original, false).pack;
        if (sk && sk.id !== pack.id) errors.push(`id is ${pack.id}, the Slovak pack has ${sk.id}`);
        const res = sk ? compareTranslation(sk, pack, extrasOf(raw)) : { errors: ["the Slovak original is not valid"], warnings: [] };
        errors.push(...res.errors);
        warnings.push(...res.warnings);
      }
    }
    for (const w of warnings) console.warn(`  ! ${name}: ${w}`);
    if (!pack || errors.length) {
      fail(name, errors);
      continue;
    }
    ids.add(pack.id);
    const json = JSON.stringify(pack);
    const hash = createHash("sha256").update(json).digest("hex").slice(0, 12);
    const counts = { pick: 0, order: 0, number: 0, choice: 0, map: 0, country: 0 } as Record<QuestionType, number>;
    for (const q of pack.questions) counts[q.type]++;
    const { questions, ...meta } = pack;
    index.push({ ...meta, count: questions.length, counts, hash, file: `${pack.id}.${hash}.json` });
    outputs.push([`${pack.id}.${hash}.json`, json]);
    console.log(`✓ ${name}: ${questions.length} questions (${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")})`);
  }
  if (files.length) console.log(`${label}: ${index.length} packs, ${index.reduce((n, p) => n + p.count, 0)} questions`);
  return { index, outputs };
}

const slovak = build(only.length ? only.filter((f) => !isEnglish(f)) : yamlIn(srcDir), "Slovak");
const english = build(only.length ? only.filter(isEnglish) : yamlIn(enDir), "English");

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
if (!check && !only.length) {
  rmSync(outDir, { recursive: true, force: true });
  for (const [dir, { index, outputs }] of [[outDir, slovak], [join(outDir, "en"), english]] as const) {
    mkdirSync(dir, { recursive: true });
    for (const [f, json] of outputs) writeFileSync(join(dir, f), json);
    writeFileSync(join(dir, "index.json"), JSON.stringify(index));
  }
}
