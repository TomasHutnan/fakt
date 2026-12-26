import type { Pack } from "../content/types.ts";
import { buildDeck, chainFound, chainUp, isStepped, numberDecimals, type Card, type ChainWords } from "./cards.ts";
import { cardFor, FORMATS, scoreCard, typesFor, type Answer, type Format, type Mode, type TurnResult, type TurnStatus } from "./game.ts";
import { betPoints, betTiles, isBetCard, type BetTile } from "./bets.ts";
import { bringForward, isPackPickRound, lastPlace, packOptions } from "./comeback.ts";
import { canTap, type CountryMapId } from "./countries.ts";
import { isLatLon, type LatLon, type MapId } from "./geo.ts";
import { createRng } from "./rng.ts";
import { pickPoints, type WipeRule } from "./scoring.ts";
import { tiebreakKey, tiebreakPoints, tiedLeaders } from "./tiebreak.ts";
import { roundRecord, socialLines, titles, type RoundRecord, type SocialLine, type Title } from "./social.ts";

// A room: everyone plays the same card at once on their own phone.
// Pure reducer like game.ts: (state, action, packs) -> state. The server owns the
// state and sends each device a view (viewFor) that hides what it may not see yet.
// Time comes in through actions (`now`), so the reducer stays pure and testable.

export type Pace = "none" | "calm" | "fast";
export type CardKind = "pick" | "order" | "number" | "choice" | "chain" | "map" | "country";

/** Seconds to answer, by pace and card kind. Starting guesses, to tune at a playtest. */
export const ANSWER_SECONDS: Record<Exclude<Pace, "none">, Record<CardKind, number>> = {
  calm: { pick: 60, order: 45, number: 30, choice: 20, chain: 45, map: 30, country: 30 },
  fast: { pick: 35, order: 25, number: 20, choice: 12, chain: 25, map: 20, country: 20 },
};

/** Guess and bet: seconds to bet once the guesses are on show, by pace. */
export const BET_SECONDS: Record<Exclude<Pace, "none">, number> = { calm: 25, fast: 15 };

/** Seconds the last player has to pick the pack, by pace. */
export const PACK_PICK_SECONDS: Record<Exclude<Pace, "none">, number> = { calm: 20, fast: 12 };

/** Seconds the answers stay up before the room moves on by itself, by pace and card kind. */
export const REVEAL_SECONDS: Record<Exclude<Pace, "none">, Record<CardKind, number>> = {
  calm: { pick: 30, order: 25, number: 20, choice: 20, chain: 25, map: 25, country: 25 },
  fast: { pick: 20, order: 15, number: 12, choice: 12, chain: 15, map: 15, country: 15 },
};

/** After a pause, the answers stay up at least this long. */
export const RESUME_MIN_MS = 5000;

/** Answers arriving this long after the deadline still count (network delay). */
export const GRACE_MS = 1000;
export const MAX_PLAYERS = 12;
export const MAX_NAME = 24;

export interface RoomSettings {
  mode: Mode;
  rounds: number;
  target: number | null;
  wipe: WipeRule;
  showCorrectCount: boolean;
  difficulties: number[];
  packIds: string[];
  pace: Pace;
  lastPicks: boolean;
  /** Mix: kinds of cards switched off when the room was created; left out when all are on. */
  offFormats?: Format[];
}

export const PACES: Pace[] = ["none", "calm", "fast"];

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  mode: "mix",
  rounds: 10,
  target: null,
  wipe: "always",
  showCorrectCount: false,
  difficulties: [1, 2, 3],
  packIds: [],
  pace: "calm",
  lastPicks: true,
};

export interface RoomPlayer {
  id: string;
  name: string;
  score: number;
  /** Colour slot 0..MAX_PLAYERS-1, unique in the room. */
  color: number;
  connected: boolean;
}

/** bet: the guesses of a number card are on show, everyone bets on the closest. */
export type RoomPhase = "lobby" | "choosePack" | "question" | "bet" | "reveal" | "over";

/** A finished card for the titles, by player id (players may leave). */
export type RoomRound = Omit<RoundRecord, "results"> & { results: (RoundRecord["results"][number] & { playerId: string })[] };

export interface RoomResult {
  playerId: string;
  answer: Answer;
  /** All points of the card, a won bet included. */
  points: number;
  /** Guess and bet: id of the player whose guess this one bet on. */
  bet?: string;
}

export interface RoomState {
  code: string;
  seed: number;
  /** The creator; controls the room while connected. */
  hostId: string;
  players: RoomPlayer[];
  settings: RoomSettings;
  /** Question keys to avoid when dealing (the creator's seen cards and earlier games in this room). */
  seen: string[];
  deck: string[];
  deckPos: number;
  round: number;
  card: Card | null;
  phase: RoomPhase;
  /** Answers to the current card by player id. */
  answers: Record<string, Answer>;
  /**
   * Unsubmitted order, number and choice answers (what a phone currently shows), by player id.
   * Never shown to anyone; scored when the question closes for players without a submitted answer.
   * Missing in snapshots saved before drafts existed.
   */
  drafts?: Record<string, Answer>;
  /** Guess and bet: whose guess each player bet on, by player id. Missing in older snapshots. */
  bets?: Record<string, string>;
  /** Ids in the order they handed in a final answer to the current card. Missing in older snapshots. */
  submitted?: string[];
  /** Server time (ms) when the question closes; null without a time limit. */
  deadline: number | null;
  /** Full length (ms) of the running countdown, so a bar can show the share left; missing in older snapshots. */
  span?: number | null;
  /** Scored answers of the current card, filled at the reveal. */
  results: RoomResult[];
  /** Players who tapped "next" on the reveal. */
  ready: string[];
  /** Keys of cards played in the current game. */
  played: string[];
  /** Finished cards of the current game, for the titles. */
  history: RoomRound[];
  /** Last place picks the pack of the next card. */
  packChoice: { chooser: string; options: { id: string; title: string }[] } | null;
  /** Who picked the pack of the current card. */
  pickedBy: string | null;
  /** Tie-break: ids of the tied leaders who answer one extra number card; stays set once the game is over. */
  tiebreak: string[] | null;
  /** The host paused the answers on show: ms that were left on the clock (0 without a time limit); null when running. */
  paused: number | null;
}

