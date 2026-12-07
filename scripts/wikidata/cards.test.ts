import { describe, expect, it } from "vitest";
import { byRelCard, collectItems, isFamous, spacedSet, subjectsOf, type Item, type Topic } from "./cards.ts";

const topic = (over: Partial<Topic> = {}): Topic => ({
  id: "t", title: "T", category: "kultura", body: "", years: true, labelOk: ["sk", "cs"],
  fame: { by: "views", min: 10, tiers: [1000, 100] }, cards: [], caveats: [], ...over,
});
const b = (v: string) => ({ value: v, type: "literal" });
const row = (q: string, extra: Record<string, string> = {}) => ({
  item: b(`http://www.wikidata.org/entity/${q}`), sl: b("5"),
  ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, b(v)])),
});
let n = 0;
const item = (over: Partial<Item>): Item => ({
  qid: `Q${++n}`, name: `film ${n}`, labelLang: "sk", sitelinks: 5, views: 500, fame: 500, inGroup: true,
  rels: {}, links: [], wiki: {}, warnings: [], ...over,
});

describe("collectItems", () => {
  it("takes the earliest year and notes the spread", () => {
    const [i] = collectItems(topic(), [row("Q1", { val: "1975", lcs: "Film" }), row("Q1", { val: "1973" })]);
    expect(i!.value).toBe(1973);
    expect(i!.note).toBe("dates 1973–1975");
    expect(i!.name).toBe("Film");
    expect(i!.labelLang).toBe("cs");
  });
  it("prefers the latest dated value and flags disagreeing ones", () => {
    const t = topic({ years: false });
    const [a] = collectItems(t, [row("Q1", { val: "100", t: "2011-01-01T00:00:00Z" }), row("Q1", { val: "120", t: "2021-01-01T00:00:00Z" })]);
    expect(a!.value).toBe(120);
    expect(a!.year).toBe(2021);
    const [c] = collectItems(t, [row("Q2", { val: "100" }), row("Q2", { val: "200" })]);
    expect(c!.warnings[0]).toMatch(/disagree/);
    expect(isFamous(t, 0)(c!)).toBe(false);
  });
  it("reads Wikipedia titles", () => {
    const [i] = collectItems(topic(), [row("Q1", { wcs: "https://cs.wikipedia.org/wiki/Pel%C3%AD%C5%A1ky" })]);
    expect(i!.wiki.cs).toBe("Pelíšky");
  });
});

describe("spacedSet", () => {
  it("keeps values at least the gap apart, most famous first", () => {
    const items = [1990, 1991, 1995, 2000, 2001].map((value) => item({ value }));
    expect(spacedSet(items, 5, 4, true).map((i) => i.value)).toEqual([1990, 1995, 2000]);
  });
});

describe("byRelCard", () => {
  const dir = { qid: "D1", name: "Režisér", labelLang: "sk" as const };
  const other = { qid: "D2", name: "Režisérka", labelLang: "sk" as const, female: true };
  const spec = { kind: "byRel" as const, rel: "director", prompt: () => "?", each: 8, whyIn: () => "In", whyOut: (_: Item, o: string, f: boolean) => `${f ? "Ona" : "On"}: ${o}` };
  const mine = Array.from({ length: 5 }, (_, k) => item({ value: 1980 + k, rels: { director: [dir] } }));
  const theirs = Array.from({ length: 6 }, (_, k) => item({ value: 1980 + k, rels: { director: [other] } }));
  const unknown = item({ value: 1981, rels: { director: [] } });
  const famous = [...mine, ...theirs, unknown];

  it("uses only decoys whose relation is known, and inflects for a woman", () => {
    const subs = subjectsOf("director", famous, new Map());
    const card = byRelCard(topic(), spec, subs.get("D1")!, famous)!;
    const text = card.lines.join("\n");
    expect(text).not.toContain(unknown.name);
    expect(text).toContain("Ona: Režisérka");
    expect(card.lines.filter((l) => l.includes("why: \"In.\"")).length).toBe(5);
  });

  it("spreads decoys over cards", () => {
    const subs = subjectsOf("director", famous, new Map());
    const used = new Map<string, number>([[theirs[0]!.qid, 5]]);
    const card = byRelCard(topic(), { ...spec, each: 5 }, subs.get("D1")!, famous, used)!;
    expect(card.lines.join("\n")).not.toContain(`"${theirs[0]!.name}"`);
    expect(used.get(theirs[1]!.qid)).toBe(1);
  });
});

describe("collectItems with odd values", () => {
  it("skips unparseable values and dates instead of losing the item's value", () => {
    const t = topic({ years: false });
    const [i] = collectItems(t, [row("Q1", { val: "t123" }), row("Q1", { val: "50", t: "garbage" }), row("Q1", { val: "60", t: "2020-01-01T00:00:00Z" })]);
    expect(i!.value).toBe(60);
    const [j] = collectItems(t, [row("Q2", { val: "70", t: "garbage" })]);
    expect(j!.value).toBe(70);
  });
});
