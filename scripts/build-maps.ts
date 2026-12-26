// Draws the map outlines and the countries' shapes (src/ui/maps/*.ts) and measures how far the
// countries are from each other (src/engine/countries.data.ts), from Natural Earth data (public
// domain) as packed by the npm package world-atlas. Only needed to change a map:
//   mkdir atlas && cd atlas
//   for f in countries-50m countries-10m; do curl -sO https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/$f.json; done
//   node scripts/build-maps.ts atlas
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { distanceKm, MAPS, type MapId } from "../src/engine/geo.ts";
import { GAP_KM } from "../src/engine/countries.ts";

type Arcs = number[][][];
interface Geometry { type: string; arcs?: number[][] | Arcs; id?: string; properties?: { name: string } }
interface Topology {
  transform: { scale: [number, number]; translate: [number, number] };
  arcs: [number, number][][];
  objects: { countries: { geometries: Geometry[] }; land: { geometries: Geometry[] } };
}
type P = [number, number];

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: node scripts/build-maps.ts <folder with countries-50m.json and countries-10m.json>");
  process.exit(1);
}

function load(file: string) {
  const t = JSON.parse(readFileSync(join(dir!, file), "utf8")) as Topology;
  const { scale, translate } = t.transform;
  // Arcs are delta-encoded grid steps; each becomes a list of [lon, lat].
  const arcs = t.arcs.map((arc) => {
    let [x, y] = [0, 0];
    return arc.map(([dx, dy]): P => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]);
  });
  const ringIds = (g: Geometry): number[][] => (!g.arcs ? [] : g.type === "Polygon" ? (g.arcs as number[][]) : (g.arcs as Arcs).flat());
  const crimea = (r: P[]) => r.every(([lon, lat]) => lon > 32 && lon < 37 && lat > 44 && lat < 46.6);
  const ring = (ids: number[], points = arcs): P[] => ids.flatMap((i, n) => (i >= 0 ? points[i]! : points[~i]!.slice().reverse()).slice(n ? 1 : 0));
  /** Rings (as arc numbers) of every country we have a code for. */
  const countries = new Map<string, number[][]>();
  const owners = new Map<number, Set<string>>();
  for (const g of t.objects.countries.geometries)
    for (const ids of ringIds(g)) {
      let code = codeOf(g);
      // Natural Earth draws Crimea as Russian.
      if (code === "RU" && crimea(ring(ids))) code = "UA";
      countries.set(code, [...(countries.get(code) ?? []), ids]);
      for (const i of ids) {
        const k = i < 0 ? ~i : i;
        owners.set(k, (owners.get(k) ?? new Set()).add(code));
      }
    }
  const borders = [...owners].filter(([, who]) => who.size > 1).map(([i]) => i);
  const land = t.objects.land.geometries.flatMap(ringIds);
  return { arcs, ring, land, borders, countries, owners };
}

// Names in the data that Intl does not know, and areas drawn with the state they belong to.
const CODES: Record<string, string> = {
  "United States of America": "US", Turkey: "TR", "S. Sudan": "SS", "W. Sahara": "EH", Macedonia: "MK", Palestine: "PS", "Eq. Guinea": "GQ",
  "Dominican Rep.": "DO", "Côte d'Ivoire": "CI", "Dem. Rep. Congo": "CD", Congo: "CG", "Central African Rep.": "CF", "Cabo Verde": "CV", Myanmar: "MM",
  "Bosnia and Herz.": "BA", "Solomon Is.": "SB", eSwatini: "SZ", "Falkland Is.": "FK", "São Tomé and Principe": "ST", "Faeroe Is.": "FO", "Fr. S. Antarctic Lands": "TF",
  Somaliland: "SO", "N. Cyprus": "CY", "Hong Kong": "CN", Macao: "CN", Åland: "FI", "Siachen Glacier": "IN",
};
const BY_NAME = new Map<string, string>();
for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  const name = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(a + b);
  // Retired codes (DD, YU) stand for the same names: keep the one in use.
  if (name && Intl.getCanonicalLocales(`und-${a}${b}`)[0] === `und-${a}${b}`) BY_NAME.set(name.replace("&", "and"), a + b);
}
/** ISO 3166-1 code; small places Intl does not know under this name keep the name and cannot be tapped. */
const codeOf = (g: Geometry) => CODES[g.properties!.name] ?? BY_NAME.get(g.properties!.name) ?? g.properties!.name;