/** What a device may ask for. The server adds `by` (the sender) and `now`. */
export type ClientAction =
  | { type: "start" }
  | { type: "pick"; option: number }
  | { type: "guess"; step: number; up: boolean }
  | { type: "bank" }
  | { type: "submitOrder"; arrangement: number[] }
  | { type: "submitNumber"; value: number }
  | { type: "submitChoice"; option: number }
  | { type: "submitMap"; at: LatLon }
  | { type: "submitCountry"; country: string }
  /** The phone's current unsent answer (one of the fields, matching the card); scored if time runs out. */
  | { type: "draft"; arrangement?: number[]; value?: number; option?: number; at?: LatLon; country?: string }
  /** Guess and bet: bet on the guess of this player; final, like a choice. */
  | { type: "bet"; on: string }
  | { type: "close" }
  | { type: "ready" }
  | { type: "next" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "kick"; id: string }
  /** A player changes their own name (lobby only). */
  | { type: "rename"; name: string }
  /** The controller changes the game settings in the lobby; the packs stay as uploaded. */
  | { type: "settings"; settings: Partial<Omit<RoomSettings, "packIds">> }
  | { type: "again" }
  | { type: "choosePack"; packId: string };

export type RoomAction =
  | (ClientAction & { by: string; now: number; seed?: number })
  | { type: "join"; id: string; name: string }
  | { type: "connect"; id: string; connected: boolean; now?: number }
  | { type: "tick"; now: number };

export interface CreateRoomInput {
  code: string;
  hostId: string;
  hostName: string;
  settings: RoomSettings;
  packs: Pack[];
  seen: string[];
  seed: number;
}

/** Returns null when the settings select no questions or the name is not usable. */
export function createRoom(input: CreateRoomInput): RoomState | null {
  const name = cleanName(input.hostName);
  if (!name) return null;
  if (dealDeck(input.packs, input.settings, input.seen, input.seed).length === 0) return null;
  return {
    code: input.code,
    seed: input.seed,
    hostId: input.hostId,
    players: [{ id: input.hostId, name, score: 0, color: 0, connected: true }],
    settings: input.settings,
    seen: input.seen,
    deck: [],
    deckPos: 0,
    round: 0,
    card: null,
    phase: "lobby",
    answers: {},
    drafts: {},
    deadline: null,
    results: [],
    ready: [],
    played: [],
    history: [],
    packChoice: null,
    pickedBy: null,
    tiebreak: null,
    paused: null,
  };
}

function dealDeck(packs: Pack[], settings: RoomSettings, seen: string[], seed: number): string[] {
  return buildDeck(
    packs,
    { packIds: settings.packIds, difficulties: settings.difficulties, types: typesFor(settings.mode, settings.offFormats), seen: new Set(seen) },
    createRng(seed),
  ).map((e) => `${e.pack.id}/${e.question.id}`);
}

/** Settings from a client, checked field by field; null when anything is off. */
export function cleanSettings(raw: unknown): RoomSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
  if (s.mode !== "mix" && s.mode !== "classic") return null;
  if (!int(s.rounds, 1, 100)) return null;
  if (s.target !== null && !int(s.target, 1, 1000)) return null;
  if (s.wipe !== "always" && s.wipe !== "firstFree") return null;
  if (typeof s.showCorrectCount !== "boolean") return null;
  if (!PACES.includes(s.pace as Pace)) return null;
  // Added after the first release: older clients leave it out. (Older clients may
  // still send doubleFinal, a removed rule; it is ignored.)
  if (s.lastPicks !== undefined && typeof s.lastPicks !== "boolean") return null;
  const diffs = s.difficulties;
  if (!Array.isArray(diffs) || diffs.length === 0 || !diffs.every((d) => d === 1 || d === 2 || d === 3)) return null;
  // Added in 1.5: older clients leave it out. Kinds this server does not know are ignored.
  if (s.offFormats !== undefined && !Array.isArray(s.offFormats)) return null;
  const off = FORMATS.filter((f) => ((s.offFormats as unknown[] | undefined) ?? []).includes(f));
  const ids = s.packIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200 || !ids.every((id) => typeof id === "string" && id.length <= 100)) return null;
  return {
    mode: s.mode,
    rounds: s.rounds as number,
    target: s.target as number | null,
    wipe: s.wipe,
    showCorrectCount: s.showCorrectCount,
    pace: s.pace as Pace,
    lastPicks: s.lastPicks !== false,
    difficulties: Array.from(new Set(diffs as number[])),
    packIds: Array.from(new Set(ids as string[])),
    ...(off.length ? { offFormats: off } : {}),
  };
}

/** Settings the controller may change in the lobby (not the packs: they were uploaded with the room). */
const LOBBY_SETTINGS = ["mode", "rounds", "target", "wipe", "showCorrectCount", "difficulties", "pace", "lastPicks"] as const;

/** The room's settings with a lobby change applied, or null when the change is invalid or leaves no questions. */
export function changedSettings(s: RoomState, patch: unknown, packs: Pack[]): RoomSettings | null {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return null;
  const merged: Record<string, unknown> = { ...s.settings };
  for (const key of LOBBY_SETTINGS) if (Object.hasOwn(patch, key)) merged[key] = (patch as Record<string, unknown>)[key];
  const next = cleanSettings({ ...merged, packIds: s.settings.packIds });
  if (!next || dealDeck(packs, next, s.seen, s.seed).length === 0) return null;
  return next;
}

