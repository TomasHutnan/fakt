import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { CountryCard, MapCard } from "../engine/cards.ts";
import { formatNumber } from "../engine/cards.ts";
import { gapKm, GAP_KM, type CountryMapId } from "../engine/countries.ts";
import { distanceKm, linesBetween, MAPS, type LatLon, type MapId } from "../engine/geo.ts";
import { PLAYER_COLORS } from "./colors.ts";
import { lang, ui } from "./i18n.ts";
import { tie } from "./typo.ts";

// Map cards: put a pin on a blank map, or tap a whole country. While the finger is down, a
// magnifier above it shows the spot it covers; the zoom button enlarges the map around it.
// Once the answer is shown, the map can be zoomed and moved freely.

interface Shapes {
  land: string;
  borders: string;
  home: string;
}
/** Loaded on the first map card (about 40 kB for all three). */
const LOAD: Record<MapId, () => Promise<{ default: Shapes }>> = {
  slovakia: () => import("./maps/slovakia.ts"),
  europe: () => import("./maps/europe.ts"),
  world: () => import("./maps/world.ts"),
};
/** `at` lies well inside the largest part, `box` is that part's left, top, right and bottom. */
export type CountryShapes = Record<string, { d: string; at: [number, number]; box: [number, number, number, number] }>;
const LOAD_COUNTRIES: Record<CountryMapId, () => Promise<{ default: CountryShapes }>> = {
  europe: () => import("./maps/europe-countries.ts"),
  world: () => import("./maps/world-countries.ts"),
};
const loaded = new Map<string, unknown>();

/** Loads a drawing once; offline without a cached copy it tries again every few seconds. */
function useLoaded<T>(key: string, load: () => Promise<{ default: T }>): T | null {
  const [, done] = useState(0);
  useEffect(() => {
    if (loaded.has(key)) return;
    let live = true;
    let timer = 0;
    const get = () =>
      void load().then((m) => {
        loaded.set(key, m.default);
        if (live) done((n) => n + 1);
      }, () => live && (timer = window.setTimeout(get, 4000)));
    get();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key]);
  return (loaded.get(key) as T | undefined) ?? null;
}

export interface MapPin {
  at: LatLon;
  /** Player colour index. */
  color: number;
  /** Its first letter goes on the pin: whole names cover each other when guesses are close. */
  name?: string;
}

/** The pin's colour next to a name in the results. */
export function PinDot({ color }: { color: number }) {
  return <span class="map__dot" style={{ background: PLAYER_COLORS[color % PLAYER_COLORS.length] }} aria-hidden="true" />;
}

interface Window {
  x: number;
  y: number;
  zoom: number;
}
const ALL: Window = { x: 0, y: 0, zoom: 1 };
const ZOOM = 3;
const LOUPE = 3;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `children`: highlighted countries, under the borders. */
function Drawing({ map, view, children }: { map: MapId; view: string; children?: ComponentChildren }) {
  const { w, h } = MAPS[map];
  const s = useLoaded(map, LOAD[map]);
  return (
    <svg class="map__svg" viewBox={view} preserveAspectRatio="none" aria-hidden="true">
      <rect class="map__sea" x={-w} y={-h} width={3 * w} height={3 * h} />
      {s && <path class="map__land" d={s.land} />}
      {s?.home && <path class="map__home" d={s.home} />}
      {children}
      {s && <path class="map__borders" d={s.borders} />}
    </svg>
  );
}

/** A window of the map around `centre` (drawing units), kept inside the drawing. */
function around(map: MapId, [x, y]: [number, number], zoom: number): Window {
  const { w, h } = MAPS[map];
  return { x: clamp(x - w / zoom / 2, 0, w - w / zoom), y: clamp(y - h / zoom / 2, 0, h - h / zoom), zoom };
}

