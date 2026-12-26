import { createContext, Fragment, type ComponentChildren } from "preact";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Pack } from "../content/types.ts";
import type { Card, ChainWords, ChoiceCard, CountryCard, MapCard, NumberCard, OrderCard, PickCard } from "../engine/cards.ts";
import { chainFound, formatValue, numberDecimals } from "../engine/cards.ts";
import { parseNumber } from "./number.ts";
import {
  currentPlayer,
  hasBets,
  headsToTiebreak,
  isLastTurn,
  scoreCard,
  standings,
  type Action,
  type Answer,
  type GameState,
  type TurnResult,
  type TurnStatus,
} from "../engine/game.ts";
import { nextPickWorth, orderPoints, pickPoints } from "../engine/scoring.ts";
import { socialLines, titles } from "../engine/social.ts";
import { QuickSettings } from "./QuickSettings.tsx";
import { useScrollTop } from "./scroll.ts";
import { BetAnswer, betDetail, BetTable } from "./Bets.tsx";
import { ChainAnswer, ChainTurn } from "./Chain.tsx";
import { CountryAnswer, CountryInput, countryText, distanceText, MapAnswer, MapInput, PinDot, type CountryPick, type MapPin } from "./Map.tsx";
import { PackPicker, SocialList, TitleList } from "./Comeback.tsx";
import { cardRef, ratingFields, type CardRef } from "./links.ts";
import { DEMO, ReportPanel, send } from "./Report.tsx";
import { KEYS, load, save } from "./storage.ts";
import { lang, ui } from "./i18n.ts";
import { tie } from "./typo.ts";

interface Props {
  state: GameState;
  dispatch: (a: Action) => void;
  onQuit: () => void;
  onPlayAgain: () => void;
  /** Packs in play, to list the game's cards on the game-over screen. */
  packs: Pack[];
}

const Dispatch = createContext<(a: Action) => void>(() => {});

export function Game(props: Props) {
  return (
    <Dispatch.Provider value={props.dispatch}>
      <GameInner {...props} />
    </Dispatch.Provider>
  );
}

function GameInner({ state, dispatch, onQuit, onPlayAgain, packs }: Props) {
  const [confirmQuit, setConfirmQuit] = useState(false);
  const s = state;
  // Close the quit dialog whenever the game moves on.
  useEffect(() => setConfirmQuit(false), [s.phase, s.round, s.turn]);
  // Every new screen starts at the top; only the turn's own answers (play -> turnEnd) stay where the player is.
  useScrollTop(`${s.round}-${s.turn}-${s.phase === "turnEnd" ? "play" : s.phase}`);
  const totalRounds = s.settings.target == null ? Math.max(s.round, Math.min(s.settings.rounds, s.deck.length)) : null;

  if (s.phase === "over") return <GameOver state={s} packs={packs} onHome={onQuit} onPlayAgain={onPlayAgain} />;

  if (s.phase === "choosePack" && s.packChoice) {
    const chooser = s.players[s.packChoice.player].name;
    return (
      <div class="screen screen--game">
        <header class="topbar">
          <span class="topbar__title">{s.tiebreak ? ui.tiebreakRound : ui.round(s.round, totalRounds)}</span>
          <ScoreStrip state={s} />
          <QuickSettings />
        </header>
        <PackPicker
          options={s.packChoice.options.map((id) => ({ id, title: packs.find((p) => p.id === id)?.title ?? id }))}
          lead={ui.packPickWait(chooser)}
          canChoose
          onChoose={(packId) => dispatch({ type: "choosePack", packId })}
        />
      </div>
    );
  }

  if (s.phase === "handover") {
    const name = s.players[currentPlayer(s)].name;
    return (
      <button type="button" class="handover" onClick={() => dispatch({ type: "continue" })}>
        <span class="handover__round">{s.tiebreak ? ui.tiebreakRound : ui.round(s.round, totalRounds)}</span>
        {s.tiebreak && <span class="handover__hint">{ui.tiebreakHint}</span>}
        <span class="handover__label">{ui.passTo}</span>
        <span class="handover__name">{name}</span>
        <span class="handover__hint">{ui.tapToContinue}</span>
      </button>
    );
  }

  return (
    <div class="screen screen--game">
      <header class="topbar">
        <span class="topbar__title">{s.tiebreak ? ui.tiebreakRound : ui.round(s.round, totalRounds)}</span>
        <ScoreStrip state={s} />
        <QuickSettings />
        <button type="button" class="btn btn--ghost btn--small topbar__quit" onClick={() => setConfirmQuit(true)}>
          {ui.quit}
        </button>
      </header>
      {confirmQuit && (
        <div class="confirm" role="alertdialog" aria-label={ui.quitConfirm}>
          <p>{ui.quitConfirm}</p>
          <div class="row">
            <button type="button" class="btn btn--danger" onClick={onQuit}>
              {ui.yes}
            </button>
            <button type="button" class="btn" onClick={() => setConfirmQuit(false)}>
              {ui.no}
            </button>
          </div>
        </div>
      )}
      {s.phase === "reveal" ? <Reveal state={s} dispatch={dispatch} packs={packs} /> : s.phase === "bet" ? <BetRound state={s} dispatch={dispatch} /> : <Turn key={`${s.round}-${s.turn}`} state={s} dispatch={dispatch} />}
    </div>
  );
}

