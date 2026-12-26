import { describe, expect, it } from "vitest";
import type { Pack, Question } from "../content/types.ts";
import { validatePack } from "../content/validate.ts";
import EUROPE from "../ui/maps/europe-countries.ts";
import WORLD from "../ui/maps/world-countries.ts";
import { makeCard, type CountryCard } from "./cards.ts";
import { canAsk, canTap, gapKm } from "./countries.ts";
import { CODES, GAPS, ON_MAP } from "./countries.data.ts";
import { DEFAULT_SETTINGS, newGame, reduce, scoreCard } from "./game.ts";
import { MAPS } from "./geo.ts";
import { createRng } from "./rng.ts";
import { createRoom, DEFAULT_ROOM_SETTINGS, reduceRoom, viewFor, type ClientAction } from "./room.ts";
import { socialLines } from "./social.ts";

const moldova: Extract<Question, { type: "country" }> = { id: "md", type: "country", map: "europe", country: "MD", prompt: "Kde?", difficulty: 1, source: "https://a.sk", why: "Vedľa Rumunska." };
const pack: Pack = { id: "test", title: "Test", lang: "sk", license: "CC0-1.0", adult: false, version: 1, questions: [moldova] };

describe("countries", () => {
  it("measures gaps between borders", () => {
    expect(gapKm("SK", "HU")).toBe(0);
    expect(gapKm("RU", "PL")).toBe(0); // Kaliningrad
    expect(gapKm("FR", "BR")).toBeGreaterThan(3000); // French Guiana does not count
    expect(gapKm("GB", "FR")).toBe(25);
    expect(gapKm("MD", "PL")).toBe(gapKm("PL", "MD"));
    expect(gapKm("MD", "XX")).toBe(Infinity);
  });
  it("has a gap for every pair, a shape for every country and only codes in use", () => {
    const codes = CODES.split(" ");
    expect(GAPS).toHaveLength((codes.length * (codes.length - 1)) / 2);
    for (const [map, shapes] of [["world", WORLD], ["europe", EUROPE]] as const) {
      expect(Object.keys(shapes).sort().join(" ")).toBe(ON_MAP[map].tap);
      for (const [code, { d, at }] of Object.entries(shapes)) {
        expect(codes).toContain(code);
        expect(Intl.getCanonicalLocales(`und-${code}`)[0]).toBe(`und-${code}`);
        expect(d).toMatch(/^M.*z$/);
        expect(at[0] >= -12 && at[0] <= MAPS[map].w + 12 && at[1] >= -12 && at[1] <= MAPS[map].h + 12).toBe(true);
      }
    }
    expect(canAsk("europe", "NO") && canAsk("europe", "MD") && canAsk("world", "LA") && canTap("europe", "RU")).toBe(true);
    expect(canAsk("europe", "RU") || canAsk("world", "LU") || canTap("europe", "LA")).toBe(false);
  });

  const card = makeCard(pack, moldova, createRng(1)) as CountryCard;
  const r = (player: number, pick: string | null) => ({ player, points: 0, answer: { type: "country" as const, pick } });
  it("scores the right country, a near miss and nothing far away; the same choice scores the same", () => {
    expect(["MD", "RO", "ES", null].map((c) => scoreCard(card, [r(0, c)], "always", 1)[0])).toEqual([6, 3, 0, 0]);
    expect(scoreCard(card, [r(0, "MD"), r(1, "RO"), r(2, "RO"), r(3, "ES")], "always", 4)).toEqual([7, 3, 3, 0]);
    expect(socialLines(card, [r(0, "MD"), r(1, "RO")], 2)[0]).toMatchObject({ kind: "exact", players: [0] });
  });
  it("one phone: takes only countries on the map", () => {
    let s = newGame({ players: ["A"], settings: { ...DEFAULT_SETTINGS, packIds: ["test"] }, packs: [pack], seen: new Set(), seed: 1 })!;
    s = reduce(s, { type: "continue" }, [pack]);
    expect(reduce(s, { type: "submitCountry", country: "LA" }, [pack])).toBe(s);
    expect(reduce(s, { type: "submitCountry", country: "RO" }, [pack])).toMatchObject({ phase: "turnEnd", answer: { pick: "RO" } });
  });
  it("rooms: the country stays hidden, a choice not sent counts when time runs out", () => {
    let s = createRoom({ code: "KTVR", hostId: "h", hostName: "Jano", settings: { ...DEFAULT_ROOM_SETTINGS, packIds: ["test"], pace: "calm" }, packs: [pack], seen: [], seed: 3 })!;
    s = reduceRoom(s, { type: "join", id: "p", name: "Zuzka" }, [pack]);
    const act = (by: string, a: ClientAction) => (s = reduceRoom(s, { ...a, by, now: 1000 } as never, [pack]));
    act("h", { type: "start" });
    expect(JSON.stringify(viewFor(s, "h"))).not.toMatch(/"MD"|Rumunsk/);
    act("h", { type: "submitCountry", country: "toString" });
    expect(s.answers.h).toBeUndefined();
    act("p", { type: "draft", country: "RO" });
    act("h", { type: "submitCountry", country: "MD" });
    s = reduceRoom(s, { type: "tick", now: 10_000_000 }, [pack]);
    expect(s.results.map((x) => [x.playerId, x.points])).toEqual([["h", 7], ["p", 3]]);
  });
  it("validation: a map with countries, a country on it, a reason", () => {
    const errors = (q: object) => validatePack({ ...pack, questions: [{ ...moldova, ...q }] }).errors.join("\n");
    expect(errors({})).toBe("");
    expect(errors({ map: "slovakia" })).toContain("map musí byť");
    expect(errors({ country: "Moldavsko" })).toContain("kód krajiny");
    expect(errors({ country: "LA" })).toContain("primalá");
    expect(errors({ why: "" })).toContain("why");
  });
});
