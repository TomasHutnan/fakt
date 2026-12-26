import type { Pack, QuestionType } from "../content/types.ts";
import { buildDeck, chainUp, isStepped, makeCard, makeChainCard, type Card } from "./cards.ts";
import { betPoints, betTiles, isBetCard } from "./bets.ts";
import { bringForward, isPackPickRound, lastPlace, packOptions } from "./comeback.ts";
import { canTap } from "./countries.ts";
import { isLatLon, type LatLon } from "./geo.ts";
import { createRng, type Rng } from "./rng.ts";
import { roundRecord, type RoundRecord } from "./social.ts";
import { tiebreakKey, tiebreakPoints, tiedLeaders } from "./tiebreak.ts";
import {
  chainTurnPoints,
  countryError,
  mapError,
  numberRankedPoints,
  numberSoloPoints,
  orderPoints,
  pickTurnPoints,
  POINTS,
  rankedPoints,
  soloPoints,
  type WipeRule,
} from "./scoring.ts";

// The whole game as a pure reducer: (state, action, packs) -> state.
// State is plain JSON so it can be saved to localStorage and resumed.

/** Kinds of cards as players see them: question types plus "higher or lower", which is dealt from order questions. */
export const FORMATS = ["pick", "number", "order", "chain", "choice", "map", "country"] as const;
export type Format = (typeof FORMATS)[number];

/** The list to switch off so that only these kinds of cards are dealt. */
export const allBut = (...on: Format[]): Format[] => FORMATS.filter((f) => !on.includes(f));

export interface Settings {
  /** Number of rounds; ignored when target is set. */
  rounds: number;
  /** Play until someone reaches this score (round is always finished). */
  target: number | null;
  wipe: WipeRule;
  showCorrectCount: boolean;
  /** Show the answer to each player right after their turn instead of to everyone after the round. */
  revealEach: boolean;
  /** Vibrate on picks (device preference, read from the current settings, not the saved game). */
  haptics: boolean;
  /** Short sounds on picks. */
  sound: boolean;
  difficulties: number[];
  packIds: string[];
  /** New game on several phones (a room) instead of one phone passed around. */
  online: boolean;
  /** Time to answer in rooms. */
  pace: "none" | "calm" | "fast";
  /** Every third round the player in last place picks the pack. */
  lastPicks: boolean;
  /** Kinds of cards switched off (stored this way round, so kinds added later start on). */
  offFormats?: Format[];
}

export const DEFAULT_SETTINGS: Settings = {
  rounds: 10,
  target: null,
  wipe: "always",
  showCorrectCount: false,
  revealEach: true,
  haptics: true,
  sound: false,
  difficulties: [1, 2, 3],
  packIds: [],
  online: false,
  pace: "calm",
  lastPicks: true,
};

export interface Player {
  name: string;
  score: number;
}

export type TurnStatus = "playing" | "banked" | "busted" | "complete";

export type Answer =
  | { type: "pick"; picks: number[]; status: TurnStatus }
  /** Chain: true = higher or later, one per step. */
  | { type: "chain"; guesses: boolean[]; status: TurnStatus }
  | { type: "order"; arrangement: number[] }
  | { type: "number"; value: number | null }
  | { type: "choice"; option: number }
  | { type: "map"; at: LatLon | null }
  | { type: "country"; pick: string | null };

export interface TurnResult {
  player: number;
  answer: Answer;
  /** All points of the card, a won bet included. */
  points: number;
  /** Guess and bet: the player whose guess this one bet on. */
  bet?: number;
}

/** bet: every guess of a number card is on show and the players bet, the phone lies in the middle. */
export type Phase = "choosePack" | "handover" | "play" | "turnEnd" | "bet" | "reveal" | "over";

