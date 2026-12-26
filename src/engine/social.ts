import { closestGuesses } from "./bets.ts";
import { chainFound, isStepped, type Card } from "./cards.ts";
import type { Answer } from "./game.ts";
import { countryError, mapError, numberError, pickPoints } from "./scoring.ts";

// The jokes the table makes anyway: "only Dano picked Trenčín", end-of-game titles.
// Pure and structured; the UI turns them into Slovak sentences (sk.ts).

export interface Scored {
  /** Player index (one phone) or position in the room's player list. */
  player: number;
  answer: Answer;
  points: number;
  /** Guess and bet: whose guess this player bet on. */
  bet?: number;
}

/** How far off a number, map or country answer is, in tolerance units; Infinity without an answer. */
function guessError(card: Card, a: Answer): number {
  if (card.type === "map" && a.type === "map") return mapError(card, a.at);
  if (card.type === "country" && a.type === "country") return countryError(card, a.pick);
  return card.type === "number" && a.type === "number" && a.value != null ? numberError(card, a.value) : Infinity;
}

export type SocialLine =
  | { kind: "allRight" }
  | { kind: "nobodyRight" }
  | { kind: "onlyRight"; players: number[] }
  | { kind: "lonelyWrong"; player: number; option: string }
  | { kind: "trap"; players: number[]; option: string }
  | { kind: "complete"; players: number[] }
  | { kind: "bigBust"; player: number; lost: number }
  | { kind: "untouched"; option: string }
  | { kind: "exact"; players: number[] }
  | { kind: "near"; players: number[] }
  | { kind: "closest"; player: number }
  | { kind: "perfectOrder"; players: number[] }
  /** Guess and bet: nobody else bet on the closest guess. */
  | { kind: "outsider"; player: number }
  /** Guess and bet: most bets went to a guess that lost. */
  | { kind: "badFavourite"; players: number[]; bets: number };

