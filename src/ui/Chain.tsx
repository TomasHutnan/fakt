import type { ChainCard, ChainWords } from "../engine/cards.ts";
import { chainUp } from "../engine/cards.ts";
import type { Action, Answer, GameState, TurnResult } from "../engine/game.ts";
import type { HiddenCard } from "../engine/room.ts";
import { chainTurnPoints, nextPickWorth } from "../engine/scoring.ts";
import { SteppedEnd } from "./Game.tsx";
import { ui } from "./i18n.ts";
import { useStepLock } from "./lock.ts";
import { tie } from "./typo.ts";

// "Higher or lower": one item after another, each compared with the one before.
// The buttons keep their place on the screen; items already compared pile up below them.

function Row({ text, label, why, right, who }: { text: string; label?: string; why?: string; right?: boolean; who?: string }) {
  return (
    <li class={`order-item chain__row${right == null ? "" : right ? " order-item--right" : " order-item--off"}`}>
      <span class="order-item__text">
        {right != null && (
          <span class="order-item__mark" aria-hidden="true">
            {right ? "✓ " : "✗ "}
          </span>
        )}
        {tie(text)}
        {right != null && <span class="visually-hidden">{` — ${right ? ui.correctMark : ui.wrongMark}`}</span>}
      </span>
      {label && <span class="order-item__value">{label}</span>}
      {why && <span class="order-item__why">{tie(why)}</span>}
      {who && <span class="opt__who">{who} ✓</span>}
    </li>
  );
}

/** The chain while playing, for one phone and for rooms. */
export function ChainBoard({
  words,
  items,
  labels,
  right,
  points,
  over,
  onGuess,
  onBank,
}: {
  words: ChainWords;
  items: { text: string }[];
  /** Values shown so far: the first item's, then one per guess. */
  labels: string[];
  /** Whether each guess was right. */
  right: boolean[];
  points: number;
  over: boolean;
  onGuess: (step: number, up: boolean) => void;
  onBank: () => void;
}) {
  const step = right.length;
  const locked = useStepLock(step);
  const text = ui.chain[words];
  const shown = labels.map((label, i) => <Row text={items[i].text} label={label} right={i ? right[i - 1] : undefined} key={i} />);
  const next = items[step + 1];
  return (
    <>
      <div class="turnbar">
        <span class="turnbar__points">
          <span class="turnbar__num">{points}</span> <span class="turnbar__unit">{ui.pointsUnit(points)}</span>
        </span>
        {!over && <span class="turnbar__next">{ui.nextPickWorth(nextPickWorth(step))}</span>}
        {!over && <span class="turnbar__count">{ui.stepOf(step + 1, items.length - 1)}</span>}
      </div>
      {over || !next ? (
        <ol class="order-list order-list--answered">{shown}</ol>
      ) : (
        <>
          <ol class="order-list chain">{shown[step]}</ol>
          <div class="chain__next" aria-live="polite">
            <p class="q__hint">{text.hint}</p>
            <p class="chain__item">{tie(next.text)}</p>
          </div>
          <ul class="options options--pair">
            {[false, true].map((up) => (
              <li>
                <button type="button" class="opt" disabled={locked} onClick={() => onGuess(step, up)}>
                  <span class="opt__text">
                    <span aria-hidden="true">{up ? "▲ " : "▼ "}</span>
                    {up ? text.up : text.down}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" class="btn btn--primary btn--block" disabled={step === 0 || locked} onClick={onBank}>
            {ui.bank(points)}
          </button>
          {step > 0 && <ol class="order-list order-list--answered chain chain--past">{shown.slice(0, step).reverse()}</ol>}
        </>
      )}
    </>
  );
}

export function ChainTurn({ card, answer, state, dispatch }: { card: ChainCard; answer: Extract<Answer, { type: "chain" }>; state: GameState; dispatch: (a: Action) => void }) {
  const over = state.phase === "turnEnd";
  const right = answer.guesses.map((up, i) => up === chainUp(card, i));
  const points = chainTurnPoints(card, answer.guesses, state.settings.wipe);
  if (over && state.settings.revealEach)
    return (
      <>
        <ol class="order-list order-list--answered">
          {card.items.map((it, i) => (
            <Row text={it.text} label={it.label} why={it.why} right={i ? right[i - 1] : undefined} key={i} />
          ))}
        </ol>
        <SteppedEnd state={state} status={answer.status} points={points} />
      </>
    );
  return (
    <>
      <ChainBoard
        words={card.words}
        items={card.items}
        labels={card.items.slice(0, right.length + 1).map((it) => it.label)}
        right={right}
        points={points}
        over={over}
        onGuess={(step, up) => dispatch({ type: "guess", step, up })}
        onBank={() => dispatch({ type: "bank" })}
      />
      {over && <SteppedEnd state={state} status={answer.status} points={points} />}
    </>
  );
}

/** The whole chain with values and reasons; `names` labels who got each step right. */
export function ChainAnswer({ card, results, names }: { card: ChainCard; results: TurnResult[]; names: (r: TurnResult) => string }) {
  return (
    <ol class="order-list order-list--reveal">
      {card.items.map((it, i) => {
        const who = results.filter((r) => i > 0 && r.answer.type === "chain" && r.answer.guesses[i - 1] === chainUp(card, i - 1)).map(names);
        return <Row text={it.text} label={it.label} why={it.why} who={who.join(", ")} key={i} />;
      })}
    </ol>
  );
}

/** What the big screen shows while everyone plays their own chain. */
export function ChainStart({ card }: { card: Extract<HiddenCard, { type: "chain" }> }) {
  return (
    <>
      <ol class="order-list">
        <Row text={card.items[0].text} label={card.first} />
      </ol>
      <p class="q__hint">{ui.chain[card.words].hint}</p>
    </>
  );
}

