// Which packs a player sees and starts with in each UI language. Pure, so it can be tested.
//
// Slovak is the master: packs/en/ holds English versions with the same pack and question ids,
// so played cards carry over. English players also get the Slovak-only packs, off by default.
import { onByDefault, type Pack } from "../content/types.ts";
import type { Lang } from "./i18n.ts";

/** A built-in pack without a version in the UI language. Czech packs count as Slovak. */
export const isForeign = (p: Pick<Pack, "lang">, lang: Lang): boolean => (lang === "en") !== (p.lang === "en");

export const startsOn = (p: Pack, lang: Lang): boolean => onByDefault(p) && !isForeign(p, lang);

/**
 * While no choice has been made in this language: packs that exist in both follow the choice already made in
 * the other language, the rest get their default. Null when no choice was made there.
 */
export function carryOver(list: Pack[], lang: Lang, saved: unknown, known: unknown): string[] | null {
  if (!Array.isArray(saved)) return null;
  const decided = Array.isArray(known) ? known : [];
  return list
    .filter((p) => (decided.includes(p.id) && !isForeign(p, lang) ? saved.includes(p.id) : startsOn(p, lang)))
    .map((p) => p.id);
}

/** Packs added since the last visit that switch themselves on. A pack that just got a version
 *  in this language counts as added: `known` holds only packs that were in the language. */
export const addedPacks = (list: Pack[], lang: Lang, known: string[], enabled: string[]): Pack[] =>
  list.filter((p) => !known.includes(p.id) && startsOn(p, lang) && !enabled.includes(p.id));