export interface GameState {
  seed: number;
  players: Player[];
  settings: Settings;
  /** Question keys in play order, decided at the start. */
  deck: string[];
  deckPos: number;
  round: number;
  card: Card;
  /** Player indices in turn order for this round. */
  order: number[];
  /** Index into order. */
  turn: number;
  phase: Phase;
  answer: Answer | null;
  /** Answers of players who already played this card. Points filled at reveal. */
  results: TurnResult[];
  /** Guess and bet: whose guess each player bet on (by player index), null until they do. */
  bets?: (number | null)[] | null;
  /** Keys of cards played in this game. */
  played: string[];
  /** Finished cards, for the end-of-game titles (missing in games saved before titles). */
  history?: RoundRecord[];
  /** Last place picks the pack: who and from which pack ids. */
  packChoice?: { player: number; options: string[] } | null;
  /** Who picked the pack of the current card. */
  pickedBy?: number | null;
  /** Tie-break: the tied leaders who play one extra number card (stays set once the game is over). */
  tiebreak?: { players: number[] } | null;
}

export type Action =
  | { type: "continue" } // handover -> play
  | { type: "pick"; option: number }
  /** Chain: `step` is the guess's position, so a double tap cannot answer the next one too. */
  | { type: "guess"; step: number; up: boolean }
  | { type: "bank" }
  | { type: "submitOrder"; arrangement: number[] }
  | { type: "submitNumber"; value: number }
  | { type: "submitChoice"; option: number }
  | { type: "submitMap"; at: LatLon }
  | { type: "submitCountry"; country: string }
  /** Guess and bet: `player` bets on the guess of player `on`; it can be changed until the answer is shown. */
  | { type: "bet"; player: number; on: number }
  | { type: "closeBets" } // bet -> reveal, once everyone has bet
  | { type: "endTurn" } // turnEnd -> next handover or reveal
  | { type: "nextRound" } // reveal -> next round or over
  | { type: "choosePack"; packId: string }; // choosePack -> handover

/** Question types to draw from when these kinds of cards are off. */
export function typesFor(off: Format[] = []): QuestionType[] {
  const types: QuestionType[] = ["pick", "order", "number", "choice", "map", "country"];
  // Order questions stay in while either of their two forms is on.
  return types.filter((t) => !off.includes(t) || (t === "order" && !off.includes("chain")));
}

export interface NewGameInput {
  players: string[];
  settings: Settings;
  packs: Pack[];
  seen: Set<string>;
  seed: number;
}

/** Returns null when no question matches the selection. */
export function newGame({ players, settings, packs, seen, seed }: NewGameInput): GameState | null {
  const rng = createRng(seed);
  const deck = buildDeck(
    packs,
    { packIds: settings.packIds, difficulties: settings.difficulties, types: typesFor(settings.offFormats), seen },
    rng,
  ).map((e) => `${e.pack.id}/${e.question.id}`);
  if (deck.length === 0 || players.length === 0) return null;
  const card = cardFor(deck[0], packs, seed, 0, settings.offFormats);
  if (!card) return null;
  return {
    seed,
    players: players.map((name) => ({ name, score: 0 })),
    settings,
    deck,
    deckPos: 0,
    round: 1,
    card,
    order: roundOrder(players.length, 1),
    turn: 0,
    phase: players.length > 1 ? "handover" : "play",
    answer: initialAnswer(card),
    results: [],
    played: [],
  };
}

/** The card at deck position `pos`, drawn the same way on every device for a given seed. */
export function cardFor(key: string, packs: Pack[], seed: number, pos: number, off: Format[] = []): Card | null {
  const [packId, qid] = key.split("/");
  const pack = packs.find((p) => p.id === packId);
  const q = pack?.questions.find((x) => x.id === qid);
  if (!pack || !q) return null;
  // Per-card RNG so a resumed game draws the same options.
  const rng = createRng(seed + pos * 7919);
  // Some order questions are played as "higher or lower" (all or none of them when one of the two kinds is off).
  if (q.type === "order" && !off.includes("chain")) {
    if (off.includes("order") || createRng((seed ^ 0x5bd1e995) + pos)() < CHAIN_SHARE) return makeChainCard(pack, q, rng);
  }
  return makeCard(pack, q, rng);
}

/** Share of order questions dealt as "higher or lower" chains. */
export const CHAIN_SHARE = 0.5;

function roundOrder(n: number, round: number): number[] {
  return Array.from({ length: n }, (_, i) => (i + round - 1) % n);
}