/** Longitudes that run on past ±180° instead of jumping to the other side. */
function runOn(r: P[]): P[] {
  let shift = 0;
  return r.map(([lon, lat], i): P => {
    const jump = i ? lon - r[i - 1]![0] : 0;
    if (Math.abs(jump) > 180) shift -= Math.sign(jump) * 360;
    return [lon + shift, lat];
  });
}

/** A shape crossing the date line is drawn on both edges of the map instead of across it. */
function unwrap(r: P[]): P[][] {
  const open = runOn(r);
  const lons = open.map((p) => p[0]);
  return [-360, 0, 360].filter((d) => Math.min(...lons) + d < 180 && Math.max(...lons) + d > -180).map((d) => open.map(([lon, lat]): P => [lon + d, lat]));
}

const M = 12; // drawing units kept beyond the frame

/** Sutherland–Hodgman: the part of a closed ring inside the frame. */
function clipRing(ring: P[], w: number, h: number): P[] {
  const sides: [(p: P) => boolean, (a: P, b: P) => P][] = [
    [(p) => p[0] >= -M, (a, b) => cut(a, b, 0, -M)],
    [(p) => p[0] <= w + M, (a, b) => cut(a, b, 0, w + M)],
    [(p) => p[1] >= -M, (a, b) => cut(a, b, 1, -M)],
    [(p) => p[1] <= h + M, (a, b) => cut(a, b, 1, h + M)],
  ];
  return sides.reduce<P[]>((pts, [inside, at]) => pts.flatMap((p, i) => {
    const prev = pts[(i + pts.length - 1) % pts.length]!;
    if (inside(p)) return inside(prev) ? [p] : [at(prev, p), p];
    return inside(prev) ? [at(prev, p)] : [];
  }), ring);
}
function cut(a: P, b: P, axis: 0 | 1, at: number): P {
  const t = (at - a[axis]) / (b[axis] - a[axis]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Drops points nearer than `min` to the last one kept; the ends stay. */
function thin(pts: P[], min: number): P[] {
  const out: P[] = [];
  pts.forEach((p, i) => {
    const last = out[out.length - 1];
    if (!last || i === pts.length - 1 || Math.hypot(p[0] - last[0], p[1] - last[1]) >= min) out.push(p);
  });
  return out;
}

const area = (r: P[]) => Math.abs(r.reduce((n, p, i) => n + p[0] * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * p[1], 0)) / 2;

/** SVG path with relative steps of a tenth of a unit. */
function path(lines: P[][], close: boolean): string {
  return lines
    .map((pts) => {
      const grid = pts.map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)]);
      let [px, py] = grid[0]!;
      const steps = grid.slice(1).flatMap(([x, y]) => {
        const s = x === px && y === py ? [] : [`${(x! - px!) / 10} ${(y! - py!) / 10}`];
        [px, py] = [x, y];
        return s;
      });
      // Shrunk to a dot: "l" without numbers would end the whole path.
      if (!steps.length) return "";
      return `M${grid[0]![0]! / 10} ${grid[0]![1]! / 10}l${steps.join(" ").replace(/ -/g, "-").replace(/(^|[ -])0\./g, "$1.")}${close ? "z" : ""}`;
    })
    .join("");
}

