import { useEffect, useState } from "preact/hooks";
import type { Pack } from "../content/types.ts";
import { DEFAULT_SETTINGS, FORMATS, type Format, type Settings } from "../engine/game.ts";
import type { WipeRule } from "../engine/scoring.ts";
import { DESIGNS } from "../designs/index.ts";
import { parsePackFile } from "./packs.ts";
import { REPO_URL, REPORT_FORM_URL } from "./links.ts";
import { APP_VERSION } from "./version.ts";
import { designText, LANGS, lang, switchLang, ui, type Lang } from "./i18n.ts";
import { groupPacks, searchPacks } from "./packGroups.ts";
import { KEYS, load, save } from "./storage.ts";

const QUICK = [
  { rounds: 5, label: ui.quickGame },
  { rounds: 20, label: ui.longGame },
];

export function TopBar({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <header class="topbar topbar--sticky">
      <button type="button" class="btn btn--ghost btn--small topbar__back" onClick={onBack}>
        ← {ui.back}
      </button>
      <h1 class="topbar__title">{title}</h1>
    </header>
  );
}

export function Home(props: {
  canResume: boolean;
  questionCount: number;
  packCount: number;
  /** Questions added since the pack list was last opened. */
  freshCount: number;
  /** Players of the last game; quick starts are offered when there are some. */
  lastPlayers: string[];
  /** Code of a room this device is still seated in. */
  roomCode: string | null;
  onRoom: () => void;
  onJoin: () => void;
  onQuick: (rounds: number) => void;
  onNew: () => void;
  onResume: () => void;
  onPacks: () => void;
  onSettings: () => void;
  onRules: () => void;
}) {
  return (
    <div class="screen screen--home">
      <div class="brand">
        <span class="brand__mark" aria-hidden="true">
          ?
        </span>
        <h1 class="brand__name">{ui.appName}</h1>
        <p class="brand__tagline">{ui.tagline}</p>
      </div>
      <div class="lang-switch" role="group" aria-label="Jazyk / Language">
        {LANGS.map((l) => (
          <button type="button" class="link lang-switch__opt" lang={l.id} aria-pressed={l.id === lang} onClick={() => switchLang(l.id)}>
            {l.label}
          </button>
        ))}
      </div>
      <nav class="menu">
        {props.roomCode && (
          <button type="button" class="btn btn--primary btn--block" onClick={props.onRoom}>
            {ui.backToRoom(props.roomCode)}
          </button>
        )}
        {props.canResume && (
          <button type="button" class="btn btn--primary btn--block" onClick={props.onResume}>
            {ui.resume}
          </button>
        )}
        {props.lastPlayers.length > 0 && (
          <div class="quick">
            {QUICK.map((q, i) => (
              <button
                type="button"
                class={`btn quick__btn${!props.canResume && !props.roomCode && i === 0 ? " btn--primary" : ""}`}
                onClick={() => props.onQuick(q.rounds)}>
                <span class="quick__label">{q.label}</span>
                <span class="quick__meta">{ui.quickWith(props.lastPlayers, q.rounds)}</span>
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          class={`btn btn--block${props.canResume || props.roomCode || props.lastPlayers.length > 0 ? "" : " btn--primary"}`}
          onClick={props.onNew}
        >
          {ui.newGame}
        </button>
        <button type="button" class="btn btn--block quick__btn" onClick={props.onJoin}>
          <span class="quick__label">{ui.joinGame}</span>
          <span class="quick__meta">{ui.joinGameHint}</span>
        </button>
        <button type="button" class="btn btn--block" onClick={props.onPacks}>
          {ui.packs}
        </button>
        <button type="button" class="btn btn--block" onClick={props.onRules}>
          {ui.rules}
        </button>
        <button type="button" class="btn btn--block" onClick={props.onSettings}>
          {ui.settings}
        </button>
      </nav>
      <p class="home__stats">
        {ui.questionsInPacks(props.questionCount, props.packCount)}
        {props.freshCount > 0 && (
          <>
            {" · "}
            <button type="button" class="link home__fresh" onClick={props.onPacks}>
              {ui.newQuestions(props.freshCount)}
            </button>
          </>
        )}
      </p>
    </div>
  );
}

export function Segmented<T extends string | number>(props: {
  id: string;
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset class="field">
      <legend class="field__label">{props.label}</legend>
      <div class="segmented" role="group" id={props.id}>
        {props.options.map((o) => (
          <button
            type="button"
            class="segmented__opt"
            aria-pressed={o.value === props.value}
            disabled={o.disabled}
            onClick={() => props.onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** Which kinds of cards the game deals. At least one stays on; `usable` can rule out more (no questions left). */
export function Formats({ id, off, usable, onChange }: { id: string; off: Format[]; usable?: (off: Format[]) => boolean; onChange: (off: Format[]) => void }) {
  const on = FORMATS.length - off.length;
  return (
    <fieldset class="field" id={id}>
      <legend class="field__label">{ui.formats}</legend>
      <div class="segmented" role="group" aria-describedby={off.length ? `${id}-count` : undefined}>
        {FORMATS.map((f) => {
          const next = off.includes(f) ? off.filter((x) => x !== f) : [...off, f];
          return (
            <button
              type="button"
              class="segmented__opt"
              aria-pressed={!off.includes(f)}
              disabled={next.length === FORMATS.length || usable?.(next) === false}
              onClick={() => onChange(next)}
            >
              {ui.formatNames[f]}
            </button>
          );
        })}
      </div>
      {off.length > 0 && (
        <div class="row row--between">
          <span class="field__hint" id={`${id}-count`}>{on === 1 ? ui.formatsLast : ui.formatsOn(on, FORMATS.length)}</span>
          <button
            type="button"
            class="btn btn--ghost btn--small"
            onClick={(e) => {
              // This button goes away: keep the keyboard focus in the group.
              e.currentTarget.closest("fieldset")?.querySelector<HTMLElement>(".segmented__opt:not(:disabled)")?.focus();
              onChange([]);
            }}
          >
            {ui.formatsAll}
          </button>
        </div>
      )}
    </fieldset>
  );
}

export function Setup(props: {
  packs: Pack[];
  enabled: string[];
  initialPlayers: string[];
  /** Name used last time in a room. */
  initialName: string;
  initialSettings: Settings;
  error: string | null;
  onBack: () => void;
  onPacks: () => void;
  onDraft: (players: string[], settings: Settings) => void;
  onStart: (players: string[], settings: Settings) => void;
}) {
  const [players, setPlayers] = useState<string[]>(props.initialPlayers.length ? props.initialPlayers : ["", ""]);
  const [settings, setSettings] = useState<Settings>(props.initialSettings);
  const [name, setName] = useState(props.initialName || props.initialPlayers[0] || "");
  const set = (patch: Partial<Settings>) => setSettings({ ...settings, ...patch });
  const online = settings.online;
  // Keep unsaved edits in App, so visiting the pack list does not lose them.
  useEffect(() => props.onDraft(players, settings), [players, settings]);
  const names = players.map((p, i) => p.trim() || ui.playerPlaceholder(i + 1));
  const lengthValue = settings.target != null ? `t${settings.target}` : `r${settings.rounds}`;

  return (
    <div class="screen screen--setup">
      <TopBar title={ui.newGame} onBack={props.onBack} />
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          props.onStart(online ? [name.trim()] : names, settings);
        }}
      >
        <Segmented<string>
          id="where"
          label={ui.where}
          value={online ? "own" : "one"}
          options={[
            { value: "one", label: ui.whereOne },
            { value: "own", label: ui.whereOwn },
          ]}
          onChange={(v) => set({ online: v === "own" })}
        />
        {online && <p class="field__hint">{ui.whereOwnHint}</p>}

        {online ? (
          <label class="field">
            <span class="field__label">{ui.yourName}</span>
            <input
              id="room-name"
              class="input"
              value={name}
              maxLength={24}
              required
              autoComplete="nickname"
              placeholder={ui.yourNamePlaceholder}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
            />
          </label>
        ) : (
        <fieldset class="field">
          <legend class="field__label">{ui.players}</legend>
          <ul class="player-list">
            {players.map((p, i) => (
              <li class="player-row" key={i}>
                <input
                  id={`player-${i}`}
                  class="input"
                  aria-label={ui.playerPlaceholder(i + 1)}
                  value={p}
                  maxLength={24}
                  placeholder={ui.playerPlaceholder(i + 1)}
                  onInput={(e) => setPlayers(players.map((x, j) => (j === i ? (e.target as HTMLInputElement).value : x)))}
                />
                {players.length > 1 && (
                  <button
                    type="button"
                    class="btn btn--icon"
                    aria-label={ui.removePlayer(names[i])}
                    onClick={() => setPlayers(players.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
          {players.length < 10 && (
            <button type="button" class="btn btn--ghost btn--small" onClick={() => setPlayers([...players, ""])}>
              + {ui.addPlayer}
            </button>
          )}
          {players.length === 1 && <p class="field__hint">{ui.soloHint}</p>}
        </fieldset>
        )}

        <Formats id="formats" off={settings.offFormats ?? []} onChange={(offFormats) => set({ offFormats })} />

        <Segmented<string>
          id="length"
          label={ui.length}
          value={lengthValue}
          options={[
            { value: "r5", label: ui.rounds(5) },
            { value: "r10", label: ui.rounds(10) },
            { value: "r20", label: ui.rounds(20) },
            { value: "t50", label: ui.target(50) },
          ]}
          onChange={(v) =>
            v.startsWith("t") ? set({ target: Number(v.slice(1)) }) : set({ target: null, rounds: Number(v.slice(1)) })
          }
        />

        {online && (
          <>
            <Segmented<Settings["pace"]>
              id="pace"
              label={ui.pace}
              value={settings.pace}
              options={[
                { value: "none", label: ui.paceNone },
                { value: "calm", label: ui.paceCalm },
                { value: "fast", label: ui.paceFast },
              ]}
              onChange={(pace) => set({ pace })}
            />
            <p class="field__hint">{ui.paceHint}</p>
          </>
        )}

        <fieldset class="field">
          <legend class="field__label">{ui.difficulty}</legend>
          <div class="segmented" role="group">
            {[1, 2, 3].map((d) => {
              const on = settings.difficulties.includes(d);
              return (
                <button
                  type="button"
                  class="segmented__opt"
                  aria-pressed={on}
                  onClick={() =>
                    set({
                      difficulties: on
                        ? settings.difficulties.filter((x) => x !== d)
                        : [...settings.difficulties, d].sort(),
                    })
                  }
                >
                  {ui.difficultyNames[d]}
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset class="field">
          <legend class="field__label">{ui.packs}</legend>
          <div class="row row--between">
            <span>{ui.packsSelected(props.enabled.length, props.packs.length)}</span>
            <button type="button" class="btn btn--ghost btn--small" onClick={props.onPacks}>
              {ui.choosePacks}
            </button>
          </div>
        </fieldset>

        {props.error && <p class="error">{props.error}</p>}
        <div class="actions">
          <button type="submit" class="btn btn--primary btn--block">
            {online ? ui.createRoom : ui.start}
          </button>
        </div>
      </form>
    </div>
  );
}

export function Packs(props: {
  packs: Pack[];
  importedIds: string[];
  enabled: string[];
  /** Questions added since the last visit of this screen, per pack id. */
  fresh: Record<string, number>;
  onToggle: (id: string, on: boolean) => void;
  onSetAll: (on: boolean) => void;
  onSetMany: (ids: string[], on: boolean) => void;
  /** Returns an error message, or null when the pack was added and saved. */
  onImport: (pack: Pack) => string | null;
  onRemoveImported: (id: string) => void;
  onBack: () => void;
}) {
  const [msg, setMsg] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const handleFile = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const res = await parsePackFile(file.name, await file.text());
    if (res.pack) {
      const err = props.onImport(res.pack);
      if (err && !err.startsWith("!")) setMsg({ ok: false, lines: [ui.importFailed, err] });
      else
        setMsg({
          ok: !err,
          lines: [ui.importOk(res.pack.title, res.pack.questions.length), ...(err ? [err.slice(1)] : []), ...res.warnings],
        });
    } else setMsg({ ok: false, lines: [ui.importFailed, ...res.errors.slice(0, 12)] });
  };

  const row = (p: Pack) => {
    const on = props.enabled.includes(p.id);
    const imported = props.importedIds.includes(p.id);
    return (
      <li class={`pack${on ? " pack--on" : ""}`} key={p.id}>
        <label class="pack__main" for={`pack-${p.id}`}>
          <span class="pack__title">
            {p.title}
            {p.adult && <span class="badge badge--adult">{ui.adult}</span>}
            {imported && <span class="badge">{ui.imported}</span>}
            {props.fresh[p.id] > 0 && <span class="badge badge--new">{ui.newBadge(props.fresh[p.id])}</span>}
          </span>
          {p.description && <span class="pack__desc">{p.description}</span>}
          {p.warnings && p.warnings.length > 0 && (
            <span class="pack__warnings">
              <span class="visually-hidden">{ui.contentWarnings}: </span>
              {p.warnings.map((w) => (
                <span class="badge badge--warning" key={w}>
                  {ui.warningNames[w]}
                </span>
              ))}
            </span>
          )}
          <span class="pack__meta">
            {ui.questionsCount(p.questions.length)} · {p.lang.toUpperCase()}
            {p.license !== "CC0-1.0" ? ` · ${p.license}` : ""}
          </span>
        </label>
        <input
          id={`pack-${p.id}`}
          type="checkbox"
          class="toggle"
          checked={on}
          onChange={(e) => props.onToggle(p.id, (e.target as HTMLInputElement).checked)}
        />
        {imported && (
          <button type="button" class="btn btn--ghost btn--small pack__remove" onClick={() => props.onRemoveImported(p.id)}>
            {ui.remove}
          </button>
        )}
      </li>
    );
  };

  const [query, setQuery] = useState("");
  const groups = groupPacks(props.packs, props.importedIds, lang);
  const found = searchPacks(groups, query);
  const [open, setOpen] = useState<string[]>(() => {
    const saved = load<unknown>(KEYS.openGroups, []);
    return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string") : [];
  });
  const toggleOpen = (id: string) =>
    setOpen((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      save(KEYS.openGroups, next);
      return next;
    });

  return (
    <div class="screen screen--packs">
      <TopBar title={ui.packs} onBack={props.onBack} />
      <div class="row">
        <button type="button" class="btn btn--small" onClick={() => props.onSetAll(true)}>
          {ui.allOn}
        </button>
        <button type="button" class="btn btn--small" onClick={() => props.onSetAll(false)}>
          {ui.allOff}
        </button>
      </div>
      <div class="field pack-search">
        <label class="visually-hidden" for="pack-search">
          {ui.searchPacks}
        </label>
        <input
          id="pack-search"
          type="search"
          class="input"
          placeholder={ui.searchPacksPlaceholder}
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        />
      </div>
      {query.trim() ? (
        found.length ? (
          <ul class="pack-list">{found.map(row)}</ul>
        ) : (
          <p class="field__hint">{ui.noPacksFound}</p>
        )
      ) : (
        <div class="pack-groups">
          {groups.map((g) => {
            const isOpen = open.includes(g.id);
            const on = g.packs.filter((p) => props.enabled.includes(p.id)).length;
            const fresh = g.packs.reduce((n, p) => n + (props.fresh[p.id] ?? 0), 0);
            const questions = g.packs.reduce((n, p) => n + p.questions.length, 0);
            const allOn = on === g.packs.length;
            return (
              <section class={`pack-group${isOpen ? " pack-group--open" : ""}`} key={g.id}>
                <div class="pack-group__bar">
                  <button
                    type="button"
                    class="pack-group__head"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? `group-${g.id}` : undefined}
                    onClick={() => toggleOpen(g.id)}
                  >
                    <span class="pack-group__chevron" aria-hidden="true">
                      {isOpen ? "▾" : "▸"}
                    </span>
                    <span class="pack-group__text">
                      <span class="field__label pack-group__title">
                        {g.label}
                        {fresh > 0 && <span class="badge badge--new">{ui.newBadge(fresh)}</span>}
                      </span>
                      <span class="pack__meta pack-group__meta">{ui.groupMeta(on, g.packs.length, questions)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    class="btn btn--ghost btn--small pack-group__toggle"
                    aria-label={allOn ? ui.groupOffLabel(g.label) : ui.groupOnLabel(g.label)}
                    onClick={() => props.onSetMany(g.packs.map((p) => p.id), !allOn)}
                  >
                    {allOn ? ui.groupOff : ui.groupOn}
                  </button>
                </div>
                {isOpen && (
                  <ul class="pack-list" id={`group-${g.id}`}>
                    {g.packs.map(row)}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
      <section class="field">
        <label class="btn btn--block file-btn" for="import-file">
          {ui.importPack}
        </label>
        <input id="import-file" type="file" accept=".yaml,.yml,.json,application/json,text/yaml" class="visually-hidden" onChange={handleFile} />
        <p class="field__hint">{ui.importHint}</p>
        {msg && (
          <div class={msg.ok ? "notice" : "error"} role="status">
            {msg.lines.map((l) => (
              <p>{l}</p>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function SettingsScreen(props: {
  design: string;
  settings: Settings;
  seenCount: number;
  onDesign: (id: string) => void;
  onSettings: (s: Settings) => void;
  onResetSeen: () => void;
  onClearAll: () => void;
  onGallery: () => void;
  onBack: () => void;
}) {
  const [done, setDone] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const s = props.settings ?? DEFAULT_SETTINGS;
  return (
    <div class="screen screen--settings">
      <TopBar title={ui.settings} onBack={props.onBack} />
      <div class="stack">
        <Segmented<Lang>
          id="lang"
          label={ui.language}
          value={lang}
          options={LANGS.map((l) => ({ value: l.id, label: l.label }))}
          onChange={switchLang}
        />

        <fieldset class="field">
          <legend class="field__label">{ui.design}</legend>
          <ul class="design-list">
            {DESIGNS.map((d) => (
              <li>
                <button
                  type="button"
                  class="design-choice"
                  aria-pressed={d.id === props.design}
                  onClick={() => props.onDesign(d.id)}
                >
                  <span class="design-choice__swatch" style={{ background: d.themeColor }} aria-hidden="true" />
                  <span class="design-choice__name">{designText(d).name}</span>
                  <span class="design-choice__desc">{designText(d).description}</span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" class="btn btn--ghost btn--small" onClick={props.onGallery}>
            {ui.designs} →
          </button>
        </fieldset>

        <Segmented<WipeRule>
          id="wipe"
          label={ui.wipeRule}
          value={s.wipe}
          options={[
            { value: "always", label: ui.wipeAlways },
            { value: "firstFree", label: ui.wipeFirstFree },
          ]}
          onChange={(wipe) => props.onSettings({ ...s, wipe })}
        />

        <Segmented<string>
          id="show-count"
          label={ui.showCorrectCount}
          value={s.showCorrectCount ? "on" : "off"}
          options={[
            { value: "off", label: ui.off },
            { value: "on", label: ui.on },
          ]}
          onChange={(v) => props.onSettings({ ...s, showCorrectCount: v === "on" })}
        />
        <p class="field__hint">{ui.showCorrectCountHint}</p>

        <Segmented<string>
          id="last-picks"
          label={ui.lastPicks}
          value={s.lastPicks ? "on" : "off"}
          options={[
            { value: "on", label: ui.on },
            { value: "off", label: ui.off },
          ]}
          onChange={(v) => props.onSettings({ ...s, lastPicks: v === "on" })}
        />
        <p class="field__hint">{ui.lastPicksHint}</p>

        <Segmented<string>
          id="reveal-each"
          label={ui.revealEach}
          value={s.revealEach ? "on" : "off"}
          options={[
            { value: "on", label: ui.revealEachOn },
            { value: "off", label: ui.revealEachOff },
          ]}
          onChange={(v) => props.onSettings({ ...s, revealEach: v === "on" })}
        />
        <p class="field__hint">{ui.revealEachHint}</p>

        <Segmented<string>
          id="haptics"
          label={ui.haptics}
          value={s.haptics ? "on" : "off"}
          options={[
            { value: "on", label: ui.on },
            { value: "off", label: ui.off },
          ]}
          onChange={(v) => props.onSettings({ ...s, haptics: v === "on" })}
        />
        <p class="field__hint">{ui.hapticsHint}</p>

        <Segmented<string>
          id="sound"
          label={ui.sound}
          value={s.sound ? "on" : "off"}
          options={[
            { value: "off", label: ui.off },
            { value: "on", label: ui.on },
          ]}
          onChange={(v) => props.onSettings({ ...s, sound: v === "on" })}
        />

        <fieldset class="field">
          <legend class="field__label">{ui.seenCount(props.seenCount)}</legend>
          <button
            type="button"
            class="btn btn--small"
            onClick={() => {
              props.onResetSeen();
              setDone(true);
            }}
          >
            {ui.resetSeen}
          </button>
          {done && <p class="notice">{ui.resetSeenDone}</p>}
        </fieldset>

        <fieldset class="field">
          <legend class="field__label">{ui.about}</legend>
          <p>{ui.aboutText}</p>
          <p>{ui.version(APP_VERSION)}</p>
          <p>
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
              {ui.sourceCode}
            </a>
            {" · "}
            <a href={REPORT_FORM_URL} target="_blank" rel="noopener noreferrer">
              {ui.reportQuestion}
            </a>
          </p>
          {confirmClear ? (
            <div class="confirm">
              <p>{ui.clearDataConfirm}</p>
              <div class="row">
                <button type="button" class="btn btn--danger btn--small" onClick={props.onClearAll}>
                  {ui.yesClear}
                </button>
                <button type="button" class="btn btn--small" onClick={() => setConfirmClear(false)}>
                  {ui.no}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" class="btn btn--ghost btn--small" onClick={() => setConfirmClear(true)}>
              {ui.clearData}
            </button>
          )}
        </fieldset>
      </div>
    </div>
  );
}

export function Rules({ onBack }: { onBack: () => void }) {
  return (
    <div class="screen screen--rules">
      <TopBar title={ui.rules} onBack={onBack} />
      <div class="stack rules">
        {ui.rulesSections.map((sec) => (
          <section class="field">
            <h2 class="field__label">{sec.title}</h2>
            {sec.body.map((t) => (
              <p>{t}</p>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