/** Difficulties that have questions with the room's packs, by mode (for the lobby settings). */
function playable(s: RoomState, packs: Pack[]): Record<Mode, number[]> {
  // One pass over the packs (sent with every lobby view): the same filter as
  // buildDeck, which keeps seen questions at the end, so they count too.
  const found = { mix: new Set<number>(), classic: new Set<number>() };
  const types = { mix: typesFor("mix", s.settings.offFormats), classic: typesFor("classic") };
  for (const pack of packs) {
    if (!s.settings.packIds.includes(pack.id)) continue;
    for (const q of pack.questions)
      for (const mode of ["mix", "classic"] as const) if (types[mode].includes(q.type)) found[mode].add(q.difficulty);
  }
  const sorted = (set: Set<number>) => [1, 2, 3].filter((d) => set.has(d));
  return { mix: sorted(found.mix), classic: sorted(found.classic) };
}

export function cleanName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return name ? name : null;
}

export type JoinError = "full" | "nameTaken" | "badName";

/** Why a new player with this name cannot join, or null if they can. */
export function joinError(s: RoomState, rawName: string): JoinError | null {
  const name = cleanName(rawName);
  if (!name) return "badName";
  if (s.players.length >= MAX_PLAYERS) return "full";
  if (s.players.some((p) => p.name.toLocaleLowerCase("sk") === name.toLocaleLowerCase("sk"))) return "nameTaken";
  return null;
}

/** Why this player cannot take this new name, or null if they can (keeping their own name is fine). */
export function renameError(players: Pick<RoomPlayer, "id" | "name">[], id: string, rawName: string): Exclude<JoinError, "full"> | null {
  const name = cleanName(rawName);
  if (!name) return "badName";
  const key = name.toLocaleLowerCase("sk");
  if (players.some((p) => p.id !== id && p.name.toLocaleLowerCase("sk") === key)) return "nameTaken";
  return null;
}

/** Who may start, skip and end questions: the creator while connected, else the first connected player. */
export function controllerId(s: RoomState): string {
  const host = s.players.find((p) => p.id === s.hostId);
  if (host?.connected) return host.id;
  return s.players.find((p) => p.connected)?.id ?? host?.id ?? s.players[0]?.id ?? s.hostId;
}

export function answerSeconds(card: Card, pace: Pace): number | null {
  return pace === "none" ? null : ANSWER_SECONDS[pace][card.type];
}

/** Whether a player's answer to the current card is final. */
function isFinal(a: Answer | undefined): boolean {
  if (!a) return false;
  return a.type === "pick" || a.type === "chain" ? a.status !== "playing" : true;
}

/** Every connected player has a final answer (players who dropped out are not waited for). */
export function allAnswered(s: RoomState): boolean {
  const live = s.players.filter((p) => p.connected && answers(s, p.id));
  return live.length > 0 && live.every((p) => isFinal(s.answers[p.id]));
}

export function totalRounds(s: RoomState): number | null {
  return s.settings.target == null ? Math.min(s.settings.rounds, Math.max(s.deck.length, s.round)) : null;
}

/** Whether this player answers the current card (in a tie-break only the tied leaders do). */
export function answers(s: Pick<RoomState, "tiebreak">, id: string): boolean {
  return !s.tiebreak || s.tiebreak.includes(id);
}

export function isLastRound(s: RoomState): boolean {
  if (s.tiebreak) return true;
  if (s.deckPos >= s.deck.length - 1) return true;
  if (s.settings.target != null) return s.phase === "reveal" && s.players.some((p) => p.score >= s.settings.target!);
  return s.round >= s.settings.rounds;
}

