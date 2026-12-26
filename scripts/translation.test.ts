import { describe, expect, it } from "vitest";
import type { Pack, Question } from "../src/content/types.ts";
import { basisOf, compareTranslation, extrasOf, numbersIn } from "./translation.ts";

const num = (extra: Partial<Extract<Question, { type: "number" }>> = {}): Question => ({
  id: "hory", type: "number", prompt: "Koľko metrov?", difficulty: 1, source: "https://a.sk", answer: 2655, scale: "linear", tolerance: 10,
  why: "Má 2 655 m.", ...extra,
});
const pack = (lang: string, questions: Question[], extra: Partial<Pack> = {}): Pack => ({
  id: "p", title: "P", lang, license: "CC0-1.0", adult: false, category: "zemepis", version: 1, questions, ...extra,
});
const enCard = num({ prompt: "How many metres?", why: "It is 2,655 m high." });
const extras = (over = {}) => ({ basis: { hory: basisOf(num()) }, adapted: {}, omitted: {}, ...over });

describe("English packs against their Slovak originals", () => {
  it("accepts the same facts in other words", () => {
    expect(compareTranslation(pack("sk", [num()]), pack("en", [enCard]), extras())).toEqual({ errors: [], warnings: [] });
  });
  it("rejects different facts unless the card is adapted", () => {
    const en = pack("en", [{ ...enCard, answer: 2565 } as Question]);
    expect(compareTranslation(pack("sk", [num()]), en, extras()).errors[0]).toContain("answer: 2565");
    expect(compareTranslation(pack("sk", [num()]), en, extras({ adapted: { hory: "in feet" } })).errors).toEqual([]);
  });
  it("warns when the Slovak card changed, but not for a new source", () => {
    const sk = (q: Question) => compareTranslation(pack("sk", [q]), pack("en", [enCard]), extras()).warnings;
    expect(sk(num({ prompt: "Koľko metrov presne?" }))[0]).toContain("has changed");
    expect(sk(num({ source: "https://b.sk" }))).toEqual([]);
  });
  it("warns about mistyped numbers and missing cards", () => {
    const typo = { ...enCard, why: "It is 2,565 m high." } as Question;
    expect(compareTranslation(pack("sk", [num()]), pack("en", [typo]), extras()).warnings[0]).toContain("[2655] → [2565]");
    const more = pack("sk", [num(), num({ id: "druha" })]);
    expect(compareTranslation(more, pack("en", [enCard]), extras()).warnings[0]).toContain("druha: no English version");
    expect(compareTranslation(more, pack("en", [enCard]), extras({ omitted: { druha: "wordplay" } })).warnings).toEqual([]);
  });
  it("keeps pack flags in step and wants a reason for new cards", () => {
    expect(compareTranslation(pack("sk", [num()], { adult: true }), pack("en", [enCard]), extras()).errors[0]).toContain("adult");
    expect(compareTranslation(pack("sk", [num()]), pack("en", [enCard, num({ id: "nova" })]), extras()).errors[0]).toContain("nova");
  });
  it("reads numbers in both notations", () => {
    expect(numbersIn("1 234,5 km a 3 roky", "sk")).toEqual(numbersIn("1,234.5 km and 3 years", "en"));
    expect(numbersIn("v roku 2024 a 100 dní", "sk")).toEqual(["100", "2024"]);
    expect(numbersIn("v roku 2026 150 000 USD", "sk")).toEqual(numbersIn("in 2026 $150,000", "en"));
    expect(numbersIn("17 mil. km2", "sk")).toEqual(numbersIn("17 million km²", "en"));
  });
  it("notices a changed unit or sign", () => {
    const ok = (sk?: string, en?: string) => {
      const card = num({ unit: sk });
      const other = pack("en", [{ ...enCard, unit: en } as Question]);
      return !compareTranslation(pack("sk", [card]), other, extras({ basis: { hory: basisOf(card) } })).errors.length;
    };
    for (const [sk, en] of [["m n. m.", "m"], ["km2", "km²"], ["mil. km2", "million km²"], ["obyvateľov", "people"], ["pásiem", "time zones"], ["rok"], ["rok narodenia"], ["l/rok", "l/year"], ["mil. eur", "million €"], ["min.", "minutes"], ["hodín ročne", "hours yearly"], ["mil. eur", "million EUR"], ["Sk", "SKK"], ["€/rok", "€/year"], ["km/h", "km/h"], ["l/ročne", "l/yearly"], []])
      expect(ok(sk, en), `${sk} → ${en}`).toBe(true);
    for (const [sk, en] of [["m", "km"], ["mil. km2", "km²"], ["mld. USD", "million USD"], ["mil. USD", "million EUR"], ["min", "hours"], ["dní", "years"], ["GW", "MW"], ["Kčs", "SKK"], ["km"], ["obyvateľov"], ["Sk", "EUR"], ["m³/rok", "m²/year"], ["km/h", "km/s"], ["m³/s", "l/s"], [undefined, "km"], [undefined, "years"]])
      expect(ok(sk, en), `${sk} → ${en}`).toBe(false);
    const en = pack("en", [{ ...enCard, unit: "km" } as Question]);
    const sk = num({ unit: "m n. m." });
    expect(compareTranslation(pack("sk", [sk]), en, extras({ basis: { hory: basisOf(sk) } })).errors[0]).toContain("unit");
    expect(numbersIn("−10 °C", "sk")).toEqual(numbersIn("-10 °C", "en"));
    expect(numbersIn("-10 °C", "sk")).not.toEqual(numbersIn("10 °C", "en"));
    expect(numbersIn("1990 – 1999", "sk")).toEqual(numbersIn("1990–1999", "en"));
  });
  it("reads the authoring keys from raw YAML data", () => {
    expect(extrasOf({ omitted: { a: "b" }, questions: [{ id: "x", basis: 12345678, adapted: "y" }] })).toEqual({
      basis: { x: "12345678" }, adapted: { x: "y" }, omitted: { a: "b" },
    });
  });
});
