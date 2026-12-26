import type { Pack, PackMeta } from "../content/types.ts";
import { validatePack } from "../content/validate.ts";
import { lang, ui, type Lang } from "./i18n.ts";

export interface LoadedPack {
  pack: Pack;
  imported: boolean;
}

const BASE = import.meta.env.BASE_URL;

async function loadIndex(dir: string): Promise<{ dir: string; meta: PackMeta }[]> {
  const res = await fetch(`${dir}index.json`);
  if (!res.ok) throw new Error(`${dir}index.json: ${res.status}`);
  return ((await res.json()) as PackMeta[]).map((meta) => ({ dir, meta }));
}

/** Packs for a UI language: in English the English versions, plus the packs that exist only in Slovak. */
export async function loadBuiltInPacks(lang: Lang): Promise<Pack[]> {
  const [slovak, english] = await Promise.all([loadIndex(`${BASE}packs/`), lang === "en" ? loadIndex(`${BASE}packs/en/`) : []]);
  const translated = new Set(english.map((e) => e.meta.id));
  const index = [...english, ...slovak.filter((e) => !translated.has(e.meta.id))];
  return Promise.all(
    index.map(async ({ dir, meta: m }) => {
      const r = await fetch(`${dir}${m.file}`);
      if (!r.ok) throw new Error(`${m.file}: ${r.status}`);
      return (await r.json()) as Pack;
    }),
  );
}

export interface ImportResult {
  pack: Pack | null;
  errors: string[];
  warnings: string[];
}

/** Parses a YAML or JSON pack file and validates it. */
export async function parsePackFile(name: string, text: string): Promise<ImportResult> {
  let data: unknown;
  try {
    if (/\.json$/i.test(name)) data = JSON.parse(text);
    else {
      const { parse } = await import("yaml");
      data = parse(text);
    }
  } catch (e) {
    return { pack: null, errors: [ui.importUnreadable((e as Error).message)], warnings: [] };
  }
  return validatePack(data, { lang });
}