export function reduceRoom(s: RoomState, a: RoomAction, packs: Pack[]): RoomState {
  switch (a.type) {
    case "join": {
      if (typeof a.id !== "string" || typeof a.name !== "string" || s.players.some((p) => p.id === a.id) || joinError(s, a.name)) return s;
      const used = new Set(s.players.map((p) => p.color));
      const color = Array.from({ length: MAX_PLAYERS }, (_, i) => i).find((i) => !used.has(i)) ?? 0;
      const player: RoomPlayer = { id: a.id, name: cleanName(a.name)!, score: 0, color, connected: true };
      return { ...s, players: [...s.players, player] };
    }

    case "connect": {
      if (!s.players.some((p) => p.id === a.id)) return s;
      const next = { ...s, players: s.players.map((p) => (p.id === a.id ? { ...p, connected: a.connected } : p)) };
      // Someone dropping out may leave everyone else done: do not wait for the absent.
      return a.connected || a.now == null ? next : afterChange(next, a.now, packs);
    }

    case "tick":
      if (s.deadline == null || a.now <= s.deadline + GRACE_MS) return s;
      if (s.phase === "question" || s.phase === "bet") return closeAnswers(s, a.now);
      // The answers were up long enough: everyone moves on.
      if (s.phase === "reveal") return nextCard(s, a.now, packs);
      // Nobody picked in time: the first offered pack.
      if (s.phase === "choosePack" && s.packChoice) return choosePack(s, s.packChoice.options[0].id, a.now, packs);
      return s;

    case "kick": {
      if (typeof a.id !== "string" || a.by !== controllerId(s) || a.id === a.by || !s.players.some((p) => p.id === a.id)) return s;
      const { [a.id]: _gone, ...answers } = s.answers;
      const { [a.id]: _draft, ...drafts } = s.drafts ?? {};
      // Bets on their guess go to whoever guessed the same, or back to the players who placed them.
      const same = s.bets ? roomTiles(s).find((t) => t.players.includes(a.id))?.players.find((id) => id !== a.id) : undefined;
      const bets = Object.fromEntries(
        Object.entries(s.bets ?? {}).flatMap(([by, on]) => (by === a.id ? [] : on !== a.id ? [[by, on]] : same ? [[by, same]] : [])),
      );
      const next: RoomState = {
        ...s,
        bets,
        players: s.players.filter((p) => p.id !== a.id),
        answers,
        drafts,
        results: s.results.filter((r) => r.playerId !== a.id),
        submitted: (s.submitted ?? []).filter((id) => id !== a.id),
        ready: s.ready.filter((id) => id !== a.id),
        tiebreak: s.tiebreak ? s.tiebreak.filter((id) => id !== a.id) : null,
      };
      // A tie-break needs two leaders: with fewer left the game ends on the standings.
      if (next.tiebreak && next.tiebreak.length < 2 && next.phase === "question") return { ...nextCard(next, a.now, packs), tiebreak: null };
      return afterChange(next, a.now, packs);
    }

    case "rename": {
      if (s.phase !== "lobby" || !isPlayer(s, a.by) || typeof a.name !== "string" || renameError(s.players, a.by, a.name)) return s;
      const name = cleanName(a.name)!;
      if (s.players.some((p) => p.id === a.by && p.name === name)) return s;
      return { ...s, players: s.players.map((p) => (p.id === a.by ? { ...p, name } : p)) };
    }

    case "settings": {
      if (s.phase !== "lobby" || a.by !== controllerId(s)) return s;
      const next = changedSettings(s, a.settings, packs);
      if (!next || JSON.stringify(next) === JSON.stringify(s.settings)) return s;
      return { ...s, settings: next };
    }

    case "start": {
      if (s.phase !== "lobby" || a.by !== controllerId(s)) return s;
      const seed = a.seed ?? s.seed;
      const deck = dealDeck(packs, s.settings, s.seen, seed);
      const card = firstCard(deck, packs, seed, 0, s.settings.offFormats);
      if (!card) return s;
      return beginQuestion({ ...s, seed, deck, deckPos: card.pos, round: 1, played: [] }, card.card, a.now);
    }

    case "pick": {
      if (!accepting(s, a)) return s;
      const card = s.card;
      if (card?.type !== "pick") return s;
      const prev = s.answers[a.by];
      const ans = prev?.type === "pick" ? prev : { type: "pick" as const, picks: [], status: "playing" as const };
      if (!Number.isInteger(a.option) || a.option < 0 || a.option >= card.options.length) return s;
      if (ans.status !== "playing" || ans.picks.includes(a.option)) return s;
      const picks = [...ans.picks, a.option];
      const found = picks.filter((i) => card.options[i].correct).length;
      const status = !card.options[a.option].correct ? "busted" : found === card.correctCount ? "complete" : "playing";
      return answer(s, a.by, { type: "pick", picks, status }, a.now, packs);
    }

    case "guess": {
      if (!accepting(s, a)) return s;
      const card = s.card;
      if (card?.type !== "chain" || typeof a.up !== "boolean") return s;
      const prev = s.answers[a.by];
      const ans = prev?.type === "chain" ? prev : { type: "chain" as const, guesses: [], status: "playing" as const };
      if (ans.status !== "playing" || a.step !== ans.guesses.length) return s;
      const guesses = [...ans.guesses, a.up];
      const status = a.up !== chainUp(card, a.step) ? "busted" : guesses.length === card.items.length - 1 ? "complete" : "playing";
      return answer(s, a.by, { type: "chain", guesses, status }, a.now, packs);
    }

    case "bank": {
      if (!accepting(s, a)) return s;
      const prev = s.answers[a.by];
      if ((prev?.type !== "pick" && prev?.type !== "chain") || prev.status !== "playing") return s;
      if ((prev.type === "pick" ? prev.picks : prev.guesses).length === 0) return s;
      return answer(s, a.by, { ...prev, status: "banked" }, a.now, packs);
    }

    case "submitOrder": {
      if (!accepting(s, a) || s.card?.type !== "order" || s.answers[a.by]) return s;
      const n = s.card.items.length;
      const arr = a.arrangement;
      const valid = Array.isArray(arr) && arr.length === n && new Set(arr).size === n && arr.every((i) => Number.isInteger(i) && i >= 0 && i < n);
      if (!valid) return s;
      return answer(s, a.by, { type: "order", arrangement: arr.slice() }, a.now, packs);
    }

    case "draft": {
      if (!accepting(s, a) || !s.card || s.answers[a.by]) return s;
      const d = validDraft(s.card, a);
      if (!d) return s;
      return { ...s, drafts: { ...(s.drafts ?? {}), [a.by]: d } };
    }

    case "submitNumber":
      if (!accepting(s, a) || s.card?.type !== "number" || s.answers[a.by] || typeof a.value !== "number" || !Number.isFinite(a.value)) return s;
      return answer(s, a.by, { type: "number", value: a.value }, a.now, packs);

    case "submitChoice":
      if (!accepting(s, a) || s.card?.type !== "choice" || s.answers[a.by]) return s;
      if (!Number.isInteger(a.option) || a.option < 0 || a.option >= s.card.options.length) return s;
      return answer(s, a.by, { type: "choice", option: a.option }, a.now, packs);

    case "submitCountry":
      if (!accepting(s, a) || s.card?.type !== "country" || s.answers[a.by] || !canTap(s.card.map, a.country)) return s;
      return answer(s, a.by, { type: "country", pick: a.country }, a.now, packs);
    case "submitMap":
      if (!accepting(s, a) || s.card?.type !== "map" || s.answers[a.by] || !isLatLon(a.at)) return s;
      return answer(s, a.by, { type: "map", at: { lat: a.at.lat, lon: a.at.lon } }, a.now, packs);

    case "bet": {
      if (s.phase !== "bet" || !isPlayer(s, a.by) || s.bets?.[a.by] != null || typeof a.on !== "string") return s;
      if (s.deadline != null && a.now > s.deadline + GRACE_MS) return s;
      if (!roomTiles(s).some((t) => t.players.includes(a.on))) return s;
      return afterChange({ ...s, bets: { ...s.bets, [a.by]: a.on } }, a.now, packs);
    }

    case "close":
      if ((s.phase !== "question" && s.phase !== "bet") || a.by !== controllerId(s)) return s;
      return closeAnswers(s, a.now);

    case "ready": {
      if (s.phase !== "reveal" || !isPlayer(s, a.by) || s.ready.includes(a.by)) return s;
      return afterChange({ ...s, ready: [...s.ready, a.by] }, a.now, packs);
    }

    case "next":
      if (s.phase !== "reveal" || a.by !== controllerId(s)) return s;
      return nextCard(s, a.now, packs);

    // The host holds the answers on show to talk them through: no countdown, and
    // the room waits even when everyone is ready. "next" still moves on.
    case "pause":
      if (s.phase !== "reveal" || a.by !== controllerId(s) || s.paused != null) return s;
      return { ...s, paused: s.deadline == null ? 0 : Math.max(0, s.deadline - a.now), deadline: null };

    case "resume": {
      if (s.phase !== "reveal" || a.by !== controllerId(s) || s.paused == null) return s;
      const deadline = s.settings.pace === "none" ? null : a.now + Math.max(s.paused, RESUME_MIN_MS);
      return afterChange({ ...s, paused: null, deadline }, a.now, packs);
    }

    case "choosePack": {
      if (s.phase !== "choosePack" || !s.packChoice || typeof a.packId !== "string") return s;
      const chooser = s.players.find((p) => p.id === s.packChoice!.chooser);
      // The last player picks; while they are away (or gone), the controller may.
      const allowed = a.by === s.packChoice.chooser || (a.by === controllerId(s) && !chooser?.connected);
      if (!allowed || !s.packChoice.options.some((o) => o.id === a.packId)) return s;
      return choosePack(s, a.packId, a.now, packs);
    }

    case "again": {
      if (s.phase !== "over" || a.by !== controllerId(s)) return s;
      return {
        ...s,
        seed: a.seed ?? s.seed + 1,
        seen: Array.from(new Set([...s.seen, ...s.played])),
        players: s.players.map((p) => ({ ...p, score: 0 })),
        deck: [],
        deckPos: 0,
        round: 0,
        card: null,
        phase: "lobby",
        answers: {},
        drafts: {},
        deadline: null,
        results: [],
        ready: [],
        played: [],
        history: [],
        packChoice: null,
        pickedBy: null,
        tiebreak: null,
        paused: null,
      };
    }

    default:
      // Unknown actions (e.g. from a newer or broken client) change nothing.
      return s;
  }
}