/** A pin (with a colour) or the right spot with its name; `at` in drawing units, `shift` in pixels to the side. */
function Marker({ map, view, at, name, color, shift = 0, ring = true }: { map: MapId; view: Window; at: [number, number]; name?: string; color?: number; shift?: number; ring?: boolean }) {
  const { w, h } = MAPS[map];
  const [px, py] = at;
  const [x, y] = [((px - view.x) * view.zoom) / w, ((py - view.y) * view.zoom) / h];
  if (x < -0.02 || x > 1.02 || y < -0.02 || y > 1.02) return null;
  const fill = color == null ? undefined : PLAYER_COLORS[color % PLAYER_COLORS.length];
  return (
    <span
      class={`map__pin${color == null ? "" : " map__pin--guess"}${x < 0.15 ? " map__pin--left" : x > 0.85 ? " map__pin--right" : ""}${y > 0.85 ? " map__pin--up" : ""}`}
      style={{ left: shift ? `calc(${x * 100}% + ${shift}px)` : `${x * 100}%`, top: `${y * 100}%` }}
    >
      {fill ? (
        <svg viewBox="0 0 24 32" aria-hidden="true">
          <path d="M12 31C10 24 2 19 2 11.5a10 10 0 0 1 20 0C22 19 14 24 12 31z" fill={fill} stroke="#fff" stroke-width="2" />
          {name ? (
            <text x="12" y="16" text-anchor="middle">
              {[...name.trim()][0]?.toLocaleUpperCase(lang)}
            </text>
          ) : (
            <circle cx="12" cy="11.5" r="3.5" fill="#fff" />
          )}
        </svg>
      ) : (
        <>
          {ring && <span class="map__target" />}
          {name && <span class="map__name">{name}</span>}
        </>
      )}
    </span>
  );
}

const ratio = (map: MapId) => ({ aspectRatio: `${MAPS[map].w} / ${MAPS[map].h}`, "--map-ratio": MAPS[map].w / MAPS[map].h });

/** How far the answer can be enlarged; beyond this the outlines are too coarse. */
const MAX_ZOOM: Record<MapId, number> = { slovakia: 6, europe: 8, world: 12 };
const viewBox = (map: MapId, v: Window) => `${v.x} ${v.y} ${MAPS[map].w / v.zoom} ${MAPS[map].h / v.zoom}`;

/** The window at another zoom, with the spot at (fx, fy) (shares of the frame) moved to (tx, ty). */
export function zoomAt(map: MapId, v: Window, zoom: number, fx = 0.5, fy = 0.5, tx = fx, ty = fy): Window {
  const { w, h } = MAPS[map];
  const z = clamp(zoom, 1, MAX_ZOOM[map]);
  const [x, y] = [v.x + (fx * w) / v.zoom, v.y + (fy * h) / v.zoom];
  return { x: clamp(x - (tx * w) / z, 0, w - w / z), y: clamp(y - (ty * h) / z, 0, h - h / z), zoom: z };
}

/** The event started on a button (or its label, a text node on iOS). */
const onButton = (e: Event) => {
  const el = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
  return !!el?.closest("button");
};

/** A map to look at: pinch, double tap, + and − or the keyboard zoom it, a finger moves it once it was zoomed.
 *  `start` is the first window, `focus` the spot + goes for on the whole map. */
