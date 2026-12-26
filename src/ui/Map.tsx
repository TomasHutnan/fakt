import { useEffect, useRef, useState } from "preact/hooks";
import type { MapCard } from "../engine/cards.ts";
import { formatNumber } from "../engine/cards.ts";
import { distanceKm, linesBetween, MAPS, type LatLon, type MapId } from "../engine/geo.ts";
import { PLAYER_COLORS } from "./colors.ts";
import { lang, ui } from "./i18n.ts";
import { tie } from "./typo.ts";

// Map cards: put a pin on a blank map. While the finger is down, a magnifier above it
// shows the spot it covers; the zoom button enlarges the map around the pin.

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
const loaded: Partial<Record<MapId, Shapes>> = {};

function useShapes(map: MapId): Shapes | null {
  const [, done] = useState(0);
  useEffect(() => {
    if (loaded[map]) return;
    let live = true;
    void LOAD[map]().then((m) => {
      loaded[map] = m.default;
      if (live) done((n) => n + 1);
    }, () => {}); // offline without a cached map: pins still work, the next card tries again
    return () => void (live = false);
  }, [map]);
  return loaded[map] ?? null;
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

function Drawing({ map, view }: { map: MapId; view: string }) {
  const { w, h } = MAPS[map];
  const s = useShapes(map);
  return (
    <svg class="map__svg" viewBox={view} preserveAspectRatio="none" aria-hidden="true">
      <rect class="map__sea" x={-w} y={-h} width={3 * w} height={3 * h} />
      {s && <path class="map__land" d={s.land} />}
      {s?.home && <path class="map__home" d={s.home} />}
      {s && <path class="map__borders" d={s.borders} />}
    </svg>
  );
}

/** A window of the map around `centre` (drawing units), kept inside the drawing. */
function around(map: MapId, [x, y]: [number, number], zoom: number): Window {
  const { w, h } = MAPS[map];
  return { x: clamp(x - w / zoom / 2, 0, w - w / zoom), y: clamp(y - h / zoom / 2, 0, h - h / zoom), zoom };
}

function Marker({ map, view, at, name, color }: { map: MapId; view: Window; at: LatLon; name?: string; color?: number }) {
  const { w, h, project } = MAPS[map];
  const [px, py] = project(at);
  const [x, y] = [((px - view.x) * view.zoom) / w, ((py - view.y) * view.zoom) / h];
  if (x < -0.02 || x > 1.02 || y < -0.02 || y > 1.02) return null;
  const fill = color == null ? undefined : PLAYER_COLORS[color % PLAYER_COLORS.length];
  return (
    <span
      class={`map__pin${color == null ? "" : " map__pin--guess"}${x < 0.15 ? " map__pin--left" : x > 0.85 ? " map__pin--right" : ""}${y > 0.85 ? " map__pin--up" : ""}`}
      style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
    >
      {fill ? (
        <svg viewBox="0 0 24 32" aria-hidden="true">
          <path d="M12 31C10 24 2 19 2 11.5a10 10 0 0 1 20 0C22 19 14 24 12 31z" fill={fill} stroke="#fff" stroke-width="2" />
          {name ? (
            <text x="12" y="16" text-anchor="middle">
              {[...name.trim()][0]?.toLocaleUpperCase("sk")}
            </text>
          ) : (
            <circle cx="12" cy="11.5" r="3.5" fill="#fff" />
          )}
        </svg>
      ) : (
        <>
          <span class="map__target" />
          <span class="map__name">{name}</span>
        </>
      )}
    </span>
  );
}

const ratio = (map: MapId) => ({ aspectRatio: `${MAPS[map].w} / ${MAPS[map].h}`, "--map-ratio": MAPS[map].w / MAPS[map].h });

/** The map alone or with pins; `target` is the right spot, joined to each pin by a line. */
export function MapView({ map, pins = [], target }: { map: MapId; pins?: MapPin[]; target?: LatLon & { name: string } }) {
  const { w, h } = MAPS[map];
  return (
    <div class="map__frame" style={ratio(map)}>
      <div class="map__window">
        <Drawing map={map} view={`0 0 ${w} ${h}`} />
      </div>
      {target && (
        <svg class="map__svg" style={{ position: "absolute", inset: 0 }} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
          {pins.flatMap((p) =>
            linesBetween(map, p.at, target).map((line) => (
              <polyline class="map__line" points={line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} stroke={PLAYER_COLORS[p.color % PLAYER_COLORS.length]} />
            )),
          )}
        </svg>
      )}
      {pins.map((p) => (
        <Marker map={map} view={ALL} at={p.at} color={p.color} name={p.name} />
      ))}
      {target && <Marker map={map} view={ALL} at={target} name={target.name} />}
    </div>
  );
}

export function MapInput({ map, color, onSubmit, onDraft }: { map: MapId; color: number; onSubmit: (at: LatLon) => void; onDraft?: (at: LatLon) => void }) {
  const { w, h, project, unproject } = MAPS[map];
  /** The pin in drawing units. */
  const [pin, setPin] = useState<[number, number] | null>(null);
  const [view, setView] = useState<Window>(ALL);
  const [down, setDown] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const at = pin && unproject(...pin);
  // Without this the browser takes a quick flick for a scroll and swallows the next tap (on Confirm).
  // Preact cannot attach non-passive listeners; pointer events still arrive.
  useEffect(() => {
    const el = frame.current!;
    const own = (e: TouchEvent) => !(e.target as Element).closest("button") && e.preventDefault();
    el.addEventListener("touchstart", own, { passive: false });
    return () => el.removeEventListener("touchstart", own);
  }, []);

  const put = (x: number, y: number) => {
    const next: [number, number] = [clamp(x, 0, w), clamp(y, 0, h)];
    setPin(next);
    onDraft?.(unproject(...next));
    return next;
  };
  const follow = (e: PointerEvent) => {
    const r = frame.current!.getBoundingClientRect();
    // The finger may leave the frame while dragging; the pin stops at the edge of the window.
    const [fx, fy] = [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
    put(view.x + (fx * w) / view.zoom, view.y + (fy * h) / view.zoom);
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
    const [x, y] = pin ?? [w / 2, h / 2];
    const next = put(x + d[0]!, y + d[1]!);
    if (view.zoom > 1) setView(around(map, next, view.zoom));
  };

  // Magnifier: above the finger, or below it when that would leave the screen.
  const loupe = (() => {
    if (!down || !pin || !frame.current) return null;
    const { width, height, top } = frame.current.getBoundingClientRect();
    const [x, y] = [((pin[0] - view.x) * view.zoom * width) / w, ((pin[1] - view.y) * view.zoom * height) / h];
    const size = (128 / LOUPE / width) * (w / view.zoom);
    return { left: `${clamp(x, 50, width - 50)}px`, top: `${top + y < 172 ? y + 104 : y - 104}px`, view: `${pin[0] - size / 2} ${pin[1] - size / 2} ${size} ${size}` };
  })();
  return (
    <div class="map">
      <p class="q__hint" id="map-hint">{ui.mapHint}</p>
      <div
        class="map__frame map__frame--input"
        style={ratio(map)}
        ref={frame}
        tabIndex={0}
        role="application"
        aria-label={ui.mapLabel}
        aria-describedby="map-hint"
        onPointerDown={onDown}
        onPointerMove={(e) => down && e.isPrimary && follow(e)}
        onPointerUp={(e) => e.isPrimary && setDown(false)}
        onPointerCancel={(e) => e.isPrimary && setDown(false)}
        onLostPointerCapture={(e) => e.isPrimary && setDown(false)}
        onKeyDown={onKey}
      >
        <div class="map__window">
          <Drawing map={map} view={`${view.x} ${view.y} ${w / view.zoom} ${h / view.zoom}`} />
        </div>
        {at && <Marker map={map} view={view} at={at} color={color} />}
        {!down && (
          <button
            type="button"
            class="map__zoom"
            aria-label={view.zoom > 1 ? ui.mapZoomOut : ui.mapZoomIn}
            onClick={() => setView(view.zoom > 1 ? ALL : around(map, pin ?? [w / 2, h / 2], ZOOM))}
          >
            {view.zoom > 1 ? "−" : "+"}
          </button>
        )}
        {loupe && (
          <div class="map__loupe" style={{ left: loupe.left, top: loupe.top }}>
            <Drawing map={map} view={loupe.view} />
          </div>
        )}
      </div>
      <div class="actions">
        <button type="button" class="btn btn--primary btn--block" disabled={!at} onClick={() => at && onSubmit(at)}>
          {ui.submit}
        </button>
      </div>
    </div>
  );
}

/** The right spot, the pins and the reason. */
export function MapAnswer({ card, pins }: { card: MapCard; pins: MapPin[] }) {
  return (
    <div class="map">
      <MapView map={card.map} pins={pins} target={{ lat: card.lat, lon: card.lon, name: card.place }} />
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