/** A draft that would be a valid submitted answer to this card, or null. */
function validDraft(card: Card, a: { arrangement?: unknown; value?: unknown; option?: unknown; at?: unknown; country?: unknown }): Answer | null {
  if (card.type === "order") {
    const n = card.items.length;
    const arr = a.arrangement;
    const ok = Array.isArray(arr) && arr.length === n && new Set(arr).size === n && arr.every((i) => Number.isInteger(i) && i >= 0 && i < n);
    return ok ? { type: "order", arrangement: (arr as number[]).slice() } : null;
  }
  if (card.type === "map") return isLatLon(a.at) ? { type: "map", at: { lat: a.at.lat, lon: a.at.lon } } : null;
  if (card.type === "country") return canTap(card.map, a.country) ? { type: "country", pick: a.country } : null;
  if (card.type === "number") return typeof a.value === "number" && Number.isFinite(a.value) ? { type: "number", value: a.value } : null;
  if (card.type === "choice")
    return typeof a.option === "number" && Number.isInteger(a.option) && a.option >= 0 && a.option < card.options.length ? { type: "choice", option: a.option } : null;
  return null;
}

function isPlayer(s: RoomState, id: string): boolean {
  return s.players.some((p) => p.id === id);
}

/** An answer from this player is accepted now. */
function accepting(s: RoomState, a: { by: string; now: number }): boolean {
  if (s.phase !== "question" || !isPlayer(s, a.by) || !answers(s, a.by)) return false;
  return s.deadline == null || a.now <= s.deadline + GRACE_MS;
}

function answer(s: RoomState, id: string, ans: Answer, now: number, packs: Pack[]): RoomState {
  const submitted = s.submitted ?? [];
  return afterChange({ ...s, answers: { ...s.answers, [id]: ans }, submitted: isFinal(ans) && !submitted.includes(id) ? [...submitted, id] : submitted }, now, packs);
}

/** Closes the question once everyone answered, or moves on once everyone is ready. */
function afterChange(s: RoomState, now: number, packs: Pack[]): RoomState {
  if (s.phase === "question" && allAnswered(s)) return closeAnswers(s, now);
  if (s.phase === "bet" && allBet(s)) return closeQuestion(s, now);
  if (s.phase === "reveal" && s.paused == null) {
    const live = s.players.filter((p) => p.connected);
    if (live.length > 0 && live.every((p) => s.ready.includes(p.id))) return nextCard(s, now, packs);
  }
  return s;
}

function firstCard(deck: string[], packs: Pack[], seed: number, from: number, off?: Format[]): { card: Card; pos: number } | null {
  // Skip keys whose question disappeared (cannot happen with uploaded packs, but keeps it safe).
  for (let pos = from; pos < deck.length; pos++) {
    const card = cardFor(deck[pos], packs, seed, pos, off);
    if (card) return { card, pos };
  }
  return null;
}

