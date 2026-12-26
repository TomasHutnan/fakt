import { describe, expect, it } from "vitest";
import type { Pack, Question } from "../content/types.ts";
import { validatePack } from "../content/validate.ts";
import { makeCard, type MapCard } from "./cards.ts";
import { DEFAULT_SETTINGS, newGame, reduce, scoreCard } from "./game.ts";
import { distanceKm, isLatLon, linesBetween, MAP_IDS, MAPS, onMap } from "./geo.ts";
import { createRng } from "./rng.ts";
import { createRoom, DEFAULT_ROOM_SETTINGS, reduceRoom, viewFor, type ClientAction } from "./room.ts";
import { socialLines } from "./social.ts";

const BA = { lat: 48.1439, lon: 17.1097 };
const KE = { lat: 48.7206, lon: 21.2575 };
const kosice: Extract<Question, { type: "map" }> = { id: "ke", type: "map", map: "slovakia", prompt: "Kde?", difficulty: 1, source: "https://a.sk", place: "Košice", ...KE, why: "Východ." };
const pack: Pack = { id: "test", title: "Test", lang: "sk", license: "CC0-1.0", adult: false, version: 1, questions: [kosice] };

describe("maps", () => {
  it("measures great-circle distances", () => {
    expect(distanceKm(BA, KE)).toBeCloseTo(312, -1);
    expect(distanceKm({ lat: 0, lon: 179 }, { lat: 0, lon: -179 })).toBeCloseTo(222, 0); // across the date line
  });
  it("turns drawing units back into the same coordinates", () => {
    for (const id of MAP_IDS) {
      const { w, h, project, unproject } = MAPS[id];
      for (const fx of [0.01, 0.3, 0.5, 0.99])
        for (const fy of [0.01, 0.4, 0.99]) {
          const [x, y] = project(unproject(fx * w, fy * h));
          expect(x).toBeCloseTo(fx * w, 4);
          expect(y).toBeCloseTo(fy * h, 4);
        }
    }
  });
  it("draws the line the short way over the globe, across the date line on the world map", () => {
    const vegas = { lat: 36.17, lon: -115.15 };
    const [out, back] = linesBetween("world", { lat: 40, lon: 145 }, vegas);
    expect(out!.at(-1)![0]).toBeGreaterThan(1000); // leaves on the right …
    expect(back![0]![0]).toBeLessThan(0); // … and comes back on the left
    expect(back!.at(-1)![0]).toBeCloseTo(MAPS.world.project(vegas)[0], 6);
    const moscow = { lat: 55.75, lon: 37.6 };
    const one = linesBetween("world", moscow, vegas);
    expect(one).toHaveLength(1);
    expect(Math.min(...one[0]!.map((p) => p[1]))).toBeLessThan(MAPS.world.project(moscow)[1]); // bends north of both
    for (const line of [out!, one[0]!]) for (const [i, p] of line.entries()) if (i) expect(Math.abs(p[0] - line[i - 1]![0])).toBeLessThan(40); // no jumps
    expect(linesBetween("slovakia", BA, KE)).toHaveLength(1);
    expect(linesBetween("world", BA, BA)[0]!.flat().every(Number.isFinite)).toBe(true);
    expect(linesBetween("world", { lat: 0, lon: 0 }, { lat: 0, lon: 180 })[0]!.flat().every(Number.isFinite)).toBe(true);
  });
  it("puts places where they belong", () => {
    const [bx, by] = MAPS.slovakia.project(BA);
    const [kx, ky] = MAPS.slovakia.project(KE);
    expect(bx).toBeLessThan(kx);
    expect(by).toBeGreaterThan(ky); // Košice lies further north
    expect(onMap("europe", { lat: 64.15, lon: -21.94 })).toBe(true); // Reykjavík
    expect(onMap("europe", { lat: 35.17, lon: 33.36 })).toBe(true); // Nicosia
    expect(onMap("europe", { lat: 40.7, lon: -74 })).toBe(false);
    expect(onMap("world", { lat: -54.8, lon: -68.3 })).toBe(true); // Ushuaia
    expect(isLatLon({ lat: 91, lon: 0 }) || isLatLon({ lat: "1", lon: 0 }) || isLatLon(null)).toBe(false);
  });
});

describe("map cards", () => {
  const card = makeCard(pack, kosice, createRng(1)) as MapCard;
  const r = (player: number, at: typeof BA | null) => ({ player, points: 0, answer: { type: "map" as const, at } });
  const near = { lat: KE.lat + 0.05, lon: KE.lon }; // 5.6 km

  it("scores like a number guess: closest first, a bonus for spot on, half points of distance alone", () => {
    expect(card.tolerance).toBe(15);
    expect(scoreCard(card, [r(0, BA), r(1, near), r(2, { lat: 49, lon: 20.5 })], "always", 3)).toEqual([0, 7, 3]);
    expect(scoreCard(card, [r(0, BA), r(1, null)], "always", 2)).toEqual([5, 0]);
    expect(scoreCard(card, [r(0, near)], "always", 1)).toEqual([6]);
    expect(scoreCard(card, [r(0, BA)], "always", 1)).toEqual([0]);
    expect(socialLines(card, [r(0, BA), r(1, { lat: 49, lon: 20.5 })])).toEqual([{ kind: "closest", player: 1 }]);
  });

  it("one phone: takes only real coordinates", () => {
    const s = newGame({ players: ["A"], settings: { ...DEFAULT_SETTINGS, packIds: ["test"] }, packs: [pack], seen: new Set(), seed: 1 })!;
    expect(reduce(s, { type: "submitMap", at: { lat: NaN, lon: 0 } }, [pack])).toBe(s);
    expect(reduce(s, { type: "submitMap", at: near }, [pack])).toMatchObject({ phase: "turnEnd", answer: { at: near } });
  });

  it("rooms: the place stays hidden, a pin dropped but not sent counts when time runs out", () => {
    let s = createRoom({ code: "KTVR", hostId: "h", hostName: "Jano", settings: { ...DEFAULT_ROOM_SETTINGS, packIds: ["test"], pace: "calm" }, packs: [pack], seen: [], seed: 3 })!;
    s = reduceRoom(s, { type: "join", id: "p", name: "Zuzka" }, [pack]);
    const act = (by: string, a: ClientAction) => (s = reduceRoom(s, { ...a, by, now: 1000 } as never, [pack]));
    act("h", { type: "start" });
    expect(JSON.stringify(viewFor(s, "h"))).not.toMatch(/Košice|48\.72|Východ/);
    act("h", { type: "submitMap", at: { lat: 500, lon: 0 } });
    expect(s.answers.h).toBeUndefined();
    act("p", { type: "draft", at: BA });
    act("h", { type: "submitMap", at: near });
    expect(s.phase).toBe("question");
    s = reduceRoom(s, { type: "tick", now: 10_000_000 }, [pack]);
    expect(s.results.map((x) => [x.playerId, x.points])).toEqual([["h", 7], ["p", 0]]);
  });

  it("validation: a known map, a place on it, a reason", () => {
    const errors = (q: object) => validatePack({ ...pack, questions: [{ ...kosice, ...q }] }).errors.join("\n");
    expect(errors({})).toBe("");
    expect(errors({ map: "mars" })).toContain("map musí byť");
    expect(errors({ lat: 40 })).toContain("mimo mapy");
    expect(errors({ lon: "21" })).toContain("súradnice");
    expect(errors({ place: "" })).toContain("place");
    expect(errors({ tolerance: 0 })).toContain("tolerance");
  });
});
