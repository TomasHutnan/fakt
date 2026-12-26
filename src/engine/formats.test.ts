import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { Pack } from "../content/types.ts";
import { allBut, cardFor, DEFAULT_SETTINGS, FORMATS, newGame, type Format } from "./game.ts";
import { cleanSettings, createRoom, DEFAULT_ROOM_SETTINGS, reduceRoom, viewFor } from "./room.ts";

// Kinds of cards switched off in the game setup, checked on the real packs.
const packs = readdirSync("packs")
  .filter((f) => f.endsWith(".yaml"))
  .map((f) => parse(readFileSync(`packs/${f}`, "utf8")) as Pack);
const packIds = packs.map((p) => p.id);

/** The kinds of all cards in a game's deck. */
function dealt(offFormats: Format[] | undefined): string[] {
  const g = newGame({ players: ["A"], settings: { ...DEFAULT_SETTINGS, packIds, offFormats }, packs, seen: new Set(), seed: 7 });
  if (!g) return [];
  return [...new Set(g.deck.map((key, pos) => cardFor(key, packs, g.seed, pos, offFormats)!.type))].sort();
}

describe("kinds of cards", () => {
  it("deals all kinds by default", () => {
    expect(dealt(undefined)).toEqual([...FORMATS].sort());
    expect(dealt([])).toEqual([...FORMATS].sort());
  });

  it("deals only the kinds that are on", () => {
    for (const f of FORMATS) expect(dealt(allBut(f))).toEqual([f]);
    for (const f of FORMATS) expect(dealt([f])).toEqual(FORMATS.filter((x) => x !== f).sort());
    expect(dealt(allBut("map", "country"))).toEqual(["country", "map"]);
  });

  it("starts no game without any kind", () => {
    expect(dealt([...FORMATS])).toEqual([]);
  });

  it("works in rooms, from the first card on", () => {
    const settings = cleanSettings({ ...DEFAULT_ROOM_SETTINGS, packIds, offFormats: allBut("chain") })!;
    let s = createRoom({ code: "ABCD", hostId: "h", hostName: "Jano", settings, packs, seen: [], seed: 3 })!;
    // The lobby offers the difficulties that the kinds left on have.
    const levels = new Set(packs.flatMap((p) => p.questions.filter((q) => q.type === "order").map((q) => q.difficulty)));
    expect(viewFor(s, "h", packs).playable!.chain).toEqual([...levels].sort());
    // The host can change the kinds in the lobby, also back to all of them.
    const change = (offFormats: Format[]) => reduceRoom(s, { type: "settings", settings: { offFormats }, by: "h", now: 0 } as Parameters<typeof reduceRoom>[1], packs);
    expect(change(allBut("map")).settings.offFormats).toEqual(allBut("map"));
    expect(change([]).settings.offFormats).toBeUndefined();
    expect(change([...FORMATS])).toBe(s);
    s = reduceRoom(s, { type: "start", by: "h", now: 0, seed: 5 }, packs);
    expect(s.card!.type).toBe("chain");
  });

  it("checks the list a client sends", () => {
    const clean = (offFormats: unknown) => cleanSettings({ ...DEFAULT_ROOM_SETTINGS, packIds, offFormats });
    expect(clean(undefined)).not.toHaveProperty("offFormats");
    expect(clean([])).not.toHaveProperty("offFormats");
    expect(clean(["map", "map", "timeline", 3])!.offFormats).toEqual(["map"]);
    expect(clean("map")).toBeNull();
  });
});