function beginQuestion(s: RoomState, card: Card, now: number): RoomState {
  const secs = answerSeconds(card, s.settings.pace);
  return {
    ...s,
    card,
    phase: "question",
    answers: {},
    drafts: {},
    bets: {},
    submitted: [],
    results: [],
    ready: [],
    deadline: secs == null ? null : now + secs * 1000,
    span: secs == null ? null : secs * 1000,
  };
}

/** Whether the current card is guess and bet: enough people are here to bet. */
function betsFollow(s: RoomState): boolean {
  return isBetCard(s.card, s.players.filter((p) => p.connected).length, s.tiebreak != null);
}

/** What this player's answer to the card counts as: the one sent, or else the draft. */
function counted(s: RoomState, id: string): Answer | undefined {
  return s.answers[id] ?? (answers(s, id) ? s.drafts?.[id] : undefined);
}

/** The guesses on the table, by player id. */
function roomTiles(s: RoomState): BetTile<string>[] {
  return betTiles(
    s.players.map((p) => {
      const a = counted(s, p.id);
      return { player: p.id, value: a?.type === "number" ? a.value : null };
    }),
  );
}

/** Everyone who is connected has bet, or a kick left nothing to choose from. */
function allBet(s: RoomState): boolean {
  const live = s.players.filter((p) => p.connected);
  return roomTiles(s).length < 2 || (live.length > 0 && live.every((p) => s.bets?.[p.id] != null));
}

/** No more answers: a guess-and-bet card goes on to the bets, any other is scored. */
function closeAnswers(s: RoomState, now: number): RoomState {
  if (s.phase !== "question" || !betsFollow(s) || roomTiles(s).length < 2) return closeQuestion(s, now);
  const secs = s.settings.pace === "none" ? null : BET_SECONDS[s.settings.pace];
  // Answers and drafts stay as they are: the scoring still tells who handed in on time.
  return { ...s, phase: "bet", bets: {}, deadline: secs == null ? null : now + secs * 1000, span: secs == null ? null : secs * 1000 };
}

/** Scores the card: unfinished pick and chain turns are banked; a draft stands in for an answer never sent; the rest score nothing. */
function closeQuestion(s: RoomState, now: number): RoomState {
  const card = s.card!;
  const results: RoomResult[] = [];
  for (const p of s.players) {
    const bet = s.bets?.[p.id];
    // Someone without a guess can still bet.
    let a = counted(s, p.id) ?? (bet != null ? ({ type: "number", value: null } as const) : undefined);
    if (!a) continue;
    if ((a.type === "pick" || a.type === "chain") && a.status === "playing") a = { ...a, status: "banked" };
    results.push({ playerId: p.id, answer: a, points: 0, ...(bet != null ? { bet } : {}) });
  }
  const turns: TurnResult[] = results.map((r, i) => ({ player: i, answer: r.answer, points: 0 }));
  const points =
    s.tiebreak && card.type === "number"
      ? tiebreakPoints(card, results.map((r) => (r.answer.type === "number" ? (r.answer.value ?? NaN) : NaN)))
      : scoreCard(card, turns, s.settings.wipe, s.players.length);
  const won =
    card.type === "number"
      ? betPoints(
          card,
          results.map((r) => (r.answer.type === "number" ? r.answer.value : null)),
          results.map((r) => (r.bet == null ? null : results.findIndex((x) => x.playerId === r.bet))),
        )
      : [];
  const scored = results.map((r, i) => ({ ...r, points: (points[i] ?? 0) + (won[i] ?? 0) }));
  const rec = roundRecord(card, scored.map((r, i) => ({ player: i, answer: r.answer, points: r.points })), s.tiebreak != null);
  // Timer rooms: whoever did not hand in a final answer was taken at the deadline. Speed never scores.
  const timed = s.settings.pace !== "none";
  const sent = s.submitted ?? [];
  const firstId = !isStepped(card.type) && s.players.length >= 2 ? (sent[0] ?? null) : null;
  const recorded = rec.results.map((x) => {
    const id = scored[x.player].playerId;
    return { ...x, playerId: id, ...(timed && !isFinal(s.answers[id]) ? { late: true } : {}), ...(id === firstId ? { first: true } : {}) };
  });
  // Connected players who sent nothing and had no draft: a turn with nothing picked, or a miss.
  const silent: RoomRound["results"] = !timed
    ? []
    : s.players
        .filter((p) => p.connected && answers(s, p.id) && !scored.some((r) => r.playerId === p.id))
        .map((p) => ({ player: -1, playerId: p.id, points: 0, late: true, ...(isStepped(card.type) ? { status: "banked" as const, found: 0 } : { hit: false }) }));
  const round: RoomRound = { type: rec.type, results: [...recorded, ...silent] };
  const players = s.players.map((p) => ({
    ...p,
    score: p.score + (scored.find((r) => r.playerId === p.id)?.points ?? 0),
  }));
  const secs = s.settings.pace === "none" ? null : REVEAL_SECONDS[s.settings.pace][card.type];
  return { ...s, drafts: {}, bets: {}, submitted: [], players, results: scored, history: [...(s.history ?? []), round], phase: "reveal", deadline: secs == null ? null : now + secs * 1000, span: secs == null ? null : secs * 1000, ready: [], paused: null };
}