function Zoomable({ map, start = ALL, focus, children }: { map: MapId; start?: Window; focus?: [number, number]; children: (view: Window) => ComponentChildren }) {
  const { w, h } = MAPS[map];
  /** Null until the player zooms: until then a swipe over the map scrolls the page. */
  const [own, setOwn] = useState<Window | null>(null);
  const view = own ?? start;
  const moves = own != null && own.zoom > 1;
  // Fingers move faster than renders.
  const now = useRef({ view, moves });
  now.current = { view, moves };
  const frame = useRef<HTMLDivElement>(null);
  const fingers = useRef(new Map<number, [number, number]>());
  const set = (next: Window) => {
    now.current = { view: next, moves: next.zoom > 1 };
    setOwn(next);
  };

  const share = (e: MouseEvent): [number, number] => {
    const r = frame.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  // Preact cannot attach non-passive listeners; without them the browser scrolls or zooms the whole page.
  useEffect(() => {
    const el = frame.current!;
    const touch = (e: TouchEvent) => (e.touches.length > 1 || now.current.moves) && !onButton(e) && e.cancelable && e.preventDefault();
    // A pinch on a trackpad arrives as a wheel with Ctrl.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const v = now.current.view;
      set(zoomAt(map, v, v.zoom * Math.exp(-clamp(e.deltaY, -50, 50) / 100), ...share(e)));
    };
    el.addEventListener("touchmove", touch, { passive: false });
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("touchmove", touch);
      el.removeEventListener("wheel", wheel);
    };
  }, [map]);

  /** The last tap and the one under way, for the double tap (iOS sends no dblclick for touches). */
  const tap = useRef({ at: 0, x: 0, y: 0, down: 0, startX: 0, startY: 0, zoomed: 0 });
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || onButton(e) || fingers.current.size >= 2) return;
    fingers.current.set(e.pointerId, share(e));
    Object.assign(tap.current, { down: fingers.current.size === 1 ? e.timeStamp : 0, startX: e.clientX, startY: e.clientY });
    // A mouse may let go outside the frame; touches always come back to where they started.
    if (e.pointerType !== "touch") frame.current!.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const all = fingers.current;
    const from = all.get(e.pointerId);
    if (!from) return;
    if (e.pointerType === "mouse" && !e.buttons) return void all.delete(e.pointerId);
    const to = share(e);
    const v = now.current.view;
    const other = [...all].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      // In pixels: the frame is wider than it is high.
      const apart = (a: [number, number]) => Math.hypot((a[0] - other[0]) * w, (a[1] - other[1]) * h);
      const middle = (a: [number, number]) => [(a[0] + other[0]) / 2, (a[1] + other[1]) / 2] as [number, number];
      set(zoomAt(map, v, (v.zoom * apart(to)) / Math.max(1, apart(from)), ...middle(from), ...middle(to)));
    } else if (now.current.moves) set(zoomAt(map, v, v.zoom, ...from, ...to));
    all.set(e.pointerId, to);
  };
  const forget = (e: PointerEvent) => void fingers.current.delete(e.pointerId);
  const twice = (e: MouseEvent) => set(zoomAt(map, now.current.view, now.current.view.zoom * 2, ...share(e)));
  const onUp = (e: PointerEvent) => {
    if (!fingers.current.delete(e.pointerId) || e.pointerType !== "touch") return;
    const l = tap.current;
    const short = l.down > 0 && e.timeStamp - l.down < 300 && Math.hypot(e.clientX - l.startX, e.clientY - l.startY) < 12;
    if (!short) l.at = 0;
    else if (l.at && e.timeStamp - l.at < 350 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 40) {
      Object.assign(l, { at: 0, zoomed: e.timeStamp });
      twice(e);
    } else Object.assign(l, { at: e.timeStamp, x: e.clientX, y: e.clientY });
  };
  // Android sends one for touches as well: those were handled above.
  const onDouble = (e: MouseEvent) => !onButton(e) && (!tap.current.zoomed || e.timeStamp - tap.current.zoomed > 600) && twice(e);

  const bigger = () => {
    const v = now.current.view;
    set(v.zoom === 1 && focus ? around(map, focus, 2) : zoomAt(map, v, v.zoom * 2));
  };
  const smaller = () => {
    const next = zoomAt(map, now.current.view, now.current.view.zoom / 2);
    // The − button goes away: keep the keyboard focus on the map.
    if (next.zoom === 1) frame.current!.focus({ preventScroll: true });
    set(next);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const v = now.current.view;
    const d = v.zoom > 1 ? { ArrowLeft: [0.6, 0.5], ArrowRight: [0.4, 0.5], ArrowUp: [0.5, 0.6], ArrowDown: [0.5, 0.4] }[e.key] : undefined;
    if (d) set(zoomAt(map, v, v.zoom, 0.5, 0.5, d[0], d[1]));
    else if (e.key === "+" || e.key === "=") bigger();
    else if (e.key === "-") smaller();
    else return;
    e.preventDefault();
  };
  return (
    <div
      class={`map__frame map__frame--answer map__frame--${map}${moves ? " map__frame--moves" : ""}`}
      style={ratio(map)}
      ref={frame}
      tabIndex={0}
      role="group"
      aria-label={ui.mapAnswerLabel}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={(e) => {
        forget(e);
        tap.current.at = 0;
      }}
      onLostPointerCapture={forget}
      onDblClick={onDouble}
      onKeyDown={onKey}
    >
      {children(view)}
      <span class="map__buttons">
        {view.zoom > 1 && (
          <button type="button" class="map__zoom" aria-label={ui.mapZoomOut} onClick={smaller}>
            −
          </button>
        )}
        <button type="button" class="map__zoom" aria-label={ui.mapZoomIn} aria-disabled={view.zoom >= MAX_ZOOM[map]} onClick={bigger}>
          +
        </button>
      </span>
    </div>
  );
}

