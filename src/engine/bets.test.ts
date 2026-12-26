import { describe, expect, it } from "vitest";
import type { Pack } from "../content/types.ts";
import { betPoints, betTiles, closestGuesses } from "./bets.ts";
import { DEFAULT_SETTINGS, newGame, reduce, type Action, type GameState } from "./game.ts";
import { createRoom, DEFAULT_ROOM_SETTINGS, reduceRoom, viewFor, type ClientAction, type RoomState } from "./room.ts";
import { POINTS } from "./scoring.ts";
import { socialLines } from "./social.ts";

const number = (id: string, answer: number) =>
  ({ id, type: "number", prompt: `${id}?`, difficulty: 1, source: "s", answer, scale: "linear", tolerance: 5, why: "w" }) as const;
const pack: Pack = { id: "t", title: "T", lang: "sk", license: "CC0-1.0", version: 1, questions: [number("a", 100), number("b", 100), number("c", 100)] } as unknown as Pack;
const packs = [pack];

describe("bets", () => {
  it("tiles go from the lowest guess, equal guesses share one, missing ones have none", () => {
    expect(betTiles([{ player: 0, value: 30 }, { player: 1, value: 10 }, { player: 2, value: 30 }, { player: 3, value: null }])).toEqual([
      { value: 10, players: [1] },
      { value: 30, players: [0, 2] },
    ]);
  });

  it("two guesses equally far off both win; unusable ones never do", () => {
    const card = { answer: 100, scale: "linear", tolerance: 5 } as const;
    expect(closestGuesses(card, [90, 110, 70, null])).toEqual([true, true, false, false]);
    expect(betPoints(card, [90, 110, 70, null], [2, 1, 0, null])).toEqual([0, POINTS.bet, POINTS.bet, 0]);
    expect(closestGuesses({ answer: 100, scale: "log", tolerance: 0.1 }, [0, -5])).toEqual([false, false]);
  });
});

describe("guess and bet on one phone", () => {
  const start = (names: string[], extra = {}) => newGame({ players: names, settings: { ...DEFAULT_SETTINGS, packIds: ["t"], rounds: 2, ...extra }, packs, seen: new Set(), seed: 1 })!;
  const run = (s: GameState, ...as: Action[]) => as.reduce((x, a) => reduce(x, a, packs), s);
  const guess = (s: GameState, ...values: number[]) => values.reduce((x, value) => run(x, { type: "continue" }, { type: "submitNumber", value }), s);

  it("after the last guess everyone bets, then the answer comes with both kinds of points", () => {
    let s = run(start(["A", "B", "C"]), { type: "continue" }, { type: "submitNumber", value: 60 });
    expect(s.phase).toBe("handover"); // no answer before the bets, even with answers after each turn
    s = guess(s, 102, 150);
    expect(s.phase).toBe("bet");
    expect(run(s, { type: "closeBets" })).toBe(s); // not everyone has bet
    s = run(s, { type: "bet", player: 0, on: 2 }, { type: "bet", player: 0, on: 1 }, { type: "bet", player: 1, on: 1 }, { type: "bet", player: 2, on: 2 });
    expect(s.bets).toEqual([1, 1, 2]);
    s = run(s, { type: "closeBets" });
    expect(s.phase).toBe("reveal");
    const [first, second, third] = POINTS.numberRanked;
    // Errors 40, 2 and 50: C is ten tolerances off and scores nothing for the guess.
    expect(s.results.map((r) => [r.player, r.points, r.bet])).toEqual([[0, second + POINTS.bet, 1], [1, first + POINTS.numberWithinToleranceBonus + POINTS.bet, 1], [2, 0, 2]]);
    expect(third).toBe(1);
    expect(s.players.map((p) => p.score)).toEqual(s.results.map((r) => r.points));
    s = run(s, { type: "nextRound" });
    expect(s.bets ?? null).toBeNull();
  });

  it("refuses bets on nobody and by nobody", () => {
    const s = guess(start(["A", "B", "C"]), 1, 2, 3);
    expect(run(s, { type: "bet", player: 0, on: 3 }, { type: "bet", player: 3, on: 0 }, { type: "bet", player: -1, on: 0 })).toBe(s);
  });

  it("equal guesses leave nothing to bet on", () => {
    expect(guess(start(["A", "B", "C"]), 80, 80, 80).phase).toBe("reveal");
  });

  it("two players play a plain number card", () => {
    expect(guess(start(["A", "B"]), 80).phase).toBe("turnEnd");
  });

  it("a tie-break has no bets", () => {
    let s = start(["A", "B", "C"], { rounds: 1 });
    s = { ...guess(s, 100, 100, 100) };
    s = run(s, { type: "nextRound" });
    expect(s.tiebreak?.players).toEqual([0, 1, 2]);
    s = run(s, { type: "continue" }, { type: "submitNumber", value: 90 });
    expect(s.phase).toBe("turnEnd");
  });
});

