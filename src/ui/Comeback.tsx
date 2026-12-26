import type { SocialLine, Title } from "../engine/social.ts";
import { ui } from "./i18n.ts";

// Pieces shared by one-phone games and rooms: the pack pick, remarks after a
// card and titles at the end.

export function PackPicker({
  options,
  lead,
  canChoose,
  onChoose,
  hint,
}: {
  options: { id: string; title: string }[];
  lead: string;
  canChoose: boolean;
  onChoose: (id: string) => void;
  hint?: string;
}) {
  return (
    <section class="q q--packpick">
      <div class="q__meta">
        <span class="q__pack">{ui.packPickLabel}</span>
      </div>
      <h1 class="q__prompt">{lead}</h1>
      <ul class="options options--choice">
        {options.map((o) => (
          <li key={o.id}>
            <button type="button" class="opt" disabled={!canChoose} onClick={() => onChoose(o.id)}>
              <span class="opt__text">{o.title}</span>
            </button>
          </li>
        ))}
      </ul>
      {hint && <p class="field__hint">{hint}</p>}
    </section>
  );
}

export function socialText(line: SocialLine, name: (player: number) => string): string {
  const who = (ps: number[]) => ui.names(ps.map(name));
  switch (line.kind) {
    case "allRight":
      return ui.social.allRight();
    case "nobodyRight":
      return ui.social.nobodyRight();
    case "onlyRight":
      return ui.social.onlyRight(who(line.players), line.players.length);
    case "lonelyWrong":
      return ui.social.lonelyWrong(name(line.player), line.option);
    case "trap":
      return ui.social.trap(who(line.players), line.option);
    case "complete":
      return ui.social.complete(who(line.players));
    case "bigBust":
      return ui.social.bigBust(name(line.player), line.lost);
    case "untouched":
      return ui.social.untouched(line.option);
    case "exact":
      return ui.social.exact(who(line.players));
    case "near":
      return ui.social.near(who(line.players));
    case "closest":
      return ui.social.closest(name(line.player));
    case "perfectOrder":
      return ui.social.perfectOrder(who(line.players));
    case "outsider":
      return ui.social.outsider(name(line.player));
    case "badFavourite":
      return ui.social.badFavourite(who(line.players), line.bets);
  }
}

export function SocialList({ lines, name }: { lines: SocialLine[]; name: (player: number) => string }) {
  if (!lines.length) return null;
  return (
    <ul class="social">
      {lines.map((l) => (
        <li class="social__line">{socialText(l, name)}</li>
      ))}
    </ul>
  );
}

export function TitleList({ titles, name }: { titles: Title[]; name: (player: number) => string }) {
  if (!titles.length) return null;
  return (
    <section class="titles" aria-label={ui.titlesHeading}>
      <h2 class="field__label">{ui.titlesHeading}</h2>
      <ul class="titles__list">
        {titles.map((t) => {
          const def = ui.titles[t.id];
          return (
            <li class="title-row">
              <span class="title-row__name">{def.name}</span>
              <span class="title-row__player">{name(t.player)}</span>
              <span class="title-row__desc">{def.desc(t.value)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