/** The blank map, for the question on the big screen. */
export function MapView({ map }: { map: MapId }) {
  return (
    <div class="map__frame" style={ratio(map)}>
      <div class="map__window">
        <Drawing map={map} view={viewBox(map, ALL)} />
      </div>
    </div>
  );
}

/** The map one plays on: finger, magnifier, zoom and arrow keys. The point is in drawing units. */
function Surface(props: {
  map: MapId;
  hint: string;
  label: string;
  point: [number, number] | null;
  /** `reach`: drawing units a fingertip covers. */
  onPoint: (p: [number, number], reach: number, how: "touch" | "keys") => void;
  /** Highlights inside the drawing, also in the magnifier. */
  layer?: ComponentChildren;
  marker?: (view: Window) => ComponentChildren;
  children: ComponentChildren;
}) {
  const { map, point } = props;
  const { w, h } = MAPS[map];
  const [view, setView] = useState<Window>(ALL);
  const [down, setDown] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  // Without this the browser takes a quick flick for a scroll and swallows the next tap (on Confirm).
  // Preact cannot attach non-passive listeners; pointer events still arrive.
  useEffect(() => {
    const el = frame.current!;
    const own = (e: TouchEvent) => !(e.target as Element).closest("button") && e.preventDefault();
    el.addEventListener("touchstart", own, { passive: false });
    return () => el.removeEventListener("touchstart", own);
  }, []);

  const put = (x: number, y: number, how: "touch" | "keys") => {
    const next: [number, number] = [clamp(x, 0, w), clamp(y, 0, h)];
    props.onPoint(next, (12 * w) / view.zoom / Math.max(1, frame.current!.getBoundingClientRect().width), how);
    return next;
  };
  const follow = (e: PointerEvent) => {
    const r = frame.current!.getBoundingClientRect();
    // The finger may leave the frame while dragging; the pin stops at the edge of the window.
    const [fx, fy] = [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
    put(view.x + (fx * w) / view.zoom, view.y + (fy * h) / view.zoom, "touch");
  };
  const onDown = (e: PointerEvent) => {
    if (!e.isPrimary || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    frame.current!.setPointerCapture(e.pointerId);
    setDown(true);
    follow(e);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = (e.shiftKey ? 40 : 8) / view.zoom;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    const [x, y] = point ?? [w / 2, h / 2];
    const next = put(x + d[0]!, y + d[1]!, "keys");
    if (view.zoom > 1) setView(around(map, next, view.zoom));
  };

  // Magnifier: above the finger, or below it when that would leave the screen.
  const loupe = (() => {
    if (!down || !point || !frame.current) return null;
    const { width, height, top } = frame.current.getBoundingClientRect();
    const [x, y] = [((point[0] - view.x) * view.zoom * width) / w, ((point[1] - view.y) * view.zoom * height) / h];
    const size = (128 / LOUPE / width) * (w / view.zoom);
    return { left: `${clamp(x, 50, width - 50)}px`, top: `${top + y < 172 ? y + 104 : y - 104}px`, view: `${point[0] - size / 2} ${point[1] - size / 2} ${size} ${size}` };
  })();
  return (
    <div class="map">
      <p class="q__hint" id="map-hint">{props.hint}</p>
      <div
        class={`map__frame map__frame--input map__frame--${props.map}`}
        style={ratio(map)}
        ref={frame}
        tabIndex={0}
        role="application"
        aria-label={props.label}
        aria-describedby="map-hint"
        onPointerDown={onDown}
        onPointerMove={(e) => down && e.isPrimary && follow(e)}
        onPointerUp={(e) => e.isPrimary && setDown(false)}
        onPointerCancel={(e) => e.isPrimary && setDown(false)}
        onLostPointerCapture={(e) => e.isPrimary && setDown(false)}
        onKeyDown={onKey}
      >
        <div class="map__window">
          <Drawing map={map} view={`${view.x} ${view.y} ${w / view.zoom} ${h / view.zoom}`}>{props.layer}</Drawing>
        </div>
        {props.marker?.(view)}
        {!down && (
          <button
            type="button"
            class="map__zoom"
            aria-label={view.zoom > 1 ? ui.mapZoomOut : ui.mapZoomIn}
            onClick={() => setView(view.zoom > 1 ? ALL : around(map, point ?? [w / 2, h / 2], ZOOM))}
          >
            {view.zoom > 1 ? "−" : "+"}
          </button>
        )}
        {loupe && (
          <div class="map__loupe" style={{ left: loupe.left, top: loupe.top }}>
            <Drawing map={map} view={loupe.view}>{props.layer}</Drawing>
          </div>
        )}
      </div>
      <div class="actions">{props.children}</div>
    </div>
  );
}

export function MapInput({ map, color, onSubmit, onDraft }: { map: MapId; color: number; onSubmit: (at: LatLon) => void; onDraft?: (at: LatLon) => void }) {
  const { unproject } = MAPS[map];
  /** The pin in drawing units. */
  const [pin, setPin] = useState<[number, number] | null>(null);
  return (
    <Surface
      map={map}
      hint={ui.mapHint}
      label={ui.mapLabel}
      point={pin}
      onPoint={(p) => {
        setPin(p);
        onDraft?.(unproject(...p));
      }}
      marker={(view) => pin && <Marker map={map} view={view} at={pin} color={color} />}
    >
      <button type="button" class="btn btn--primary btn--block" disabled={!pin} onClick={() => pin && onSubmit(unproject(...pin))}>
        {ui.submit}
      </button>
    </Surface>
  );
}

const areas = new Map<string, Path2D>();
let pen: CanvasRenderingContext2D | null = null;

/** The country under a point, or the nearest one a fingertip touches (small islands, coasts). */
function countryAt(shapes: CountryShapes, [x, y]: [number, number], reach: number): string | null {
  pen ??= document.createElement("canvas").getContext("2d");
  if (!pen) return null;
  const hit = (px: number, py: number) => {
    for (const code in shapes) {
      const { d } = shapes[code]!;
      if (!areas.has(d)) areas.set(d, new Path2D(d));
      if (pen!.isPointInPath(areas.get(d)!, px, py)) return code;
    }
    return null;
  };
  const here = hit(x, y);
  if (here) return here;
  for (const r of [reach / 3, (reach * 2) / 3, reach])
    for (let i = 0; i < 12; i++) {
      const near = hit(x + r * Math.cos((i * Math.PI) / 6), y + r * Math.sin((i * Math.PI) / 6));
      if (near) return near;
    }
  return null;
}

const colorOf = (i: number) => PLAYER_COLORS[i % PLAYER_COLORS.length]!;

export function CountryInput({ map, color, onSubmit, onDraft }: { map: CountryMapId; color: number; onSubmit: (country: string) => void; onDraft?: (country: string) => void }) {
  const shapes = useLoaded(`${map}-countries`, LOAD_COUNTRIES[map]);
  const [point, setPoint] = useState<[number, number] | null>(null);
  const [keys, setKeys] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  // Fingers move faster than renders: compare with the latest choice, not the drawn one.
  const latest = useRef<string | null>(null);
  return (
    <Surface
      map={map}
      hint={ui.countryHint}
      label={ui.countryLabel}
      point={point}
      onPoint={(p, reach, how) => {
        setPoint(p);
        setKeys(how === "keys");
        // On open sea the last choice stays.
        const code = shapes && countryAt(shapes, p, reach);
        if (!code || code === latest.current) return;
        latest.current = code;
        setPick(code);
        onDraft?.(code);
      }}
      layer={shapes && pick && <path class="map__pick" d={shapes[pick]!.d} fill={colorOf(color)} />}
      marker={(view) => keys && point && <Marker map={map} view={view} at={point} />}
    >
      <button type="button" class="btn btn--primary btn--block" disabled={!pick} onClick={() => pick && onSubmit(pick)}>
        {ui.submit}
      </button>
    </Surface>
  );
}

/** The right spot, joined to each pin by a line, and the reason. */
export function MapAnswer({ card, pins }: { card: MapCard; pins: MapPin[] }) {
  const { project } = MAPS[card.map];
  const target = project(card);
  return (
    <div class="map">
      <Zoomable key={card.key} map={card.map} focus={target}>
        {(view) => (
          <>
            <div class="map__window">
              <Drawing map={card.map} view={viewBox(card.map, view)} />
              <svg class="map__svg map__lines" viewBox={viewBox(card.map, view)} preserveAspectRatio="none" aria-hidden="true">
                {pins.flatMap((p) =>
                  linesBetween(card.map, p.at, card).map((line) => (
                    <polyline class="map__line" points={line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} stroke={colorOf(p.color)} />
                  )),
                )}
              </svg>
            </div>
            {pins.map((p) => (
              <Marker map={card.map} view={view} at={project(p.at)} color={p.color} name={p.name} />
            ))}
            <Marker map={card.map} view={view} at={target} name={card.place} />
          </>
        )}
      </Zoomable>
      <div class="number-reveal">
        <span class="number-reveal__why">{tie(card.why)}</span>
      </div>
    </div>
  );
}

export function distanceText(card: MapCard, at: LatLon): string {
  const km = distanceKm(card, at);
  const text = formatNumber(km < 10 ? Math.round(km * 10) / 10 : Math.round(km), lang);
  return km <= card.tolerance ? ui.mapHit(text) : ui.mapOff(text);
}

export interface CountryPick {
  country: string;
  color: number;
  name?: string;
}

/** A wrong choice: striped, as one of the player colours is as green as the right answer. */
function Striped({ d, color, step }: { d?: string; color: string; step: number }) {
  const id = useId();
  return (
    <>
      <pattern id={id} width={step} height={step} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width={step} height={step} fill={color} fill-opacity="0.35" />
        <rect width={step / 2} height={step} fill={color} />
      </pattern>
      <path class="map__pick" d={d} fill={`url(#${id})`} />
    </>
  );
}

/** A window with some room around the given boxes, so that small countries can be seen. */
function closeUp(map: MapId, boxes: [number, number, number, number][]): Window {
  const { w, h } = MAPS[map];
  if (!boxes.length) return ALL;
  const [x0, y0, x1, y1] = [0, 1, 2, 3].map((k) => clamp(Math[k < 2 ? "min" : "max"](...boxes.map((b) => b[k]!)), 0, k % 2 ? h : w)) as [number, number, number, number];
  const zoom = clamp(0.4 * Math.min(w / (x1 - x0), h / (y1 - y0)), 1, map === "world" ? 5 : 3);
  return around(map, [(x0 + x1) / 2, (y0 + y1) / 2], zoom);
}

/** The right country, everyone's choices and the reason. */
export function CountryAnswer({ card, picks }: { card: CountryCard; picks: CountryPick[] }) {
  const { h } = MAPS[card.map];
  const shapes = useLoaded(`${card.map}-countries`, LOAD_COUNTRIES[card.map]);
  const right = shapes?.[card.country];
  const chosen = [...new Set(picks.map((p) => p.country))];
  const start = closeUp(card.map, shapes ? [card.country, ...chosen].flatMap((c) => (shapes[c] ? [shapes[c].box] : [])) : []);
  return (
    <div class="map">
      <Zoomable key={card.key} map={card.map} start={start} focus={right?.at}>
        {(view) => (
          <>
            <div class="map__window">
              <Drawing map={card.map} view={viewBox(card.map, view)}>
                {shapes && chosen.filter((c) => c !== card.country).map((c) => <Striped key={c} d={shapes[c]?.d} color={colorOf(picks.find((p) => p.country === c)!.color)} step={16 / view.zoom} />)}
                {right && <path class="map__right" d={right.d} />}
              </Drawing>
            </div>
            {/* Several players on one country stand side by side. */}
            {picks.map((p, i) => {
              const same = (list: CountryPick[]) => list.filter((q) => q.country === p.country).length;
              const at = shapes?.[p.country]?.at;
              return at && <Marker map={card.map} view={view} at={at} color={p.color} name={p.name} shift={(same(picks.slice(0, i)) - (same(picks) - 1) / 2) * 20} />;
            })}
            {right && <Marker map={card.map} view={view} at={[right.at[0], Math.min(right.box[3], h)]} name={countryName(card.country)} ring={false} />}
          </>
        )}
      </Zoomable>
      <div class="number-reveal">
        <span class="number-reveal__why">{tie(card.why)}</span>
      </div>
    </div>
  );
}

const names = new Intl.DisplayNames([lang, "en"], { type: "region" });
const countryName = (code: string) => names.of(code) ?? code;

export function countryText(card: CountryCard, pick: string): string {
  const name = countryName(pick);
  if (pick === card.country) return `${name} ✓`;
  const km = gapKm(pick, card.country);
  if (km === 0) return ui.countryNext(name);
  const text = formatNumber(km, lang);
  return km >= GAP_KM[GAP_KM.length - 1]! ? ui.countryFar(name, text) : ui.countryOff(name, text);
}
