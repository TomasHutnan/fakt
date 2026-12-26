// Map cards: distances for the score, projections for drawing. Each map is a flat
// drawing `w` × `h` units large; project/unproject turn coordinates into its units and back.

export const MAP_IDS = ["slovakia", "europe", "world"] as const;
export type MapId = (typeof MAP_IDS)[number];

export interface LatLon {
  lat: number;
  lon: number;
}

export interface MapDef {
  w: number;
  h: number;
  project: (p: LatLon) => [x: number, y: number];
  unproject: (x: number, y: number) => LatLon;
  /** Kilometres off that still count as spot on, unless the card sets its own `tolerance`. */
  tolerance: number;
}

const EARTH_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Great-circle distance in kilometres. */
export function distanceKm(a: LatLon, b: LatLon): number {
  const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function isLatLon(v: unknown): v is LatLon {
  const p = v as LatLon | null;
  return typeof p === "object" && p !== null && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
}

const W = 1000;

/** Small area: degrees of longitude shrunk by the cosine of the middle latitude. */
function flat(west: number, east: number, south: number, north: number, tolerance: number): MapDef {
  const k = Math.cos(rad((south + north) / 2));
  const u = W / ((east - west) * k);
  return {
    w: W,
    h: Math.round((north - south) * u),
    project: ({ lat, lon }) => [(lon - west) * k * u, (north - lat) * u],
    unproject: (x, y) => ({ lat: north - y / u, lon: west + x / (k * u) }),
    tolerance,
  };
}

/** Lambert azimuthal equal-area around a centre; the frame is given in kilometres from it. */
function equalArea(lat0: number, lon0: number, west: number, east: number, south: number, north: number, tolerance: number): MapDef {
  const [p0, u] = [rad(lat0), W / (east - west)];
  return {
    w: W,
    h: Math.round((north - south) * u),
    project: ({ lat, lon }) => {
      const [p, l] = [rad(lat), rad(lon - lon0)];
      const k = EARTH_KM * Math.sqrt(2 / Math.max(1e-6, 1 + Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l)));
      const x = k * Math.cos(p) * Math.sin(l);
      const y = k * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l));
      return [(x - west) * u, (north - y) * u];
    },
    unproject: (px, py) => {
      const [x, y] = [px / u + west, north - py / u];
      const r = Math.hypot(x, y);
      if (r < 1e-9) return { lat: lat0, lon: lon0 };
      const c = 2 * Math.asin(clamp(r / (2 * EARTH_KM), -1, 1));
      return {
        lat: deg(Math.asin(Math.cos(c) * Math.sin(p0) + (y * Math.sin(c) * Math.cos(p0)) / r)),
        lon: lon0 + deg(Math.atan2(x * Math.sin(c), r * Math.cos(p0) * Math.cos(c) - y * Math.sin(p0) * Math.sin(c))),
      };
    },
    tolerance,
  };
}

/** Miller cylindrical: the familiar wall map with less swollen poles than Mercator. */
function miller(south: number, north: number, tolerance: number): MapDef {
  const u = W / (2 * Math.PI);
  const m = (lat: number) => 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * rad(lat)));
  const top = m(north);
  return {
    w: W,
    h: Math.round((top - m(south)) * u),
    project: ({ lat, lon }) => [((lon + 180) / 360) * W, (top - m(clamp(lat, -89, 89))) * u],
    unproject: (x, y) => ({ lat: deg(2.5 * (Math.atan(Math.exp((top - y / u) / 1.25)) - Math.PI / 4)), lon: (x / W) * 360 - 180 }),
    tolerance,
  };
}

export const MAPS: Record<MapId, MapDef> = {
  slovakia: flat(16.6, 22.8, 47.6, 49.75, 15),
  europe: equalArea(53, 14, -2250, 2250, -2120, 2130, 120),
  world: miller(-56, 78, 400),
};

export type Line = [x1: number, y1: number, x2: number, y2: number];

/**
 * The line between two places in drawing units. On the world map the short way may cross the
 * date line: then it is two lines, each running off one edge (the drawing clips them).
 */
export function linesBetween(id: MapId, a: LatLon, b: LatLon): Line[] {
  const { w, project } = MAPS[id];
  const [[ax, ay], [bx, by]] = [project(a), project(b)];
  if (id !== "world" || Math.abs(bx - ax) <= w / 2) return [[ax, ay, bx, by]];
  const turn = bx > ax ? -w : w;
  return [[ax, ay, bx + turn, by], [ax - turn, ay, bx, by]];
}

/** The point is inside the map's drawing. */
export function onMap(id: MapId, p: LatLon): boolean {
  const [x, y] = MAPS[id].project(p);
  return x >= 0 && y >= 0 && x <= MAPS[id].w && y <= MAPS[id].h;
}
