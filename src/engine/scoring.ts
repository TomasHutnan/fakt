import { chainFound, type ChainCard, type CountryCard, type MapCard, type NumberCard, type OrderCard, type PickCard } from "./cards.ts";
import { gapKm } from "./countries.ts";
import { distanceKm, MAPS, type LatLon } from "./geo.ts";

// All point values live here so they can be tuned after playtests.

export const POINTS = {
  orderPerPosition: 2,
  /** No bonus for a perfect order: with 4 items 3/4 is impossible, so 4/4 was already a big jump. */
  orderPerfectBonus: 0,
  choice: 4,
  numberSoloMax: 6,
  /** Ranked points for number and map guesses with 2+ players: 1st, 2nd, 3rd. */
  numberRanked: [5, 3, 1],
  numberWithinToleranceBonus: 2,
  /** Guess and bet: a bet on the closest guess. */
  bet: 3,
} as const;

export type WipeRule = "always" | "firstFree";

/** The k-th correct pick is worth min(k, 3) points, so the running total goes 1, 3, 6, 9, 12, 15. */
export const PICK_STEP_CAP = 3;

/** Points the next correct pick adds after `found` correct ones. */
export function nextPickWorth(found: number): number {
  return Math.min(found + 1, PICK_STEP_CAP);
}

export function pickPoints(correctPicks: number): number {
  let total = 0;
  for (let k = 1; k <= correctPicks; k++) total += Math.min(k, PICK_STEP_CAP);
  return total;
}

export function pickTurnPoints(card: PickCard, picks: number[], wipe: WipeRule): number {
  const correct = picks.filter((i) => card.options[i].correct).length;
  const wrong = picks.length - correct;
  if (wrong > 0 && wipe === "always") return 0;
  return pickPoints(correct);
}

/** Chains score like picks: the k-th right guess is worth min(k, 3), a wrong one wipes the card. */
export function chainTurnPoints(card: ChainCard, guesses: boolean[], wipe: WipeRule): number {
  const right = chainFound(card, guesses);
  return right < guesses.length && wipe === "always" ? 0 : pickPoints(right);
}

export function orderPoints(card: OrderCard, arrangement: number[]): { points: number; correctPositions: number } {
  const correctPositions = arrangement.filter((item, pos) => card.solution[pos] === item).length;
  const perfect = correctPositions === card.solution.length;
  return {
    correctPositions,
    points: correctPositions * POINTS.orderPerPosition + (perfect ? POINTS.orderPerfectBonus : 0),
  };
}

/**
 * Error in "tolerance units": 0..1 is within tolerance, 10 is ten times off.
 * linear: |guess - answer| / tolerance; log: |ln(guess/answer)| / ln(1 + tolerance).
 */
export function numberError(card: Pick<NumberCard, "answer" | "scale" | "tolerance">, guess: number): number {
  if (!Number.isFinite(guess)) return Infinity;
  if (card.scale === "log") {
    if (guess <= 0) return Infinity;
    return Math.abs(Math.log(guess / card.answer)) / Math.log(1 + card.tolerance);
  }
  return Math.abs(guess - card.answer) / card.tolerance;
}

/** Map pins: distance in tolerance units, so they score like number guesses. */
export function mapError(card: Pick<MapCard, "lat" | "lon" | "tolerance">, at: LatLon | null): number {
  return at ? distanceKm(card, at) / card.tolerance : Infinity;
}

/**
 * Country taps: only the right country is spot on. A neighbour is a near miss, further ones lose
 * by the gap between the borders, and beyond ten units (2 800 km on the world map) nothing counts.
 */
export function countryError(card: Pick<CountryCard, "map" | "country">, pick: string | null): number {
  if (!pick) return Infinity;
  if (pick === card.country) return 0;
  const e = 3 + gapKm(pick, card.country) / MAPS[card.map].tolerance;
  return e < 10 ? e : Infinity;
}

export function numberSoloPoints(card: NumberCard, guess: number): number {
  return soloPoints(numberError(card, guess));
}

/** Solo: full points within tolerance, falling to 0 at ten times the tolerance. */
export function soloPoints(e: number): number {
  if (e <= 1) return POINTS.numberSoloMax;
  if (e >= 10) return 0;
  return Math.round(POINTS.numberSoloMax * (1 - Math.log10(e)));
}

export function numberRankedPoints(card: NumberCard, guesses: number[]): number[] {
  return rankedPoints(guesses.map((g) => numberError(card, g)));
}

/**
 * Multiplayer: rank by closeness. Ties share a rank (1, 1, 3). The closest guess always
 * scores, however far off; other guesses ten or more times the tolerance away score
 * nothing. Within tolerance earns a bonus.
 */
export function rankedPoints(errors: number[]): number[] {
  return errors.map((e) => {
    if (!Number.isFinite(e)) return 0;
    const rank = errors.filter((other) => other < e).length;
    if (rank > 0 && e >= 10) return 0;
    const base = POINTS.numberRanked[rank] ?? 0;
    return base + (e <= 1 ? POINTS.numberWithinToleranceBonus : 0);
  });
}
