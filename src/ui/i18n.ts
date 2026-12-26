// The UI language and its texts. Chosen once at load; switching saves the choice and
// reloads, so texts can be plain constants. A running game or room resumes after it.
import type { DesignMeta } from "../designs/index.ts";
import { en } from "./en.ts";
import { sk, type Texts } from "./sk.ts";
import { KEYS, load, save } from "./storage.ts";

export type Lang = "sk" | "en";
export const LANGS: { id: Lang; label: string }[] = [
  { id: "sk", label: "Slovenčina" },
  { id: "en", label: "English" },
];

const isLang = (v: unknown): v is Lang => v === "sk" || v === "en";

/**
 * A saved choice wins. Players from before the switch existed keep Slovak. New visitors get
 * Slovak when their browser lists Slovak or Czech anywhere, English otherwise.
 */
export function pickLang(saved: unknown, returning: boolean, browser: readonly string[]): Lang {
  if (isLang(saved)) return saved;
  if (returning || browser.length === 0) return "sk";
  return browser.some((l) => /^(sk|cs)\b/i.test(l)) ? "sk" : "en";
}

function currentLang(): Lang {
  if (typeof document === "undefined") return "sk"; // unit tests
  const params = new URLSearchParams(location.search);
  const asked = params.get("lang");
  // The design gallery shows a Slovak sample pack.
  if (params.has("demo")) return isLang(asked) ? asked : "sk";
  // A ?lang= link applies to that address only; the saved choice stays.
  if (isLang(asked)) return asked;
  const picked = pickLang(load(KEYS.lang, null), load(KEYS.knownPacks, null) !== null, navigator.languages ?? []);
  // Remembered, so that a new visitor's later visits do not count as a returning Slovak player's.
  save(KEYS.lang, picked);
  return picked;
}

export const lang: Lang = currentLang();
export const ui: Texts = lang === "en" ? en : sk;
if (typeof document !== "undefined") document.documentElement.lang = lang;

export function switchLang(next: Lang): void {
  if (next === lang) return;
  save(KEYS.lang, next);
  const url = new URL(location.href);
  url.searchParams.delete("lang");
  if (url.href === location.href) location.reload();
  else location.replace(url.href);
}

/** Storage key of something kept per language. Slovak keeps the plain key from before there were two. */
export const langKey = (key: string, l: Lang = lang): string => (l === "sk" ? key : `${key}.${l}`);

/** Name and description of a design in the UI language. */
export const designText = (d: DesignMeta): { name: string; description: string } => (lang === "en" ? d.en : d);