function initialAnswer(card: Card): Answer {
  switch (card.type) {
    case "pick":
      return { type: "pick", picks: [], status: "playing" };
    case "chain":
      return { type: "chain", guesses: [], status: "playing" };
    case "order":
      return { type: "order", arrangement: card.items.map((_, i) => i) };
    case "number":
      return { type: "number", value: null };
    case "choice":
      return { type: "choice", option: -1 };
    case "map":
      return { type: "map", at: null };
    case "country":
      return { type: "country", pick: null };
  }
}

export function currentPlayer(s: GameState): number {
  return s.order[s.turn];
}

export function isLastTurn(s: GameState): boolean {
  return s.turn === s.order.length - 1;
}

export function reduce(s: GameState, a: Action, packs: Pack[]): GameState {
  switch (a.type) {
    case "continue":
      return s.phase === "handover" ? { ...s, phase: "play" } : s;

    case "pick": {
      if (s.phase !== "play" || s.card.type !== "pick" || s.answer?.type !== "pick") return s;
      const ans = s.answer;
      if (ans.status !== "playing" || ans.picks.includes(a.option)) return s;
      const opt = s.card.options[a.option];
      if (!opt) return s;
      const picks = [...ans.picks, a.option];
      const found = picks.filter((i) => s.card.type === "pick" && s.card.options[i].correct).length;
      const status = !opt.correct ? "busted" : found === s.card.correctCount ? "complete" : "playing";
      const answer: Answer = { type: "pick", picks, status };
      return status === "playing" ? { ...s, answer } : finishTurn({ ...s, answer }, packs);
    }

    case "guess": {
      if (s.phase !== "play" || s.card.type !== "chain" || s.answer?.type !== "chain") return s;
      const { guesses: before, status: was } = s.answer;
      if (was !== "playing" || a.step !== before.length) return s;
      const guesses = [...before, a.up];
      const status = a.up !== chainUp(s.card, a.step) ? "busted" : guesses.length === s.card.items.length - 1 ? "complete" : "playing";
      const answer: Answer = { type: "chain", guesses, status };
      return status === "playing" ? { ...s, answer } : finishTurn({ ...s, answer }, packs);
    }

    case "bank":
      if (s.phase !== "play" || (s.answer?.type !== "pick" && s.answer?.type !== "chain") || s.answer.status !== "playing") return s;
      return finishTurn({ ...s, answer: { ...s.answer, status: "banked" } }, packs);

    case "submitOrder":
      if (s.phase !== "play" || s.card.type !== "order") return s;
      return finishTurn({ ...s, answer: { type: "order", arrangement: a.arrangement } }, packs);

    case "submitNumber":
      if (s.phase !== "play" || s.card.type !== "number" || !Number.isFinite(a.value)) return s;
      return finishTurn({ ...s, answer: { type: "number", value: a.value } }, packs);

    case "submitChoice":
      if (s.phase !== "play" || s.card.type !== "choice") return s;
      if (a.option < 0 || a.option >= s.card.options.length) return s;
      return finishTurn({ ...s, answer: { type: "choice", option: a.option } }, packs);

    case "submitCountry":
      if (s.phase !== "play" || s.card.type !== "country" || !canTap(s.card.map, a.country)) return s;
      return finishTurn({ ...s, answer: { type: "country", pick: a.country } }, packs);
    case "submitMap":
      if (s.phase !== "play" || s.card.type !== "map" || !isLatLon(a.at)) return s;
      return finishTurn({ ...s, answer: { type: "map", at: { lat: a.at.lat, lon: a.at.lon } } }, packs);

    case "bet": {
      if (s.phase !== "bet" || !s.bets || s.bets[a.player] === undefined) return s;
      if (!tilesOf(s).some((t) => t.players.includes(a.on))) return s;
      return { ...s, bets: s.bets.map((b, i) => (i === a.player ? a.on : b)) };
    }

    case "closeBets":
      return s.phase === "bet" && s.bets?.every((b) => b != null) ? reveal(s) : s;

    case "endTurn":
      return s.phase === "turnEnd" ? advance(s, packs) : s;

    case "nextRound":
      return s.phase === "reveal" ? nextRound(s, packs) : s;

    case "choosePack": {
      if (s.phase !== "choosePack" || !s.packChoice?.options.includes(a.packId)) return s;
      let deck = bringForward(s.deck, s.deckPos, a.packId);
      let card = cardFor(deck[s.deckPos], packs, s.seed, s.deckPos, s.settings.offFormats);
      // The pack is gone (an import removed mid-game): keep the card already dealt.
      if (!card) [deck, card] = [s.deck, s.card];
      return {
        ...s,
        deck,
        card,
        answer: initialAnswer(card),
        phase: s.players.length > 1 ? "handover" : "play",
        pickedBy: s.packChoice.player,
        packChoice: null,
      };
    }
  }
}

