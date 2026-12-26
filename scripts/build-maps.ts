// Draws the map outlines (src/ui/maps/*.ts) from Natural Earth data (public domain),
// as packed by the npm package world-atlas. Only needed to change a map:
//   mkdir atlas && cd atlas
//   for f in countries-50m countries-10m; do curl -sO https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/$f.json; done
//   node scripts/build-maps.ts atlas
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAPS, type MapId } from "../src/engine/geo.ts";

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
  const arcOf = (i: number) => (i >= 0 ? arcs[i]! : arcs[~i]!.slice().reverse());
  const ring = (ids: number[]): P[] => ids.flatMap((i, n) => arcOf(i).slice(n ? 1 : 0));
  const ringIds = (g: Geometry): number[][] => (!g.arcs ? [] : g.type === "Polygon" ? (g.arcs as number[][]) : (g.arcs as Arcs).flat());
  const land = t.objects.land.geometries.flatMap(ringIds).map(ring).flatMap(unwrap);
  const users = new Map<number, string[]>();
  for (const c of t.objects.countries.geometries)
    for (const i of ringIds(c).flat()) {
      const k = i < 0 ? ~i : i;
      users.set(k, [...(users.get(k) ?? []), c.properties!.name]);
    }
  const borders = [...users]
    .filter(([, who]) => new Set(who).size > 1)
    // Natural Earth draws Crimea as Russian; without this line it stays joined to Ukraine.
    .filter(([i, who]) => !(who.includes("Russia") && who.includes("Ukraine") && arcs[i]!.every(([lon, lat]) => lon > 32 && lon < 36 && lat < 46.6)))
    .map(([i]) => arcs[i]!);
  const country = (name: string) => t.objects.countries.geometries.filter((g) => g.properties!.name === name).flatMap(ringIds).map(ring);
  return { land, borders, country };
}

/** A shape crossing the date line is drawn on both edges of the map instead of across it. */
function unwrap(r: P[]): P[][] {
  let shift = 0;
  const open = r.map(([lon, lat], i): P => {
    const jump = i ? lon - r[i - 1]![0] : 0;
    if (Math.abs(jump) > 180) shift -= Math.sign(jump) * 360;
    return [lon + shift, lat];
  });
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

function draw(id: MapId, src: ReturnType<typeof load>, detail: number, minArea: number, home?: P[][]) {
  const { w, h, project } = MAPS[id];
  // Far sides of an azimuthal map would fold back into the frame.
  const near = (r: P[]) => id !== "europe" || r.some(([lon, lat]) => lat > 15 && lon > -45 && lon < 90);
  const flat = (r: P[]) => r.map(([lon, lat]) => project({ lat, lon }));
  const shapes = (rings: P[][]) => path(rings.filter(near).map((r) => thin(clipRing(flat(r), w, h), detail)).filter((r) => r.length > 2 && area(r) >= minArea), true);
  const inside = ([x, y]: P) => x >= -M && y >= -M && x <= w + M && y <= h + M;
  // Borders: keep the runs of points inside the frame, with one point beyond on each side.
  const lines = src.borders.filter(near).flatMap((a) => {
    const pts = thin(flat(a), detail);
    const runs: P[][] = [[]];
    pts.forEach((p, i) => (inside(p) || (pts[i - 1] && inside(pts[i - 1]!)) || (pts[i + 1] && inside(pts[i + 1]!)) ? runs[runs.length - 1]!.push(p) : runs.push([])));
    return runs.filter((r) => r.length > 1);
  });
  const out = { land: shapes(src.land), borders: path(lines, false), home: home ? shapes(home) : "" };
  const file = join(import.meta.dirname, "..", "src", "ui", "maps", `${id}.ts`);
  writeFileSync(file, `// Drawn by scripts/build-maps.ts from Natural Earth (public domain). Do not edit.\nexport default ${JSON.stringify(out, null, 1)};\n`);
  console.log(`${id}: ${w} × ${h}, ${Math.round((out.land.length + out.borders.length + out.home.length) / 1000)} kB`);
}

mkdirSync(join(import.meta.dirname, "..", "src", "ui", "maps"), { recursive: true });
const [mid, fine] = [load("countries-50m.json"), load("countries-10m.json")];
draw("world", mid, 2, 0.8);
draw("europe", mid, 2, 1.5);
draw("slovakia", fine, 2, 1.5, fine.country("Slovakia"));