function ScoreStrip({ state }: { state: GameState }) {
  if (state.players.length < 2) return <span class="topbar__meta">{ui.pointsNow(state.players[0].score)}</span>;
  const active = state.phase === "reveal" || state.phase === "bet" ? -1 : currentPlayer(state);
  return (
    <ol class="scorestrip" aria-label={ui.scores}>
      {state.players.map((p, i) => (
        <li class={`scorestrip__item${i === active ? " scorestrip__item--active" : ""}`}>
          <span class="scorestrip__name">{p.name}</span>
          <span class="scorestrip__score">{p.score}</span>
        </li>
      ))}
    </ol>
  );
}

/** Pack, kind, difficulty and date of a card; also used for room cards whose answers are hidden. */
export function CardHead({
  card,
  betting,
}: {
  /** The card is guess and bet. */
  betting?: boolean;
  card: { type: string; packTitle: string; difficulty: number; asOf?: string; words?: ChainWords };
}) {
  return (
    <div class="q__meta">
      <span class="q__pack">{card.packTitle}</span>
      {card.type === "chain" && card.words && <span class="q__kind">{ui.chain[card.words].label}</span>}
      {betting && <span class="q__kind">{ui.bet.label}</span>}
      <span class={`q__difficulty q__difficulty--${card.difficulty}`}>{ui.difficultyNames[card.difficulty]}</span>
      {card.asOf && <span class="q__asof">{ui.asOf(card.asOf)}</span>}
    </div>
  );
}

/** Guess and bet: everyone has guessed, now they bet. */
function BetRound({ state, dispatch }: { state: GameState; dispatch: (a: Action) => void }) {
  return (
    <section class="q q--bet">
      <CardHead card={state.card} betting />
      <h1 class="q__prompt">{tie(state.card.prompt)}</h1>
      <BetTable state={state} dispatch={dispatch} />
    </section>
  );
}

function Turn({ state, dispatch }: { state: GameState; dispatch: (a: Action) => void }) {
  const s = state;
  const player = s.players[currentPlayer(s)];
  const solo = s.players.length === 1;
  return (
    <section
      class={`q q--${s.card.type}${(s.answer?.type === "pick" || s.answer?.type === "chain") && s.answer.status !== "playing" ? ` q--${s.answer.status}` : ""}`}
    >
      <CardHead card={s.card} betting={hasBets(s)} />
      {s.pickedBy != null && s.players[s.pickedBy] && <p class="q__picked">{ui.pickedBy(s.players[s.pickedBy].name)}</p>}
      {s.tiebreak && <p class="q__tiebreak">{ui.tiebreakNote(ui.names(s.tiebreak.players.map((i) => s.players[i]?.name ?? "?")))}</p>}
      {!solo && <p class="q__player">{player.name}</p>}
      <h1 class="q__prompt">{tie(s.card.prompt)}</h1>
      {s.card.type === "pick" && s.answer?.type === "pick" && (
        <PickTurn card={s.card} answer={s.answer} state={s} dispatch={dispatch} />
      )}
      {s.card.type === "chain" && s.answer?.type === "chain" && <ChainTurn card={s.card} answer={s.answer} state={s} dispatch={dispatch} />}
      {s.card.type === "map" && <MapTurn card={s.card} state={s} dispatch={dispatch} />}
      {s.card.type === "country" && <CountryTurn card={s.card} state={s} dispatch={dispatch} />}
      {s.card.type === "order" && <OrderTurn card={s.card} state={s} dispatch={dispatch} />}
      {s.card.type === "number" && <NumberTurn card={s.card} state={s} dispatch={dispatch} />}
      {s.card.type === "choice" && <ChoiceTurn card={s.card} state={s} dispatch={dispatch} />}
    </section>
  );
}