/** Up to `max` lines about one card, most remarkable first. Needs at least two answers. */
export function socialLines(card: Card, results: Scored[], max = 2, tiebreak = false): SocialLine[] {
  if (results.length < 2) return [];
  const lines: { line: SocialLine; weight: number }[] = [];
  const add = (line: SocialLine, weight: number) => lines.push({ line, weight });
  const n = results.length;

  switch (card.type) {
    case "choice": {
      const chose = (r: Scored) => (r.answer.type === "choice" ? r.answer.option : -1);
      const right = results.filter((r) => card.options[chose(r)]?.correct);
      if (right.length === n) add({ kind: "allRight" }, 3);
      else if (right.length === 0) add({ kind: "nobodyRight" }, 4);
      else if (right.length <= Math.floor(n / 2) && n >= 3) add({ kind: "onlyRight", players: right.map((r) => r.player) }, 6);
      // A wrong option chosen by exactly one player while most got it right.
      if (right.length >= n - 1 && n >= 3) {
        const odd = results.find((r) => !card.options[chose(r)]?.correct && chose(r) >= 0);
        if (odd) add({ kind: "lonelyWrong", player: odd.player, option: card.options[chose(odd)].text }, 8);
      }
      // Two or more fell for the same wrong option.
      for (const [i, o] of card.options.entries()) {
        if (o.correct) continue;
        const who = results.filter((r) => chose(r) === i);
        if (who.length >= 2) add({ kind: "trap", players: who.map((r) => r.player), option: o.text }, 5 + who.length);
      }
      break;
    }
    case "pick": {
      const picks = (r: Scored) => (r.answer.type === "pick" ? r.answer : null);
      const complete = results.filter((r) => picks(r)?.status === "complete");
      if (complete.length) add({ kind: "complete", players: complete.map((r) => r.player) }, 7);
      for (const r of results) {
        const a = picks(r);
        // Only when the card was wiped (not when a wrong pick just ends the turn).
        if (a?.status !== "busted" || r.points > 0) continue;
        const found = a.picks.filter((i) => card.options[i].correct).length;
        if (found >= 3) add({ kind: "bigBust", player: r.player, lost: pickPoints(found) }, 6 + found);
      }
      for (const [i, o] of card.options.entries()) {
        const who = results.filter((r) => picks(r)?.picks.includes(i));
        if (!o.correct && who.length >= 2) add({ kind: "trap", players: who.map((r) => r.player), option: o.text }, 4 + who.length);
        if (o.correct && who.length === 0 && n >= 3) add({ kind: "untouched", option: o.text }, 3);
      }
      break;
    }
    case "chain": {
      const turn = (r: Scored) => (r.answer.type === "chain" ? r.answer : null);
      const complete = results.filter((r) => turn(r)?.status === "complete");
      if (complete.length) add({ kind: "complete", players: complete.map((r) => r.player) }, 7);
      for (const r of results) {
        const a = turn(r);
        if (a?.status !== "busted" || r.points > 0) continue;
        const found = chainFound(card, a.guesses);
        if (found >= 3) add({ kind: "bigBust", player: r.player, lost: pickPoints(found) }, 6 + found);
      }
      break;
    }
    case "map":
    case "country":
    case "number": {
      const errs = results
        .map((r) => ({ r, e: guessError(card, r.answer) }))
        .filter((x) => Number.isFinite(x.e));
      if (tiebreak) {
        // Only the closest guess counts in a tie-break: name just those, and say
        // "exact" only when the guess really was the answer. A shared closest stays quiet.
        if (!errs.length) break;
        const best = Math.min(...errs.map((x) => x.e));
        const top = errs.filter((x) => x.e === best).map((x) => x.r.player);
        if (best === 0) add({ kind: "exact", players: top }, 8);
        else if (top.length === 1 && errs.length >= 2) add({ kind: best <= 1 ? "near" : "closest", ...(best <= 1 ? { players: top } : { player: top[0] }) } as SocialLine, 8);
        break;
      }
      if (card.type === "number") betLines(card, results, add);
      const exact = errs.filter((x) => x.e === 0);
      const near = errs.filter((x) => x.e > 0 && x.e <= 1);
      if (exact.length) add({ kind: "exact", players: exact.map((x) => x.r.player) }, 8);
      else if (near.length) add({ kind: "near", players: near.map((x) => x.r.player) }, 7);
      else if (errs.length >= 2) {
        const best = Math.min(...errs.map((x) => x.e));
        const top = errs.filter((x) => x.e === best);
        if (top.length === 1) add({ kind: "closest", player: top[0].r.player }, 4);
      }
      break;
    }
    case "order": {
      const perfect = results.filter((r) => r.answer.type === "order" && r.answer.arrangement.every((item, pos) => card.solution[pos] === item));
      if (perfect.length) add({ kind: "perfectOrder", players: perfect.map((r) => r.player) }, 7);
      else add({ kind: "nobodyRight" }, 2);
      break;
    }
  }
  // Heaviest first; one line per kind.
  const seen = new Set<string>();
  return lines
    .sort((a, b) => b.weight - a.weight)
    .filter((x) => !seen.has(x.line.kind) && (seen.add(x.line.kind), true))
    .slice(0, max)
    .map((x) => x.line);
}

function betLines(card: Extract<Card, { type: "number" }>, results: Scored[], add: (line: SocialLine, weight: number) => void): void {
  const bets = results.filter((r) => r.bet != null);
  if (bets.length < 2) return;
  const value = (r: Scored | undefined) => (r?.answer.type === "number" ? r.answer.value : null);
  const closest = closestGuesses(card, results.map(value));
  const winners = results.filter((_, i) => closest[i]);
  const on = (v: number | null) => bets.filter((b) => value(results.find((r) => r.player === b.bet)) === v);
  // Betting on your own guess is no surprise to anyone.
  if (winners.length === 1 && !on(value(winners[0])).some((b) => b.player !== winners[0].player)) add({ kind: "outsider", player: winners[0].player }, 10);
  const values = new Set(results.filter((r, i) => !closest[i] && value(r) != null).map(value));
  for (const v of values) {
    const n = on(v).length;
    if (n >= 2 && n * 2 > bets.length) add({ kind: "badFavourite", players: results.filter((r) => value(r) === v).map((r) => r.player), bets: n }, 9);
  }
}

// ---------------------------------------------------------------------------
// Titles at the end of a game.

/** What the titles need to know about one finished card. */
export interface RoundRecord {
  type: Card["type"];
  results: {
    player: number;
    points: number;
    /** Pick and chain cards. */
    status?: "banked" | "busted" | "complete" | "playing";
    found?: number;
    /** Number and map cards: within tolerance. Choice: right. Order: perfect. */
    hit?: boolean;
    /** Rooms with a timer: the answer was taken at the deadline (draft, auto-banked pick or nothing sent). */
    late?: boolean;
    /** Rooms: first to hand in an answer on a non-pick card. */
    first?: boolean;
  }[];
}

