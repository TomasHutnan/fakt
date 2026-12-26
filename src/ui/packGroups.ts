// Sections of the pack list and the pack search. Pure, so it can be tested without the UI.
import { CATEGORIES, type Pack } from "../content/types.ts";
import { lang as uiLang, ui, type Lang } from "./i18n.ts";
import { isForeign } from "./packLang.ts";

export interface PackGroup {
  id: string;
  label: string;
  packs: Pack[];
}

const collator = new Intl.Collator(uiLang);

/** Imported packs first, then topic sections in CATEGORIES order, packs without one, 18+, and
 *  last the packs that exist only in the other language. */
export function groupPacks(packs: Pack[], importedIds: string[], lang: Lang = uiLang): PackGroup[] {
  const sectionOf = (p: Pack): string =>
    importedIds.includes(p.id) ? "imported" : isForeign(p, lang) ? "foreign" : p.adult ? "adult" : (p.category ?? "other");
  const order = ["imported", ...CATEGORIES, "other", "adult", "foreign"];
  const label = (id: string): string =>
    id === "imported"
      ? ui.groupImported
      : id === "foreign"
        ? ui.groupForeign
      : id === "adult"
        ? ui.groupAdult
        : id === "other"
          ? ui.groupOther
          : ui.categories[id as keyof typeof ui.categories];
  return order
    .map((id) => ({
      id,
      label: label(id),
      packs: packs.filter((p) => sectionOf(p) === id).sort((a, b) => collator.compare(a.title, b.title)),
    }))
    .filter((g) => g.packs.length > 0);
}

/** Lower case without diacritics, so "skola" finds "Školské minimum". */
export const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("sk");

/** Packs whose title, description or section name contain every word of the query. */
export function searchPacks(groups: PackGroup[], query: string): Pack[] {
  // Slovak endings vary (škola, školy, školské): trailing vowels are dropped when 3+ letters remain.
  const words = fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.replace(/[aeiouy]+$/, "").length >= 3 ? w.replace(/[aeiouy]+$/, "") : w));
  if (!words.length) return [];
  return groups.flatMap((g) =>
    g.packs.filter((p) => {
      const text = fold([p.title, p.description ?? "", g.label].join(" "));
      return words.every((w) => text.includes(w));
    }),
  );
}
