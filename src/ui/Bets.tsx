import { useRef, useState } from "preact/hooks";
import { closestGuesses, type BetTile } from "../engine/bets.ts";
import type { NumberCard } from "../engine/cards.ts";
import { formatValue, isYear } from "../engine/cards.ts";
import { tilesOf, type Action, type GameState, type TurnResult } from "../engine/game.ts";
import { POINTS } from "../engine/scoring.ts";
import { PLAYER_COLORS } from "./colors.ts";
import { lang, ui } from "./i18n.ts";

// Guess and bet: the guesses on the table, lowest first, with the bets as chips on them.

export interface Bettor {
  name: string;
  color: number;
}

/** One player's chip. */
function Chip({ who }: { who: Bettor }) {
  return (
    <span class="chip" style={{ background: PLAYER_COLORS[who.color % PLAYER_COLORS.length] }}>
      {who.name}
    </span>
  );
}

/** The guesses as tiles; with `onBet` they can be tapped, with `closest` the winners are marked. */
export function BetTiles<P>({
  tiles,
  unit,
  who,
  bets = () => [],
  mine,
  closest,
  onBet,
}: {
  tiles: BetTile<P>[];
  unit?: string;
  who: (p: P) => Bettor;
  /** Who bet on this tile. */
  bets?: (t: BetTile<P>) => Bettor[];
  /** The tile the player at this phone chose. */
  mine?: (t: BetTile<P>) => boolean;
  closest?: (t: BetTile<P>) => boolean;
  onBet?: (t: BetTile<P>) => void;
}) {
  return (
    <ul class={`options options--choice bets${closest ? " options--reveal" : ""}`}>
      {tiles.map((t) => {
        const chips = bets(t);
        const inner = (
          <>
            <span class="opt__text bets__value">
              {formatValue(t.value, lang, unit)}
              {unit && !isYear(t.value, unit) ? ` ${unit}` : ""}
            </span>
            <span class="opt__why bets__by">
              {ui.names(t.players.map((p) => who(p).name))}
              {closest?.(t) && ` · ${ui.bet.closest}`}
            </span>
            {chips.length > 0 && (
              <span class="bets__chips">
                <span class="visually-hidden">{ui.bet.chips}: </span>
                {chips.map((c) => (
                  <Chip who={c} key={c.color} />
                ))}
              </span>
            )}
          </>
        );
        const cls = closest ? ` opt--static ${closest(t) ? "opt--correct" : "opt--wrong"}` : mine?.(t) ? " bets__tile--mine" : "";
        return (
          <li key={t.value}>
            {onBet ? (
              <button type="button" class={`opt bets__tile${cls}`} aria-pressed={mine?.(t) ?? false} onClick={() => onBet(t)}>
                {inner}
              </button>
            ) : (
              <div class={`opt bets__tile${closest ? "" : " opt--static"}${cls}`}>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One phone: it lies in the middle and everybody bets out loud, one after another. */
export function BetTable({ state, dispatch }: { state: GameState; dispatch: (a: Action) => void }) {
  const bets = state.bets ?? [];
  const [chosen, setChosen] = useState<number | null>(null);
  const last = useRef(0);
  // In turn order; tapping a name goes back to change that bet.
  const active = chosen ?? state.order.find((p) => bets[p] == null) ?? null;
  const who = (p: number): Bettor => ({ name: state.players[p]?.name ?? "?", color: p });
  const tiles = tilesOf(state);
  const unit = state.card.type === "number" ? state.card.unit : undefined;
  const done = bets.every((b) => b != null);
  return (
    <>
      <p class="q__hint">{ui.bet.table}</p>
      <div class="segmented bets__players" role="group" aria-label={ui.bet.players}>
        {state.order.map((p) => (
          <button type="button" class="segmented__opt" aria-pressed={p === active} onClick={() => setChosen(p)}>
            {bets[p] != null && <span aria-hidden="true">✓ </span>}
            {who(p).name}
            {bets[p] != null && <span class="visually-hidden"> ({ui.bet.placed})</span>}
          </button>
        ))}
      </div>
      <p class="bets__lead" role="status">
        {active != null ? ui.bet.turn(who(active).name) : ui.bet.allPlaced}
      </p>
      <BetTiles
        tiles={tiles}
        unit={unit}
        who={who}
        bets={(t) => state.order.filter((p) => bets[p] != null && t.players.includes(bets[p]!)).map(who)}
        mine={(t) => active != null && bets[active] != null && t.players.includes(bets[active]!)}
        onBet={(t) => {
          // A double tap must not place the next player's bet too.
          if (active == null || Date.now() - last.current < 350) return;
          last.current = Date.now();
          dispatch({ type: "bet", player: active, on: t.players.includes(active) ? active : t.players[0] });
          setChosen(null);
        }}
      />
      <div class="actions">
        <button type="button" class="btn btn--primary btn--block" disabled={!done} onClick={() => dispatch({ type: "closeBets" })}>
          {ui.bet.show}
        </button>
      </div>
    </>
  );
}

/** After the bets: the same tiles with the closest one marked and everyone's chips. */
export function BetAnswer({ card, results, names, color }: { card: NumberCard; results: TurnResult[]; names: (r: TurnResult) => string; color: (r: TurnResult) => number }) {
  const value = (r: TurnResult) => (r.answer.type === "number" ? r.answer.value : null);
  const hits = closestGuesses(card, results.map(value));
  const tiles: BetTile<TurnResult>[] = [];
  for (const r of results.filter((x) => value(x) != null).sort((a, b) => value(a)! - value(b)!)) {
    const same = tiles.find((t) => t.value === value(r));
    if (same) same.players.push(r);
    else tiles.push({ value: value(r)!, players: [r] });
  }
  const who = (r: TurnResult): Bettor => ({ name: names(r), color: color(r) });
  return (
    <BetTiles
      tiles={tiles}
      unit={card.unit}
      who={who}
      bets={(t) => results.filter((r) => t.players.some((p) => p.player === r.bet)).map(who)}
      closest={(t) => hits[results.indexOf(t.players[0])]}
    />
  );
}

/** A result line's note on the bet: whom it was on and whether it paid. */
export function betDetail(card: NumberCard, results: TurnResult[], r: TurnResult, names: (r: TurnResult) => string): string | null {
  const on = results.find((x) => x.player === r.bet);
  if (r.bet == null || !on) return null;
  const hit = closestGuesses(card, results.map((x) => (x.answer.type === "number" ? x.answer.value : null)))[results.indexOf(on)];
  return ui.bet.detail(on === r ? null : names(on), hit ? POINTS.bet : 0);
}