/** A point well inside a shape, for its label: the best of a grid by distance from the outline. */
function middle(r: P[]): P {
  const [xs, ys] = [r.map((p) => p[0]), r.map((p) => p[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best: [number, P] = [-1, [(x0 + x1) / 2, (y0 + y1) / 2]];
  for (let i = 1; i < 30; i++)
    for (let j = 1; j < 30; j++) {
      const [x, y] = [x0 + ((x1 - x0) * i) / 30, y0 + ((y1 - y0) * j) / 30];
      let [inside, d] = [false, Infinity];
      r.forEach(([ax, ay], n) => {
        const [bx, by] = r[(n + 1) % r.length]!;
        if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
        const len = (bx - ax) ** 2 + (by - ay) ** 2;
        const k = len ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len)) : 0;
        d = Math.min(d, Math.hypot(ax + k * (bx - ax) - x, ay + k * (by - ay) - y));
      });
      if (inside && d > best[0]) best = [d, [x, y]];
    }
  return best[1].map((v) => Math.round(v * 10) / 10) as P;
}

const MIN_TAP = 2; // square units a country needs to be tapped at all
const MIN_ASK = 40; // and to be asked about

function draw(id: MapId, src: ReturnType<typeof load>, detail: number, minArea: number, home?: string) {
  const { w, h, project } = MAPS[id];
  // Far sides of an azimuthal map would fold back into the frame.
  const near = (r: P[]) => id !== "europe" || r.some(([lon, lat]) => lat > 15 && lon > -45 && lon < 90);
  const flat = (r: P[]) => r.map(([lon, lat]) => project({ lat, lon }));
  // Thinned once per arc, so coasts, borders and countries run through the same points.
  const arcs = src.arcs.map((arc) => {
    const at = new Map(flat(arc).map((p, i) => [p, arc[i]!]));
    return thin([...at.keys()], detail).map((p) => at.get(p)!);
  });
  const outlines = (rings: number[][], open = false) =>
    rings.flatMap((ids) => unwrap(src.ring(ids, arcs))).filter(near).map((r) => (open ? flat(r) : clipRing(flat(r), w, h))).filter((r) => r.length > 2 && area(r) >= minArea);
  const inside = ([x, y]: P) => x >= -M && y >= -M && x <= w + M && y <= h + M;
  // Borders: keep the runs of points inside the frame, with one point beyond on each side.
  const lines = src.borders.map((i) => arcs[i]!).filter(near).flatMap((a) => {
    const pts = flat(a);
    const runs: P[][] = [[]];
    pts.forEach((p, i) => (inside(p) || (pts[i - 1] && inside(pts[i - 1]!)) || (pts[i + 1] && inside(pts[i + 1]!)) ? runs[runs.length - 1]!.push(p) : runs.push([])));
    return runs.filter((r) => r.length > 1);
  });
  const out = { land: path(outlines(src.land), true), borders: path(lines, false), home: home ? path(outlines(src.countries.get(home)!), true) : "" };
  const dir = join(import.meta.dirname, "..", "src", "ui", "maps");
  const note = "// Drawn by scripts/build-maps.ts from Natural Earth (public domain). Do not edit.\n";
  writeFileSync(join(dir, `${id}.ts`), `${note}export default ${JSON.stringify(out, null, 1)};\n`);
  const kB = (o: object) => Math.round(JSON.stringify(o).length / 1000);
  console.log(`${id}: ${w} × ${h}, ${kB(out)} kB`);
  if (home) return { tap: [], ask: [] };

  const sum = (rs: P[][]) => rs.reduce((n, r) => n + area(r), 0);
  const shapes: Record<string, { d: string; at: P; box: [...P, ...P] }> = {};
  const ask: string[] = [];
  for (const [code, rings] of [...src.countries].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const parts = outlines(rings);
    if (sum(parts) < MIN_TAP) continue;
    if (code.length !== 2) {
      console.log(`  left out: ${code}`); // fine for an empty island, otherwise add it to CODES
      continue;
    }
    const main = parts.reduce((a, b) => (area(b) > area(a) ? b : a));
    // The answer zooms to the box, so far-off possessions stay out of it.
    const [xs, ys] = [0, 1].map((k) => main.map((p) => Math.round(p[k]!)));
    shapes[code] = { d: path(parts, true), at: middle(main), box: [Math.min(...xs!), Math.min(...ys!), Math.max(...xs!), Math.max(...ys!)] };
    // The main part has to be on the map; Svalbard may lie outside without ruling out Norway.
    if (sum(parts) >= MIN_ASK && area(main) > 0.9 * Math.max(...outlines(rings, true).map(area))) ask.push(code);
  }
  writeFileSync(join(dir, `${id}-countries.ts`), `${note}export default ${JSON.stringify(shapes, null, 1)} as Record<string, { d: string; at: [number, number]; box: [number, number, number, number] }>;\n`);
  console.log(`  ${Object.keys(shapes).length} countries to tap, ${ask.length} to ask about, ${kB(shapes)} kB`);
  return { tap: Object.keys(shapes), ask };
}

/** Kilometres between the countries' borders as one character per pair (see GAP_KM). */
function gaps(codes: string[], src: ReturnType<typeof load>): string {
  type V = [number, number, number];
  const points = codes.map((code) => {
    const rings = src.countries.get(code)!.map((ids) => ({ ids, pts: runOn(src.ring(ids)) }));
    const size = (r: P[]) => area(r.map(([lon, lat]) => [lon * Math.cos((lat * Math.PI) / 180), lat]));
    const main = rings.reduce((a, b) => (size(b.pts) > size(a.pts) ? b : a));
    // Far-off possessions do not make neighbours: French Guiana must not put France next to Brazil.
    const close = rings.filter((r) => r === main || r.pts.some((p, i) => i % 5 === 0 && main.pts.some((q, j) => j % 5 === 0 && distanceKm({ lat: p[1], lon: p[0] }, { lat: q[1], lon: q[0] }) < 1500)));
    const vec: V[] = [];
    for (const { pts } of close) {
      let last: P | null = null;
      for (const p of pts) {
        const d = last ? distanceKm({ lat: p[1], lon: p[0] }, { lat: last[1], lon: last[0] }) : Infinity;
        if (d < 15) continue;
        const steps = last && d < 3000 ? Math.ceil(d / 60) : 1;
        for (let k = 1; k <= steps; k++) {
          const [lon, lat] = steps === 1 ? p : ([0, 1].map((x) => last![x]! + ((p[x]! - last![x]!) * k) / steps) as P);
          const [a, o] = [(lat * Math.PI) / 180, (lon * Math.PI) / 180];
          vec.push([Math.cos(a) * Math.cos(o), Math.cos(a) * Math.sin(o), Math.sin(a)]);
        }
        last = p;
      }
    }
    return { code, vec, arcs: new Set(close.flatMap((r) => r.ids.map((i) => (i < 0 ? ~i : i)))) };
  });
  let out = "";
  points.forEach((a, i) => {
    for (const b of points.slice(i + 1)) {
      let k = 0;
      if (![...a.arcs].some((x) => b.arcs.has(x))) {
        let dot = -1;
        for (const [x, y, z] of a.vec) for (const q of b.vec) dot = Math.max(dot, x * q[0] + y * q[1] + z * q[2]);
        const km = 6371 * Math.acos(Math.min(1, dot));
        k = GAP_KM.findLastIndex((g) => g <= Math.max(km, GAP_KM[1]!));
      }
      out += String.fromCharCode(35 + k);
    }
  });
  return out;
}

mkdirSync(join(import.meta.dirname, "..", "src", "ui", "maps"), { recursive: true });
const [mid, fine] = [load("countries-50m.json"), load("countries-10m.json")];
const world = draw("world", mid, 2, 0.8);
const europe = draw("europe", mid, 2, 1.5);
draw("slovakia", fine, 2, 1.5, "SK");
const codes = [...new Set([...world.tap, ...europe.tap])].sort();
const list = (m: typeof world) => JSON.stringify({ tap: m.tap.join(" "), ask: m.ask.join(" ") });
writeFileSync(
  join(import.meta.dirname, "..", "src", "engine", "countries.data.ts"),
  `// Measured by scripts/build-maps.ts from Natural Earth (public domain). Do not edit.
export const CODES = ${JSON.stringify(codes.join(" "))};
/** Per map: countries large enough to be tapped, and to be asked about. */
export const ON_MAP = {\n  world: ${list(world)},\n  europe: ${list(europe)},\n};
/** One character per pair of CODES (1-2, 1-3, …, 2-3, …): place in GAP_KM + 35. */
export const GAPS = ${JSON.stringify(gaps(codes, mid))};\n`,
);
console.log(`${codes.length} countries measured`);