function nextCard(s: RoomState, now: number, packs: Pack[]): RoomState {
  s = { ...s, paused: null };
  const played = [...s.played, s.card!.key];
  const over = (): RoomState => ({ ...s, played, phase: "over", answers: {}, ready: [], deadline: null });
  if (s.tiebreak) return over();
  // The game is over: a tie for first goes to a tie-break.
  const end = (): RoomState => startTiebreak({ ...s, played }, now, packs) ?? over();
  if (isLastRound(s)) return end();
  if (s.settings.target != null && s.players.some((p) => p.score >= s.settings.target!)) return end();
  const next = firstCard(s.deck, packs, s.seed, s.deckPos + 1, s.settings.offFormats);
  if (!next) return end();
  const round = s.round + 1;
  const base: RoomState = { ...s, played, deckPos: next.pos, round, pickedBy: null, packChoice: null };
  if (s.settings.lastPicks && s.players.length > 1 && isPackPickRound(round)) {
    const ids = packOptions(s.deck, next.pos, s.seed, round);
    const options = ids.map((id) => ({ id, title: packs.find((p) => p.id === id)?.title ?? id }));
    if (options.length >= 2) {
      const chooser = s.players[lastPlace(s.players.map((p) => p.score), s.seed, round)].id;
      const secs = s.settings.pace === "none" ? null : PACK_PICK_SECONDS[s.settings.pace];
      return {
        ...base,
        card: next.card,
        phase: "choosePack",
        packChoice: { chooser, options },
        answers: {},
        results: [],
        ready: [],
        deadline: secs == null ? null : now + secs * 1000,
        span: secs == null ? null : secs * 1000,
      };
    }
  }
  return beginQuestion(base, next.card, now);
}

/** One extra number card for the players sharing the top score; null when there is no tie or no number card. */
function startTiebreak(s: RoomState, now: number, packs: Pack[]): RoomState | null {
  const tied = tiedLeaders(s.players.map((p) => p.score)).map((i) => s.players[i].id);
  if (!tied.length) return null;
  const key = tiebreakKey(s.deck, s.deckPos + 1, packs, s.settings.packIds, [...s.seen, ...s.played], s.seed);
  const card = key ? cardFor(key, packs, s.seed, s.deck.length) : null;
  if (!card) return null;
  return beginQuestion({ ...s, round: s.round + 1, pickedBy: null, packChoice: null, tiebreak: tied }, card, now);
}

function choosePack(s: RoomState, packId: string, now: number, packs: Pack[]): RoomState {
  let deck = bringForward(s.deck, s.deckPos, packId);
  let card = cardFor(deck[s.deckPos], packs, s.seed, s.deckPos, s.settings.offFormats);
  if (!card) [deck, card] = [s.deck, s.card!];
  return beginQuestion({ ...s, deck, pickedBy: s.packChoice?.chooser ?? null, packChoice: null }, card, now);
}

// ---------------------------------------------------------------------------
// Views: what one device may see.

/** A card without its answers, for the question phase. */
export type HiddenCard = {
  key: string;
  packId: string;
  packTitle: string;
  prompt: string;
  difficulty: number;
  asOf?: string;
} & (
  | { type: "pick"; options: { text: string }[]; correctCount?: number }
  | { type: "order"; direction: "asc" | "desc"; unit?: string; items: { text: string }[] }
  | { type: "number"; unit?: string; decimals: number }
  | { type: "choice"; options: { text: string }[] }
  /** The first item comes with its value; the others' values arrive with the player's own steps. */
  | { type: "chain"; words: ChainWords; items: { text: string }[]; first: string }
  | { type: "map"; map: MapId }
  | { type: "country"; map: CountryMapId }
);

export function hideCard(card: Card, showCount: boolean): HiddenCard {
  const base = {
    key: card.key,
    packId: card.packId,
    packTitle: card.packTitle,
    prompt: card.prompt,
    difficulty: card.difficulty,
    ...(card.asOf ? { asOf: card.asOf } : {}),
  };
  switch (card.type) {
    case "pick":
      return {
        ...base,
        type: "pick",
        options: card.options.map((o) => ({ text: o.text })),
        ...(showCount ? { correctCount: card.correctCount } : {}),
      };
    case "order":
      return {
        ...base,
        type: "order",
        direction: card.direction,
        ...(card.unit ? { unit: card.unit } : {}),
        items: card.items.map((it) => ({ text: it.text })),
      };
    case "number":
      return { ...base, type: "number", ...(card.unit ? { unit: card.unit } : {}), decimals: numberDecimals(card) };
    case "choice":
      return {
        ...base,
        type: "choice",
        options: card.options.map((o) => ({ text: o.text })),
      };
    case "chain":
      return { ...base, type: "chain", words: card.words, items: card.items.map((it) => ({ text: it.text })), first: card.items[0].label };
    case "map":
      return { ...base, type: "map", map: card.map };
    case "country":
      return { ...base, type: "country", map: card.map };
  }
}

/** The viewer's own answer during the question; pick turns show what their picks turned out to be. */
export type MyAnswer =
  | {
      type: "pick";
      /** `why` only once the turn is over: a reason may give away other correct options. */
      picks: { option: number; correct: boolean; why?: string }[];
      status: TurnStatus;
      points: number;
    }
  /** `labels`: values of the items compared so far, without the first one. */
  | { type: "chain"; labels: string[]; right: boolean[]; status: TurnStatus; points: number }
  | Exclude<Answer, { type: "pick" | "chain" }>;

export interface PlayerView {
  id: string;
  name: string;
  score: number;
  color: number;
  connected: boolean;
  /** Has a final answer (question) or tapped next (reveal). */
  done: boolean;
  /** Pick and chain card progress, visible to all: busting and banking are part of the fun. */
  pick?: { status: "playing" | "banked" | "busted" | "complete"; found: number };
}

