import type { Card, NumberCard } from "./cards.ts";
import { numberError, POINTS } from "./scoring.ts";

// Guess and bet: with three or more players a number card goes on after the guesses.
// Everyone sees all of them and bets on the one they believe is closest (their own too).
// The guesses score as always; a bet on the closest one adds POINTS.bet, a wrong one costs nothing.

/** With two players the bet would only be "mine or yours". */
export const BET_MIN_PLAYERS = 3;

/** Whether this card is played as guess and bet (a tie-break never is). */
export function isBetCard(card: Pick<Card, "type"> | null, players: number, tiebreak: boolean): boolean {
  return card?.type === "number" && players >= BET_MIN_PLAYERS && !tiebreak;
}

export interface BetTile<P> {
  value: number;
  /** Who guessed it; a bet names the first of them. */
  players: P[];
}

/** The guesses to bet on, lowest first; equal ones share a tile. */
export function betTiles<P>(guesses: { player: P; value: number | null }[]): BetTile<P>[] {
  const tiles = new Map<number, P[]>();
  for (const { player, value } of guesses) {
    if (value == null || !Number.isFinite(value)) continue;
    tiles.set(value, [...(tiles.get(value) ?? []), player]);
  }
  return [...tiles].map(([value, players]) => ({ value, players })).sort((a, b) => a.value - b.value);
}

/** Which guesses are the closest one (two can be equally close); none when nothing usable was guessed. */
export function closestGuesses(card: Pick<NumberCard, "answer" | "scale" | "tolerance">, guesses: (number | null)[]): boolean[] {
  const errors = guesses.map((g) => (g == null ? Infinity : numberError(card, g)));
  const best = Math.min(...errors);
  return errors.map((e) => Number.isFinite(e) && e === best);
}

/** Points of each bet; `bets[i]` is an index into `guesses`, or null without a bet. */
export function betPoints(card: Pick<NumberCard, "answer" | "scale" | "tolerance">, guesses: (number | null)[], bets: (number | null)[]): number[] {
  const closest = closestGuesses(card, guesses);
  return bets.map((b) => (b != null && closest[b] ? POINTS.bet : 0));
}