/** In a tie-break only the closest guess scores, so only it counts as a hit. */
export function roundRecord(card: Card, results: Scored[], tiebreak = false): RoundRecord {
  return {
    type: card.type,
    results: results.map((r) => {
      const a = r.answer;
      const base = { player: r.player, points: r.points };
      if (card.type === "pick" && a.type === "pick")
        return { ...base, status: a.status, found: a.picks.filter((i) => card.options[i].correct).length };
      if (card.type === "chain" && a.type === "chain") return { ...base, status: a.status, found: chainFound(card, a.guesses) };
      if (card.type === "number" && a.type === "number") return { ...base, hit: a.value != null && numberError(card, a.value) <= 1 && (!tiebreak || r.points > 0) };
      if ((card.type === "map" && a.type === "map") || (card.type === "country" && a.type === "country")) return { ...base, hit: guessError(card, a) <= 1 };
      if (card.type === "choice" && a.type === "choice") return { ...base, hit: !!card.options[a.option]?.correct };
      if (card.type === "order" && a.type === "order") return { ...base, hit: a.arrangement.every((item, pos) => card.solution[pos] === item) };
      return base;
    }),
  };
}

export type TitleId = "smoliar" | "poslednaSekunda" | "blesk" | "vseved" | "ostrostrelec" | "hazarder" | "opatrnik" | "strateg" | "neomylny" | "moralny";

export interface Title {
  player: number;
  id: TitleId;
  /** The number behind the title (points lost, cards completed, …). */
  value: number;
}

/**
 * One title per player at most, each title to one player. Rare feats first; the
 * player in last place gets "Morálny víťaz" if nothing else fits. Needs 2+ players.
 */
export function titles(history: RoundRecord[], scores: number[]): Title[] {
  const n = scores.length;
  if (n < 2 || history.length === 0) return [];
  const per = Array.from({ length: n }, () => ({ busts: 0, maxLost: 0, completes: 0, hits: 0, numberHits: 0, orderHits: 0, banksLow: 0, wrong: 0, answered: 0, late: 0, firsts: 0 }));
  for (const round of history) {
    for (const r of round.results) {
      const p = per[r.player];
      if (!p) continue;
      p.answered++;
      if (r.late) p.late++;
      if (r.first) p.firsts++;
      if (isStepped(round.type)) {
        if (r.status === "busted") {
          p.busts++;
          p.wrong++;
          if (r.points === 0) p.maxLost = Math.max(p.maxLost, pickPoints(r.found ?? 0));
        }
        if (r.status === "complete") p.completes++;
        // Banked (also by the timer, or with nothing picked) after at most two right ones.
        if (r.status === "banked" && (r.found ?? 0) <= 2) p.banksLow++;
      } else if (r.hit) {
        p.hits++;
        if (round.type === "number" || round.type === "map" || round.type === "country") p.numberHits++;
        if (round.type === "order") p.orderHits++;
      } else p.wrong++;
    }
  }
  const best = (f: (p: (typeof per)[number]) => number, min: number): { player: number; value: number } | null => {
    let top: { player: number; value: number } | null = null;
    for (let i = 0; i < per.length; i++) {
      const v = f(per[i]);
      if (v >= min && (top == null || v > top.value)) top = { player: i, value: v };
    }
    return top;
  };
  const candidates: [TitleId, { player: number; value: number } | null][] = [
    ["smoliar", best((p) => p.maxLost, 6)],
    ["vseved", best((p) => p.completes, 1)],
    ["ostrostrelec", best((p) => p.numberHits, 1)],
    ["strateg", best((p) => p.orderHits, 1)],
    ["hazarder", best((p) => p.busts, 2)],
    // Mostly lets the timer run out: at least 3 times and in most of the cards they played.
    ["poslednaSekunda", best((p) => (p.late >= 3 && p.late * 3 >= p.answered * 2 ? p.late : 0), 3)],
    ["blesk", best((p) => p.firsts, 3)],
    ["opatrnik", best((p) => p.banksLow, 2)],
    ["neomylny", best((p) => (p.wrong === 0 && p.answered >= 3 ? p.answered : 0), 3)],
  ];
  const out: Title[] = [];
  const taken = new Set<number>();
  for (const [id, c] of candidates) {
    if (c && !taken.has(c.player)) {
      out.push({ player: c.player, id, value: c.value });
      taken.add(c.player);
    }
  }
  const low = Math.min(...scores);
  const last = scores.findIndex((s, i) => s === low && !taken.has(i));
  if (last >= 0 && scores.some((s) => s > low)) out.push({ player: last, id: "moralny", value: low });
  return out;
}