export interface RoomView {
  code: string;
  phase: RoomPhase;
  round: number;
  totalRounds: number | null;
  lastRound: boolean;
  settings: Omit<RoomSettings, "packIds"> & { packCount: number };
  /** The viewer's player id; null for a big screen. */
  you: string | null;
  hostId: string;
  controller: string;
  players: PlayerView[];
  /** Hidden card while answering, the full card at the reveal. */
  card: HiddenCard | null;
  full: Card | null;
  deadline: number | null;
  /** Full length (ms) of the countdown behind `deadline`; null when unknown. */
  span: number | null;
  mine: MyAnswer | null;
  results: RoomResult[];
  /** The card is guess and bet: bets follow the guesses. */
  betting: boolean;
  /** Bet phase: the guesses to bet on, lowest first, by player id. */
  tiles: BetTile<string>[];
  /** Bet phase: whose guess the viewer bet on. */
  myBet: string | null;
  packChoice: RoomState["packChoice"];
  pickedBy: string | null;
  /** Reveal: remarks about this card; player numbers are indices into `players`. */
  social: SocialLine[];
  /** Game over: titles; player numbers are indices into `players`. */
  titles: Title[];
  /** Tie-break: ids of the players who answer. */
  tiebreak: string[] | null;
  /** A tie for the lead would go to a tie-break: the enabled packs hold a number question (always true when the packs are not given to `viewFor`). */
  canTiebreak: boolean;
  /** The host paused the answers on show. */
  paused: boolean;
  /** Game over: keys of the cards played, so every phone can remember them as seen. */
  played: string[];
  /** Big screens watching the room (filled in by the server). */
  screens?: number;
  /** Lobby, for the controller: difficulties with questions in each mode; null otherwise or without the packs. */
  playable: Record<Mode, number[]> | null;
}

export function viewFor(s: RoomState, you: string | null, packs?: Pack[]): RoomView {
  const bet = s.phase === "bet" && s.card != null;
  const question = (s.phase === "question" || bet) && s.card != null;
  const reveal = s.phase === "reveal" && s.card != null;
  const { packIds, ...settings } = s.settings;
  return {
    code: s.code,
    phase: s.phase,
    round: s.round,
    totalRounds: totalRounds(s),
    lastRound: question || reveal ? isLastRound(s) : false,
    settings: { ...settings, packCount: packIds.length },
    you: you && isPlayer(s, you) ? you : null,
    hostId: s.hostId,
    controller: controllerId(s),
    players: s.players.map((p) => playerView(s, p)),
    card: question ? hideCard(s.card!, s.settings.showCorrectCount) : null,
    full: reveal ? s.card : null,
    deadline: question || reveal || s.phase === "choosePack" ? s.deadline : null,
    span: s.span ?? null,
    mine: question && you ? myAnswer(s, you) : null,
    results: reveal ? s.results : [],
    betting: bet || (question && betsFollow(s)),
    tiles: bet ? roomTiles(s) : [],
    myBet: bet && you ? (s.bets?.[you] ?? null) : null,
    packChoice: s.phase === "choosePack" ? s.packChoice : null,
    pickedBy: question || reveal ? s.pickedBy : null,
    social: reveal ? roomSocial(s) : [],
    titles: s.phase === "over" ? roomTitles(s) : [],
    tiebreak: s.tiebreak,
    canTiebreak: !packs || tiebreakKey(s.deck, s.deckPos + 1, packs, s.settings.packIds, [...s.seen, ...s.played], s.seed) != null,
    paused: s.phase === "reveal" && s.paused != null,
    played: s.phase === "over" ? s.played : [],
    playable: s.phase === "lobby" && packs && you != null && you === controllerId(s) ? playable(s, packs) : null,
  };
}

function roomSocial(s: RoomState): SocialLine[] {
  const index = new Map(s.players.map((p, i) => [p.id, i]));
  const scored = s.results.filter((r) => index.has(r.playerId)).map((r) => ({ player: index.get(r.playerId)!, answer: r.answer, points: r.points, ...(r.bet != null && index.has(r.bet) ? { bet: index.get(r.bet)! } : {}) }));
  return socialLines(s.card!, scored, 2, s.tiebreak != null);
}

function roomTitles(s: RoomState): Title[] {
  const index = new Map(s.players.map((p, i) => [p.id, i]));
  const history: RoundRecord[] = (s.history ?? []).map((h) => ({
    type: h.type,
    results: h.results.filter((r) => index.has(r.playerId)).map(({ playerId, ...r }) => ({ ...r, player: index.get(playerId)! })),
  }));
  return titles(history, s.players.map((p) => p.score));
}

function playerView(s: RoomState, p: RoomPlayer): PlayerView {
  const a = s.answers[p.id];
  const done = s.phase === "question" ? isFinal(a) : s.phase === "bet" ? s.bets?.[p.id] != null : s.phase === "reveal" ? s.ready.includes(p.id) : false;
  const view: PlayerView = { id: p.id, name: p.name, score: p.score, color: p.color, connected: p.connected, done };
  if (s.phase === "question" && a?.type === "pick" && s.card?.type === "pick") {
    const card = s.card;
    view.pick = { status: a.status, found: a.picks.filter((i) => card.options[i].correct).length };
  }
  if (s.phase === "question" && a?.type === "chain" && s.card?.type === "chain") view.pick = { status: a.status, found: chainFound(s.card, a.guesses) };
  return view;
}

function myAnswer(s: RoomState, id: string): MyAnswer | null {
  const a = s.answers[id];
  if (!a) return null;
  const card = s.card;
  if (a.type === "chain") {
    if (card?.type !== "chain") return null;
    const right = a.guesses.map((up, i) => up === chainUp(card, i));
    const points = right.includes(false) && s.settings.wipe === "always" ? 0 : pickPoints(right.filter(Boolean).length);
    return { type: "chain", labels: right.map((_, i) => card.items[i + 1].label), right, status: a.status, points };
  }
  if (a.type !== "pick") return a;
  if (card?.type !== "pick") return null;
  // The reasons wait for the end of the turn: one could give away other correct options.
  const done = a.status !== "playing";
  const picks = a.picks.map((i) => ({ option: i, correct: card.options[i].correct, ...(done ? { why: card.options[i].why } : {}) }));
  const found = picks.filter((p) => p.correct).length;
  const points = (found < picks.length && s.settings.wipe === "always" ? 0 : pickPoints(found));
  return { type: "pick", picks, status: a.status, points };
}