describe("guess and bet in a room", () => {
  const room = (n = 3, pace: "none" | "calm" = "calm") => {
    let s = createRoom({ code: "KTVR", hostId: "h", hostName: "H", settings: { ...DEFAULT_ROOM_SETTINGS, packIds: ["t"], rounds: 2, pace }, packs, seen: [], seed: 1 })!;
    for (let i = 1; i < n; i++) s = reduceRoom(s, { type: "join", id: `p${i}`, name: `P${i}` }, packs);
    let now = 1000;
    const sim = {
      get s(): RoomState { return s; },
      act: (by: string, a: ClientAction) => void (s = reduceRoom(s, { ...a, by, now }, packs)),
      connect: (id: string, connected: boolean) => void (s = reduceRoom(s, { type: "connect", id, connected, now }, packs)),
      advance: (ms: number) => void ((now += ms), (s = reduceRoom(s, { type: "tick", now }, packs))),
    };
    sim.act("h", { type: "start" });
    return sim;
  };

  it("guesses go on show, bets stay secret until the answer", () => {
    const sim = room();
    expect(viewFor(sim.s, "h").betting).toBe(true);
    sim.act("h", { type: "submitNumber", value: 99 });
    expect(viewFor(sim.s, "p1").tiles).toEqual([]);
    sim.act("p1", { type: "submitNumber", value: 40 });
    sim.act("p2", { type: "submitNumber", value: 160 });
    expect(sim.s.phase).toBe("bet");
    sim.act("p1", { type: "bet", on: "h" });
    const seen = viewFor(sim.s, "p2");
    expect(seen.tiles.map((t) => t.players)).toEqual([["p1"], ["h"], ["p2"]]);
    expect(seen.full).toBeNull();
    expect(seen.myBet).toBeNull();
    expect(seen.players.map((p) => p.done)).toEqual([false, true, false]);
    const { players: _p, tiles: _t, ...rest } = seen;
    expect(JSON.stringify(rest)).not.toContain('"p1"');
    expect(JSON.stringify(rest)).not.toContain('"answer"');
    sim.act("p1", { type: "bet", on: "p2" }); // a bet is final
    sim.act("p2", { type: "bet", on: "p2" });
    sim.act("h", { type: "bet", on: "nobody" });
    expect(sim.s.phase).toBe("bet");
    sim.act("h", { type: "bet", on: "h" });
    expect(sim.s.phase).toBe("reveal");
    expect(sim.s.results.map((r) => r.bet)).toEqual(["h", "h", "p2"]);
    expect(sim.s.results.map((r) => r.points)).toEqual([POINTS.numberRanked[0] + POINTS.numberWithinToleranceBonus + POINTS.bet, POINTS.bet, 0]);
  });

  it("someone without a guess can still bet and win", () => {
    const sim = room();
    sim.act("h", { type: "submitNumber", value: 90 });
    sim.act("p1", { type: "submitNumber", value: 40 });
    sim.advance(32_000);
    expect(sim.s.phase).toBe("bet");
    sim.act("p2", { type: "bet", on: "h" });
    sim.advance(27_000);
    expect(sim.s.phase).toBe("reveal");
    const p2 = sim.s.results.find((r) => r.playerId === "p2")!;
    expect(p2).toEqual({ playerId: "p2", answer: { type: "number", value: null }, points: POINTS.bet, bet: "h" });
    // Counted once in the history, as an answer taken late.
    expect(sim.s.history[0].results.filter((r) => r.playerId === "p2")).toEqual([expect.objectContaining({ late: true, hit: false })]);
  });

  it("does not wait for people who left; fewer than three play without bets", () => {
    const sim = room(4, "none");
    for (const [i, id] of ["h", "p1", "p2", "p3"].entries()) sim.act(id, { type: "submitNumber", value: 50 + i });
    for (const id of ["h", "p1", "p2"]) sim.act(id, { type: "bet", on: "p3" });
    expect(sim.s.phase).toBe("bet");
    sim.connect("p3", false);
    expect(sim.s.phase).toBe("reveal");
    const two = room(3, "none");
    two.connect("p2", false);
    two.act("h", { type: "submitNumber", value: 1 });
    two.act("p1", { type: "submitNumber", value: 2 });
    expect(two.s.phase).toBe("reveal");
  });

  it("a kick takes the guess off the table and gives the bets on it back", () => {
    const sim = room(4, "none");
    for (const [i, id] of ["h", "p1", "p2", "p3"].entries()) sim.act(id, { type: "submitNumber", value: 50 + i });
    sim.act("p1", { type: "bet", on: "p3" });
    sim.act("h", { type: "kick", id: "p3" });
    expect(sim.s.phase).toBe("bet");
    expect(sim.s.bets).toEqual({});
    expect(viewFor(sim.s, "p1").tiles).toHaveLength(3);
    sim.act("h", { type: "kick", id: "p2" });
    expect(sim.s.phase).toBe("bet");
    sim.act("h", { type: "kick", id: "p1" });
    expect(sim.s.phase).toBe("reveal"); // one guess left: nothing to bet on
  });

  it("a kick keeps the bets on a guess someone else shares", () => {
    const sim = room(4, "none");
    for (const [id, value] of [["h", 50], ["p1", 70], ["p2", 70], ["p3", 90]] as const) sim.act(id, { type: "submitNumber", value });
    sim.act("h", { type: "bet", on: "p1" });
    sim.act("h", { type: "kick", id: "p1" });
    expect(sim.s.bets).toEqual({ h: "p2" });
  });

  it("the host can end the bets", () => {
    const sim = room(3, "none");
    for (const [i, id] of ["h", "p1", "p2"].entries()) sim.act(id, { type: "submitNumber", value: 50 + i });
    sim.act("p1", { type: "close" });
    expect(sim.s.phase).toBe("bet");
    sim.act("h", { type: "close" });
    expect(sim.s.phase).toBe("reveal");
  });
});

describe("remarks on bets", () => {
  const s = newGame({ players: ["A", "B", "C"], settings: { ...DEFAULT_SETTINGS, packIds: ["t"] }, packs, seen: new Set(), seed: 1 })!;
  const line = (bets: number[], values = [90, 50, 170]) => socialLines(s.card, values.map((value, player) => ({ player, answer: { type: "number", value }, points: 0, bet: bets[player] })), 5);
  it("names a closest guess nobody else believed, and a favourite that lost", () => {
    expect(line([0, 1, 1])).toEqual(expect.arrayContaining([{ kind: "outsider", player: 0 }, { kind: "badFavourite", players: [1], bets: 2 }]));
    const kinds = line([0, 0, 2]).map((l) => l.kind);
    expect(kinds).not.toContain("outsider");
    expect(kinds).not.toContain("badFavourite");
  });
});