function PickTurn({
  card,
  answer,
  state,
  dispatch,
}: {
  card: PickCard;
  answer: Extract<Answer, { type: "pick" }>;
  state: GameState;
  dispatch: (a: Action) => void;
}) {
  const found = answer.picks.filter((i) => card.options[i].correct).length;
  const wrong = answer.picks.length - found;
  const points = wrong && state.settings.wipe === "always" ? 0 : pickPoints(found);
  const over = state.phase === "turnEnd";
  // With per-turn answers the solution is drawn into the same grid the player just used.
  const reveal = over && state.settings.revealEach;
  return (
    <>
      <div class="turnbar">
        <span class="turnbar__points">
          <span class="turnbar__num">{points}</span> <span class="turnbar__unit">{ui.pointsUnit(points)}</span>
        </span>
        {!over && <span class="turnbar__next">{ui.nextPickWorth(nextPickWorth(found))}</span>}
        {state.settings.showCorrectCount && <span class="turnbar__count">{ui.correctCount(card.correctCount)}</span>}
      </div>
      {!over && answer.picks.length === 0 && <p class="q__hint">{ui.pickHint}</p>}
      <ul class={`options${reveal ? " options--answered" : ""}`}>
        {card.options.map((o, i) => {
          const picked = answer.picks.includes(i);
          const m = optionMark(o.correct, picked, reveal);
          return (
            <li>
              <button
                type="button"
                class={`opt${m.cls}`}
                disabled={over || picked}
                aria-pressed={picked}
                onClick={() => dispatch({ type: "pick", option: i })}
              >
                <span class="opt__text">{tie(o.text)}</span>
                {m.label && <span class="visually-hidden">{` — ${m.label}`}</span>}
                {/* Reasons only once the turn is over: one could give away other correct options. */}
                {((picked && over) || reveal) && <span class="opt__why">{tie(o.why)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {over ? (
        <SteppedEnd state={state} status={answer.status} points={points} />
      ) : (
        <div class="actions">
          <button
            type="button"
            class="btn btn--primary btn--block"
            disabled={found === 0}
            onClick={() => dispatch({ type: "bank" })}
          >
            {ui.bank(points)}
          </button>
        </div>
      )}
    </>
  );
}

/** End of a pick or chain turn: stopped, wrong or everything right. */
export function SteppedEnd({ state, status, points }: { state: GameState; status: TurnStatus; points: number }) {
  return (
    <TurnEnd state={state} foot={state.settings.revealEach && <CardSource card={state.card} />}>
      <p class={`verdict verdict--${status}`}>
        <strong class="verdict__title">{status === "busted" ? ui.busted : status === "complete" ? ui.complete : ui.banked(points)}</strong>
        {status === "busted" && <span class="verdict__detail">{state.settings.wipe === "always" ? ui.bustedLose : ui.bustedKeep}</span>}
        {status === "complete" && <span class="verdict__detail">{ui.pointsNow(points)}</span>}
      </p>
      {state.settings.revealEach && <CardNote card={state.card} />}
    </TurnEnd>
  );
}

/** The way on, with the verdict above it and small print (`foot`) below. */
function TurnEnd({ state, children, foot }: { state: GameState; children?: ComponentChildren; foot?: ComponentChildren }) {
  const dispatch = useContext(Dispatch);
  // Alone with per-turn answers the round summary is skipped (see advance() in game.ts).
  const label = !isLastTurn(state)
    ? ui.next
    : state.players.length === 1 && state.settings.revealEach
      ? isFinalRound(state)
        ? ui.finalResults
        : ui.nextRound
      : ui.showResults;
  return (
    <div class="turnend">
      {children}
      <button type="button" class="btn btn--primary btn--block" onClick={() => dispatch({ type: "endTurn" })}>
        {label}
      </button>
      {foot}
    </div>
  );
}

function OrderTurn({ card, state, dispatch }: { card: OrderCard; state: GameState; dispatch: (a: Action) => void }) {
  if (state.phase === "turnEnd") return <TurnReveal state={state} />;
  return <OrderInput items={card.items} direction={card.direction} onSubmit={(arrangement) => dispatch({ type: "submitOrder", arrangement })} />;
}

/** Drag-and-drop ordering of items (with ↑/↓ buttons); reports item indices in the chosen order. */
export function OrderInput({
  items: cardItems,
  direction,
  onSubmit,
  onDraft,
}: {
  items: { text: string }[];
  direction: "asc" | "desc";
  onSubmit: (arrangement: number[]) => void;
  /** Called with the current arrangement after each change (not for the starting order). */
  onDraft?: (arrangement: number[]) => void;
}) {
  const [arr, setArr] = useState(() => cardItems.map((_, i) => i));
  const changed = useRef(false);
  useEffect(() => {
    if (changed.current) onDraft?.(arr);
    changed.current = true;
  }, [arr]);
  const [drag, setDrag] = useState<{ item: number; y: number } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const grab = useRef(0);
  // Latest arrangement for pointer handlers that fire before a re-render.
  const live = useRef(arr);
  live.current = arr;
  const items = () => Array.from(list.current?.children ?? []) as HTMLElement[];
  // Place the dragged row under the finger; runs after the DOM has the new order.
  useLayoutEffect(() => {
    for (const el of items()) el.style.transform = "";
    if (!drag) return;
    const el = items()[arr.indexOf(drag.item)];
    if (el) el.style.transform = `translateY(${drag.y - el.offsetTop}px)`;
  });

  const move = (pos: number, d: number) => {
    const to = pos + d;
    if (to < 0 || to >= arr.length) return;
    const next = arr.slice();
    [next[pos], next[to]] = [next[to], next[pos]];
    setArr(next);
    setNudge(false);
  };
  const onKey = (e: KeyboardEvent, pos: number) => {
    const d = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!d || e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (arr[pos + d] === undefined) return;
    const row = e.currentTarget as HTMLElement;
    move(pos, d);
    // Moving the row in the page drops its focus.
    requestAnimationFrame(() => row.focus());
  };

  // Until someone on this device has dragged a row, the first one shows that it moves.
  const [nudge, setNudge] = useState(() => !load(KEYS.dragged, false));
  // Without this the browser takes a quick flick for a scroll and swallows the next tap (on Confirm).
  // Preact cannot attach non-passive listeners; pointer events still arrive.
  useEffect(() => {
    const el = list.current!;
    const own = (e: TouchEvent) => e.cancelable && !(e.target as Element).closest("button") && e.preventDefault();
    el.addEventListener("touchstart", own, { passive: false });
    return () => el.removeEventListener("touchstart", own);
  }, []);

  // Pointer drag (mouse and touch). The dragged row follows the finger;
  // the others reorder as its centre crosses their midpoints.
  const onDown = (e: PointerEvent, item: number) => {
    if (drag || !e.isPrimary || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const el = e.currentTarget as HTMLElement;
    const top = list.current!.getBoundingClientRect().top;
    grab.current = e.clientY - top - el.offsetTop;
    el.setPointerCapture(e.pointerId);
    setDrag({ item, y: el.offsetTop });
    setNudge(false);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag || !e.isPrimary || !list.current) return;
    const y = e.clientY - list.current.getBoundingClientRect().top - grab.current;
    const els = items();
    const cur = live.current;
    const from = cur.indexOf(drag.item);
    const h = els[from]?.offsetHeight ?? 0;
    const centre = y + h / 2;
    let to = 0;
    els.forEach((el, i) => {
      if (i !== from && el.offsetTop + el.offsetHeight / 2 < centre) to++;
    });
    if (to !== from) {
      const next = cur.filter((x) => x !== drag.item);
      next.splice(to, 0, drag.item);
      live.current = next;
      setArr(next);
      if (!DEMO) save(KEYS.dragged, true);
    }
    setDrag({ item: drag.item, y });
  };
  const onUp = (e: PointerEvent) => {
    if (e.isPrimary) setDrag(null);
  };

  return (
    <>
      <p class="q__hint">
        {ui.orderHint(direction)} {ui.dragHint}
      </p>
      <ol class={`order-list${drag ? " order-list--dragging" : ""}`} ref={list}>
        {arr.map((item, pos) => {
          const dragging = drag?.item === item;
          return (
            <li
              class={`order-item order-item--draggable${dragging ? " order-item--drag" : ""}${nudge && pos === 0 ? " order-item--nudge" : ""}`}
              key={item}
              tabIndex={0}
              onKeyDown={(e) => onKey(e, pos)}
              onPointerDown={(e) => onDown(e, item)}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            >
              <span class="order-item__rank">{pos + 1}</span>
              <span class="order-item__text">{tie(cardItems[item].text)}</span>
              <span class="order-item__grip" aria-hidden="true">⠿</span>
              {/* For screen readers, which cannot drag. Keyboards move the row itself with the arrow keys. */}
              <span class="visually-hidden">
                <button type="button" tabIndex={-1} aria-label={`${ui.moveUp}: ${cardItems[item].text}`} disabled={pos === 0} onClick={() => move(pos, -1)} />
                <button type="button" tabIndex={-1} aria-label={`${ui.moveDown}: ${cardItems[item].text}`} disabled={pos === arr.length - 1} onClick={() => move(pos, 1)} />
              </span>
            </li>
          );
        })}
      </ol>
      <div class="actions">
        <button type="button" class="btn btn--primary btn--block" onClick={() => onSubmit(arr)}>
          {ui.submit}
        </button>
      </div>
    </>
  );
}

function NumberTurn({ card, state, dispatch }: { card: NumberCard; state: GameState; dispatch: (a: Action) => void }) {
  if (state.phase === "turnEnd") return <TurnReveal state={state} />;
  return <NumberInput unit={card.unit} decimals={numberDecimals(card)} betting={hasBets(state)} onSubmit={(value) => dispatch({ type: "submitNumber", value })} />;
}

/** Number guess field; `decimals` is the precision asked for. */
export function NumberInput({
  unit,
  decimals,
  betting,
  onSubmit,
  onDraft,
}: {
  unit?: string;
  decimals: number;
  /** Bets follow: say so before the guess. */
  betting?: boolean;
  onSubmit: (value: number) => void;
  /** Called with the typed number whenever it is a valid one. */
  onDraft?: (value: number) => void;
}) {
  const [raw, setRaw] = useState("");
  const [error, setError] = useState(false);
  const submit = (e: Event) => {
    e.preventDefault();
    const v = parseNumber(raw, decimals, lang === "en");
    if (!Number.isFinite(v)) return setError(true);
    onSubmit(v);
  };
  return (
    <form class="number-input" onSubmit={submit}>
      <p class="q__hint" id="number-hint">{ui.numberPrecision(decimals)}</p>
      <label class="number-input__row">
        <input
          id="number-guess"
          class="input number-input__field"
          inputMode="decimal"
          autoComplete="off"
          placeholder={ui.numberPlaceholder}
          aria-label={unit ? `${ui.numberPlaceholder} (${unit})` : ui.numberPlaceholder}
          aria-describedby="number-hint"
          value={raw}
          onInput={(e) => {
            const text = (e.target as HTMLInputElement).value;
            setRaw(text);
            setError(false);
            const v = parseNumber(text, decimals, lang === "en");
            if (Number.isFinite(v)) onDraft?.(v);
          }}
        />
        {unit && <span class="number-input__unit">{unit}</span>}
      </label>
      {error && <p class="error">{ui.numberInvalid}</p>}
      {betting && <p class="q__hint">{ui.bet.soon}</p>}
      <div class="actions">
        <button type="submit" class="btn btn--primary btn--block">
          {ui.submit}
        </button>
      </div>
    </form>
  );
}

function ChoiceTurn({ card, state, dispatch }: { card: ChoiceCard; state: GameState; dispatch: (a: Action) => void }) {
  if (state.phase === "turnEnd") return <TurnReveal state={state} />;
  return (
    <ul class="options options--choice">
      {card.options.map((o, i) => (
        <li>
          <button type="button" class="opt" onClick={() => dispatch({ type: "submitChoice", option: i })}>
            <span class="opt__text">{tie(o.text)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function MapTurn({ card, state, dispatch }: { card: MapCard; state: GameState; dispatch: (a: Action) => void }) {
  if (state.phase === "turnEnd") return <TurnReveal state={state} />;
  return <MapInput map={card.map} color={currentPlayer(state)} onSubmit={(at) => dispatch({ type: "submitMap", at })} />;
}

function CountryTurn({ card, state, dispatch }: { card: CountryCard; state: GameState; dispatch: (a: Action) => void }) {
  if (state.phase === "turnEnd") return <TurnReveal state={state} />;
  return <CountryInput map={card.map} color={currentPlayer(state)} onSubmit={(country) => dispatch({ type: "submitCountry", country })} />;
}

/** Turn end for order, number, map, country and choice when answers are shown to each player. */
function TurnReveal({ state }: { state: GameState }) {
  const s = state;
  // Only reachable with revealEach off from a game saved before that setting existed: show nothing.
  if (!s.settings.revealEach) return <TurnEnd state={s} />;
  const r = s.results[s.results.length - 1];
  if (!r) return <TurnEnd state={s} />;
  // Ranked number scoring needs everyone's guess, so points come after the round.
  const points = (s.card.type === "number" || s.card.type === "map" || s.card.type === "country") && s.players.length > 1 ? null : scoreCard(s.card, [r], s.settings.wipe, 1)[0];
  const title =
    s.card.type === "choice"
      ? points
        ? ui.correctTitle
        : ui.busted
      : s.card.type === "order"
        ? describe(s.card, r)
        : s.card.type === "map" || s.card.type === "country"
          ? describe(s.card, r)
          : s.card.type === "number"
          ? ui.yourGuess(describe(s.card, r))
          : "";
  return (
    <>
      <InPlaceAnswer card={s.card} result={r} />
      <TurnEnd state={s} foot={<CardSource card={s.card} />}>
        <p class={`verdict verdict--${points ? "complete" : points === 0 ? "busted" : "saved"}`}>
          <strong class="verdict__title">{title}</strong>
          <span class="verdict__detail">{points == null ? ui.pointsAfterRound : `+${ui.pointsNow(points)}`}</span>
        </p>
        <CardNote card={s.card} />
      </TurnEnd>
    </>
  );
}

/** How an option looks once answered: picked right/wrong, missed right, or a wrong one left alone. */
export function optionMark(correct: boolean, picked: boolean, reveal: boolean): { cls: string; label: string | null } {
  if (picked) return correct ? { cls: " opt--correct", label: ui.correctMark } : { cls: " opt--wrong", label: ui.wrongMark };
  if (!reveal) return { cls: "", label: null };
  return correct ? { cls: " opt--correct opt--missed", label: ui.missedMark } : { cls: " opt--rest", label: ui.restMark };
}

/** One player's answer drawn on the layout they answered in (same grid, same order). */
function InPlaceAnswer({ card, result }: { card: Card; result: TurnResult }) {
  const a = result.answer;
  switch (card.type) {
    case "pick":
    case "chain":
      return null; // drawn by PickTurn and ChainTurn
    case "choice": {
      const chosen = a.type === "choice" ? a.option : -1;
      return (
        <ul class={`options options--choice options--answered`}>
          {card.options.map((o, i) => {
            const m = optionMark(o.correct, i === chosen, true);
            return (
              <li>
                <button type="button" class={`opt${m.cls}`} disabled>
                  <span class="opt__text">{tie(o.text)}</span>
                  {m.label && <span class="visually-hidden">{` — ${m.label}`}</span>}
                  <span class="opt__why">{tie(o.why)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      );
    }
    case "order": {
      const arr = a.type === "order" ? a.arrangement : card.solution;
      return (
        <ol class="order-list order-list--answered">
          {arr.map((item, pos) => {
            const right = card.solution[pos] === item;
            const should = card.solution.indexOf(item) + 1;
            return (
              <li class={`order-item ${right ? "order-item--right" : "order-item--off"}`}>
                <span class="order-item__rank">{pos + 1}</span>
                <span class="order-item__text">
                  <span class="order-item__mark" aria-hidden="true">{right ? "✓ " : "✗ "}</span>
                  {tie(card.items[item].text)}
                  <span class="visually-hidden">{` — ${right ? ui.correctMark : ui.shouldBe(should)}`}</span>
                </span>
                <span class="order-item__value">{card.items[item].label}</span>
                {!right && (
                  <span class="order-item__should" aria-hidden="true">
                    {ui.shouldBe(should)}
                  </span>
                )}
                {card.items[item].why && <span class="order-item__why">{tie(card.items[item].why!)}</span>}
              </li>
            );
          })}
        </ol>
      );
    }
    case "map":
      return <MapAnswer card={card} pins={a.type === "map" && a.at ? [{ at: a.at, color: result.player }] : []} />;
    case "country":
      return <CountryAnswer card={card} picks={a.type === "country" && a.pick ? [{ country: a.pick, color: result.player }] : []} />;
    case "number":
      return (
        <>
          <div class="number-input">
            <div class="number-input__row">
              <input
                class="input number-input__field"
                readOnly
                aria-label={card.unit ? `${ui.numberPlaceholder} (${card.unit})` : ui.numberPlaceholder}
                value={a.type === "number" && a.value != null ? formatValue(a.value, lang, card.unit) : ""}
              />
              {card.unit && <span class="number-input__unit">{card.unit}</span>}
            </div>
          </div>
          <CardAnswer card={card} results={[]} names={() => ""} />
        </>
      );
  }
}

/** The solution of a card; `names` labels who chose each option. */
export function CardAnswer({
  card,
  results,
  names,
  color = (r) => r.player,
}: {
  card: Card;
  results: TurnResult[];
  names: (r: TurnResult) => string;
  /** Player colour of a map pin; players' order by default. */
  color?: (r: TurnResult) => number;
}) {
  const who = (pred: (r: TurnResult) => boolean) => results.filter(pred).map(names);
  switch (card.type) {
    case "pick":
    case "choice":
      return (
        <ul class={`options options--reveal${card.type === "choice" ? " options--choice" : ""}`}>
          {card.options.map((o, i) => {
            const w = who((r) =>
              r.answer.type === "pick" ? r.answer.picks.includes(i) : r.answer.type === "choice" && r.answer.option === i,
            );
            return (
              <li class={`opt opt--static ${o.correct ? "opt--correct" : "opt--wrong"}`}>
                <span class="opt__text">{tie(o.text)}</span>
                <span class="visually-hidden">{` — ${o.correct ? ui.correctMark : ui.wrongMark}`}</span>
                <span class="opt__why">{tie(o.why)}</span>
                {w.length > 0 && <span class="opt__who">{w.join(", ")}</span>}
              </li>
            );
          })}
        </ul>
      );
    case "chain":
      return <ChainAnswer card={card} results={results} names={names} />;
    case "map": {
      const pins = results.flatMap((r): MapPin[] => (r.answer.type === "map" && r.answer.at ? [{ at: r.answer.at, color: color(r), name: names(r) }] : []));
      return <MapAnswer card={card} pins={pins} />;
    }
    case "country": {
      const picks = results.flatMap((r): CountryPick[] => (r.answer.type === "country" && r.answer.pick ? [{ country: r.answer.pick, color: color(r), name: names(r) }] : []));
      return <CountryAnswer card={card} picks={picks} />;
    }
    case "order":
      return (
        <ol class="order-list order-list--reveal">
          {card.solution.map((item, pos) => {
            const w = who((r) => r.answer.type === "order" && r.answer.arrangement[pos] === item);
            return (
              <li class="order-item">
                <span class="order-item__rank">{pos + 1}</span>
                <span class="order-item__text">{tie(card.items[item].text)}</span>
                <span class="order-item__value">{card.items[item].label}</span>
                {card.items[item].why && <span class="order-item__why">{tie(card.items[item].why!)}</span>}
                {w.length > 0 && <span class="opt__who">{w.join(", ")} ✓</span>}
              </li>
            );
          })}
        </ol>
      );
    case "number":
      return (
        <>
          <div class="number-reveal">
            <span class="number-reveal__label">{ui.correctAnswer}</span>
            <strong class="number-reveal__value">
              {formatValue(card.answer, lang, card.unit)}
              {card.unit ? ` ${card.unit}` : ""}
            </strong>
            <span class="number-reveal__why">{tie(card.why)}</span>
          </div>
          {results.some((r) => r.bet != null) && <BetAnswer card={card} results={results} names={names} color={color} />}
        </>
      );
  }
}

/** The extra fact on a card: worth reading before moving on, so it goes above the button. */
export function CardNote({ card }: { card: Card }) {
  return card.note ? <p class="q__note">{tie(card.note)}</p> : null;
}

/** Sources and the report link: small print, goes below the button. */
export function CardSource({ card }: { card: Card }) {
  const [reporting, setReporting] = useState(false);
  return (
    <>
      <p class="q__source">
        {ui.source}:{" "}
        {card.source.split(/;\s+(?=https?:\/\/)/).map((s, i) => (
          <Fragment key={s}>
            {i > 0 && ", "}
            {/^https?:\/\//.test(s) ? (
              <a href={s} target="_blank" rel="noopener noreferrer">
                {prettySource(s)}
              </a>
            ) : (
              s
            )}
          </Fragment>
        ))}
        {" · "}
        <button type="button" class="link-btn" aria-expanded={reporting} onClick={() => setReporting(!reporting)}>
          {ui.reportCard}
        </button>
      </p>
      {reporting && <ReportPanel key={card.key} card={cardRef(card)} onClose={() => setReporting(false)} />}
    </>
  );
}

function Reveal({ state, dispatch, packs }: { state: GameState; dispatch: (a: Action) => void; packs: Pack[] }) {
  const s = state;
  const card = s.card;
  const over = useMemo(() => !!s.tiebreak || isFinalRound(s), [s]);
  const multi = s.players.length > 1;
  // Each player already saw the answer on their turn: the round ends with scores only.
  // Except on a map: everyone's pins together are the best part.
  // And bets come before the answer, so a card with bets is always shown here.
  const full = !s.settings.revealEach || hasBets(s);
  const showAnswer = full || ((card.type === "map" || card.type === "country") && multi);

  return (
    <section class={`q q--reveal q--${card.type}`}>
      <CardHead card={card} betting={hasBets(s)} />
      <h1 class="q__prompt">{tie(card.prompt)}</h1>

      {showAnswer && (
        <CardAnswer
          card={card}
          results={card.type === "pick" && !multi ? [] : s.results}
          names={(r) => s.players[r.player].name}
        />
      )}

      {!full && <h2 class="q__results-title">{ui.results}</h2>}
      <ul class="results">
        {s.results.map((r) => (
          <li class={`result${r.points > 0 ? " result--scored" : ""}`}>
            <span class="result__name">
              {(card.type === "map" || card.type === "country") && <PinDot color={r.player} />}
              {s.players[r.player].name}
            </span>
            <span class="result__detail">{resultDetail(card, s.results, r, (x) => s.players[x.player].name)}</span>
            <span class="result__points">+{r.points}</span>
          </li>
        ))}
      </ul>

      {multi && <SocialList lines={socialLines(card, s.results, 2, !!s.tiebreak)} name={(i) => s.players[i]?.name ?? "?"} />}

      {full && <CardNote card={card} />}

      <div class="actions">
        <button type="button" class="btn btn--primary btn--block" onClick={() => dispatch({ type: "nextRound" })}>
          {over ? (headsToTiebreak(s, packs) ? ui.toTiebreak : ui.finalResults) : ui.nextRound}
        </button>
      </div>

      {full && <CardSource card={card} />}
    </section>
  );
}

/** Whether the current round is the last one (scores so far plus this card's points for a target game). */
function isFinalRound(s: GameState): boolean {
  if (s.settings.target != null) {
    if (s.deckPos >= s.deck.length - 1) return true;
    if (s.phase === "reveal") return s.players.some((p) => p.score >= s.settings.target!);
    const pending = scoreCard(s.card, s.results, s.settings.wipe, s.players.length);
    return s.players.some((p, i) => p.score + s.results.reduce((n, r, j) => n + (r.player === i ? pending[j] : 0), 0) >= s.settings.target!);
  }
  return s.round >= Math.min(s.settings.rounds, s.deck.length);
}

export function describe(card: Card, r: TurnResult): string {
  const a = r.answer;
  if (card.type === "pick" && a.type === "pick") {
    const good = a.picks.filter((i) => card.options[i].correct).length;
    if (a.status === "busted") return `${ui.busted} (${good} ✓)`;
    return `${good} ✓`;
  }
  if (card.type === "chain" && a.type === "chain") {
    const good = chainFound(card, a.guesses);
    return a.status === "busted" ? `${ui.busted} (${good} ✓)` : `${good} ✓`;
  }
  if (card.type === "map" && a.type === "map") return a.at ? distanceText(card, a.at) : ui.noAnswer;
  if (card.type === "country" && a.type === "country") return a.pick ? countryText(card, a.pick) : ui.noAnswer;
  if (card.type === "order" && a.type === "order") {
    return ui.positions(orderPoints(card, a.arrangement).correctPositions, card.solution.length);
  }
  if (card.type === "number" && a.type === "number") return ui.numberGuess(a.value == null ? "–" : formatValue(a.value, lang, card.unit));
  if (card.type === "choice" && a.type === "choice") return card.options[a.option]?.text ?? ui.noAnswer;
  return "";
}

/** A result line: the answer and, on a card with bets, the bet. */
export function resultDetail(card: Card, results: TurnResult[], r: TurnResult, names: (r: TurnResult) => string): string {
  const bet = card.type === "number" ? betDetail(card, results, r, names) : null;
  return bet ? `${describe(card, r)} · ${bet}` : describe(card, r);
}

function prettySource(url: string): string {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.hostname.replace(/^www\./, "") + u.pathname).replace(/\/$/, "");
  } catch {
    return url;
  }
}

type Rating = "up" | "meh" | "down";
interface StoredRating {
  rating: Rating;
  /** Pack version when rated, so later fixes can be told apart. */
  version?: number;
}
const RATINGS: { value: Rating; icon: string; label: string }[] = [
  { value: "up", icon: "👍", label: ui.reviewUp },
  { value: "meh", icon: "😐", label: ui.reviewMeh },
  { value: "down", icon: "👎", label: ui.reviewDown },
];
/** A rating is sent once it has stayed the same this long (quick changes send only the last one). */
const RATING_DELAY_MS = 1500;

/**
 * Cards of the finished game, rated 👍 / 😐 / 👎 and sent in the background, one
 * response per card; ⚠️ opens the report panel for that card. Ratings are also
 * kept on the device so they show again after a reload.
 */
function Review({ state, packs }: { state: GameState; packs: Pack[] }) {
  const cards = useMemo(
    () =>
      state.played.flatMap((key): CardRef[] => {
        const [packId, qid] = key.split("/");
        const pack = packs.find((p) => p.id === packId);
        const q = pack?.questions.find((x) => x.id === qid);
        return pack && q ? [{ key, question: q.prompt, version: pack.version }] : [];
      }),
    [state.played, packs],
  );
  const [ratings, setRatings] = useState<Record<string, StoredRating>>(() => {
    const r = load<unknown>(KEYS.ratings, {});
    if (!r || typeof r !== "object" || Array.isArray(r)) return {};
    // Keep only well-formed entries: storage may hold data from another build.
    return Object.fromEntries(
      Object.entries(r as Record<string, unknown>).filter(([, v]) =>
        RATINGS.some((x) => x.value === (v as StoredRating | null)?.rating),
      ),
    ) as Record<string, StoredRating>;
  });
  const [reporting, setReporting] = useState<string | null>(null);
  // Ratings waiting to be sent, by card key; flushed when the screen closes.
  const pending = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; go: () => void }>());
  useEffect(
    () => () => {
      for (const p of pending.current.values()) {
        clearTimeout(p.timer);
        p.go();
      }
      pending.current.clear();
    },
    [],
  );
  if (cards.length === 0) return null;
  const rate = (c: CardRef, rating: Rating) => {
    const next = { ...ratings };
    const off = next[c.key]?.rating === rating;
    if (off) delete next[c.key];
    else next[c.key] = { rating, version: c.version };
    setRatings(next);
    // The design gallery (?demo=) must not touch real data.
    if (!DEMO) save(KEYS.ratings, next);
    const old = pending.current.get(c.key);
    if (old) clearTimeout(old.timer);
    pending.current.delete(c.key);
    if (off) return;
    const go = () => void send(ratingFields(c, RATINGS.find((r) => r.value === rating)!.icon));
    const timer = setTimeout(() => {
      pending.current.delete(c.key);
      go();
    }, RATING_DELAY_MS);
    pending.current.set(c.key, { timer, go });
  };
  return (
    <section class="review" aria-labelledby="review-title">
      <h2 class="review__title" id="review-title">
        {ui.reviewTitle}
      </h2>
      <ol class="review__list">
        {cards.map((c) => (
          <li class="review__item" key={c.key}>
            <span class="review__prompt">{tie(c.question)}</span>
            <span class="review__buttons" role="group" aria-label={c.question}>
              {RATINGS.map((r) => (
                <button
                  type="button"
                  class="btn btn--icon review__btn"
                  aria-pressed={ratings[c.key]?.rating === r.value}
                  aria-label={r.label}
                  title={r.label}
                  onClick={() => rate(c, r.value)}
                >
                  {r.icon}
                </button>
              ))}
              <button
                type="button"
                class="btn btn--icon review__btn review__btn--report"
                aria-expanded={reporting === c.key}
                aria-label={ui.reportCard}
                title={ui.reportCard}
                onClick={() => setReporting(reporting === c.key ? null : c.key)}
              >
                ⚠️
              </button>
            </span>
            {reporting === c.key && <ReportPanel key={c.key} card={c} onClose={() => setReporting(null)} />}
          </li>
        ))}
      </ol>
      <p class="field__hint">{ui.reviewHint}</p>
    </section>
  );
}

function GameOver({
  state,
  packs,
  onHome,
  onPlayAgain,
}: {
  state: GameState;
  packs: Pack[];
  onHome: () => void;
  onPlayAgain: () => void;
}) {
  const table = standings(state.players);
  const winners = table.filter((e) => e.rank === 1);
  return (
    <div class="screen screen--over">
      <header class="over__head">
        <span class="over__label">{ui.gameOver}</span>
        <h1 class="over__title">
          {state.players.length === 1
            ? ui.pointsNow(state.players[0].score)
            : winners.length > 1
              ? ui.tie
              : ui.winner(winners[0].player.name)}
        </h1>
        {state.tiebreak && <p class="over__note">{winners.length > 1 ? ui.tiebreakStillTied : ui.tiebreakDecided}</p>}
      </header>
      {state.players.length > 1 && (
        <ol class="scoreboard">
          {table.map((e) => (
            <li class={`score-row${e.rank === 1 ? " score-row--leader" : ""}`}>
              <span class="score-row__rank">{e.rank}.</span>
              <span class="score-row__name">
                <span class="score-row__text">{e.player.name}</span>
              </span>
              <span class="score-row__score">{e.player.score}</span>
            </li>
          ))}
        </ol>
      )}
      {state.players.length > 1 && (
        <TitleList titles={titles(state.history ?? [], state.players.map((p) => p.score))} name={(i) => state.players[i]?.name ?? "?"} />
      )}
      <Review state={state} packs={packs} />
      <div class="actions">
        <button type="button" class="btn btn--primary btn--block" onClick={onPlayAgain}>
          {ui.playAgain}
        </button>
        <button type="button" class="btn btn--block" onClick={onHome}>
          {ui.home}
        </button>
      </div>
    </div>
  );
}