/** Whether the current card is played as guess and bet: nobody may see the answer before the bets. */
export function hasBets(s: Pick<GameState, "card" | "players" | "tiebreak">): boolean {
  return isBetCard(s.card, s.players.length, !!s.tiebreak);
}

/** The guesses on the table. */
export function tilesOf(s: Pick<GameState, "results">) {
  return betTiles(s.results.map((r) => ({ player: r.player, value: r.answer.type === "number" ? r.answer.value : null })));
}

/** After a turn: hand over to the next player, or close the round. */
function advance(s: GameState, packs: Pack[]): GameState {
  if (!isLastTurn(s)) return { ...s, turn: s.turn + 1, phase: "handover", answer: initialAnswer(s.card) };
  // Nothing to bet on when everyone guessed the same.
  if (hasBets(s) && tilesOf(s).length > 1) return { ...s, phase: "bet", bets: s.players.map(() => null) };
  const r = reveal(s);
  // Alone and already shown the answer: the round summary adds nothing, go straight on.
  return s.settings.revealEach && s.players.length === 1 ? nextRound(r, packs) : r;
}

function nextRound(s: GameState, packs: Pack[]): GameState {
  const played = [...s.played, s.card.key];
  if (s.tiebreak) return { ...s, played, phase: "over" };
  // The game is over: a tie for first goes to a tie-break.
  const end = (): GameState => startTiebreak({ ...s, played }, packs) ?? { ...s, played, phase: "over" };
  if (isGameOver(s)) return end();
  // Skip keys whose question disappeared (e.g. an imported pack was removed).
  let pos = s.deckPos + 1;
  let card: Card | null = null;
  while (pos < s.deck.length && !(card = cardFor(s.deck[pos], packs, s.seed, pos, s.settings.offFormats))) pos++;
  if (!card) return end();
  const round = s.round + 1;
  const next: GameState = {
    ...s,
    played,
    deckPos: pos,
    round,
    card,
    order: roundOrder(s.players.length, round),
    turn: 0,
    phase: s.players.length > 1 ? "handover" : "play",
    answer: initialAnswer(card),
    results: [],
    bets: null,
    packChoice: null,
    pickedBy: null,
  };
  // Every third round the player in last place picks the pack (from at least two).
  if (s.settings.lastPicks && s.players.length > 1 && isPackPickRound(round)) {
    const options = packOptions(s.deck, pos, s.seed, round, (id) => packs.some((p) => p.id === id));
    if (options.length >= 2) {
      const player = lastPlace(s.players.map((p) => p.score), s.seed, round);
      return { ...next, phase: "choosePack", packChoice: { player, options } };
    }
  }
  return next;
}

/** One extra number card for the players sharing the top score; null when there is no tie or no number card. */
function startTiebreak(s: GameState, packs: Pack[]): GameState | null {
  if (s.tiebreak) return null;
  const tied = tiedLeaders(s.players.map((p) => p.score));
  if (!tied.length) return null;
  const key = tiebreakKey(s.deck, s.deckPos + 1, packs, s.settings.packIds, s.played, s.seed);
  // Its own position after the deck, so the card is drawn the same way after a reload.
  const card = key ? cardFor(key, packs, s.seed, s.deck.length) : null;
  if (!card) return null;
  return {
    ...s,
    round: s.round + 1,
    card,
    order: tied,
    turn: 0,
    phase: "handover",
    answer: initialAnswer(card),
    results: [],
    packChoice: null,
    pickedBy: null,
    tiebreak: { players: tied },
  };
}

/** The finished round will lead to a tie-break (scores at the reveal already include the round). */
export function headsToTiebreak(s: Pick<GameState, "players" | "tiebreak"> & Partial<Pick<GameState, "deck" | "deckPos" | "settings" | "played" | "seed">>, packs?: Pack[]): boolean {
  if (s.tiebreak || tiedLeaders(s.players.map((p) => p.score)).length === 0) return false;
  // Without a number question in the enabled packs the game just ends.
  if (!packs || !s.deck || s.deckPos == null || !s.settings || !s.played || s.seed == null) return true;
  return tiebreakKey(s.deck, s.deckPos + 1, packs, s.settings.packIds, s.played, s.seed) != null;
}

function finishTurn(s: GameState, packs: Pack[]): GameState {
  const result: TurnResult = { player: currentPlayer(s), answer: s.answer!, points: 0 };
  const next: GameState = { ...s, phase: "turnEnd", results: [...s.results, result] };
  // Pick and chain turns always end on their own screen (the steps were already shown).
  // Other formats skip it unless the answer is shown to each player; before bets it stays secret.
  if (hasBets(s)) return advance(next, packs);
  return isStepped(s.card.type) || s.settings.revealEach ? next : advance(next, packs);
}

function reveal(s: GameState): GameState {
  const points =
    s.tiebreak && s.card.type === "number"
      ? tiebreakPoints(s.card, s.results.map((r) => (r.answer.type === "number" ? (r.answer.value ?? NaN) : NaN)))
      : scoreCard(s.card, s.results, s.settings.wipe, s.players.length);
  const won = betsWon(s);
  const results = s.results.map((r, i) => ({ ...r, points: points[i] + won[i], ...(s.bets?.[r.player] != null ? { bet: s.bets[r.player]! } : {}) }));
  const players = s.players.map((p, i) => ({
    ...p,
    score: p.score + results.filter((r) => r.player === i).reduce((n, r) => n + r.points, 0),
  }));
  const history = [...(s.history ?? []), roundRecord(s.card, results, !!s.tiebreak)];
  return { ...s, results, players, history, bets: null, phase: "reveal" };
}

/** Points from bets, one per result. */
function betsWon(s: GameState): number[] {
  if (s.card.type !== "number" || !s.bets) return s.results.map(() => 0);
  const at = (player: number | null | undefined) => (player == null ? null : s.results.findIndex((r) => r.player === player));
  return betPoints(s.card, s.results.map((r) => (r.answer.type === "number" ? r.answer.value : null)), s.results.map((r) => at(s.bets![r.player])));
}

export function scoreCard(card: Card, results: TurnResult[], wipe: WipeRule, playerCount: number): number[] {
  switch (card.type) {
    case "pick":
      return results.map((r) => (r.answer.type === "pick" ? pickTurnPoints(card, r.answer.picks, wipe) : 0));
    case "chain":
      return results.map((r) => (r.answer.type === "chain" ? chainTurnPoints(card, r.answer.guesses, wipe) : 0));
    case "order":
      return results.map((r) => (r.answer.type === "order" ? orderPoints(card, r.answer.arrangement).points : 0));
    case "map": {
      const errors = results.map((r) => mapError(card, r.answer.type === "map" ? r.answer.at : null));
      return playerCount > 1 ? rankedPoints(errors) : errors.map(soloPoints);
    }
    case "country": {
      const errors = results.map((r) => countryError(card, r.answer.type === "country" ? r.answer.pick : null));
      return playerCount > 1 ? rankedPoints(errors) : errors.map(soloPoints);
    }
    case "choice":
      return results.map((r) => (r.answer.type === "choice" && card.options[r.answer.option]?.correct ? POINTS.choice : 0));
    case "number": {
      const guesses = results.map((r) => (r.answer.type === "number" ? (r.answer.value ?? NaN) : NaN));
      return playerCount > 1 ? numberRankedPoints(card, guesses) : guesses.map((g) => numberSoloPoints(card, g));
    }
  }
}

export function isGameOver(s: GameState): boolean {
  if (s.settings.target != null) return s.players.some((p) => p.score >= s.settings.target!);
  return s.round >= s.settings.rounds;
}

/** Standings with shared ranks for ties. */
export function standings(players: Player[]): { player: Player; index: number; rank: number }[] {
  const sorted = players.map((player, index) => ({ player, index })).sort((a, b) => b.player.score - a.player.score);
  return sorted.map((e) => ({ ...e, rank: sorted.filter((o) => o.player.score > e.player.score).length + 1 }));
}

export type { Rng };
