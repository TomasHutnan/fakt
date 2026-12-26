import { CODES, GAPS, ON_MAP } from "./countries.data.ts";
import type { MapId } from "./geo.ts";

// Country cards: the player taps a whole country. Codes are ISO 3166-1 alpha-2; the shapes
// to draw live in src/ui/maps/*-countries.ts, here is only what the score needs.

export type CountryMapId = Exclude<MapId, "slovakia">;
export const COUNTRY_MAPS: readonly CountryMapId[] = ["europe", "world"];

/** Steps in which gaps between borders are stored: 0 = they share a border, then rounded down, the last one means "or more". */
export const GAP_KM = [0, ...Array.from({ length: 39 }, (_, i) => (i + 1) * 25), ...Array.from({ length: 41 }, (_, i) => 1000 + i * 100)];

const codes = CODES.split(" ");
const lists = {
  europe: { tap: new Set(ON_MAP.europe.tap.split(" ")), ask: new Set(ON_MAP.europe.ask.split(" ")) },
  world: { tap: new Set(ON_MAP.world.tap.split(" ")), ask: new Set(ON_MAP.world.ask.split(" ")) },
};

/** The country can be chosen on this map. */
export const canTap = (map: CountryMapId, code: unknown): code is string => typeof code === "string" && lists[map].tap.has(code);
/** The country is large enough and lies far enough inside the map to be the answer. */
export const canAsk = (map: CountryMapId, code: unknown): code is string => typeof code === "string" && lists[map].ask.has(code);

/** Kilometres between two countries' borders, 0 for neighbours (and for the same country). */
export function gapKm(a: string, b: string): number {
  if (a === b) return 0;
  const [i, j] = [codes.indexOf(a), codes.indexOf(b)].sort((x, y) => x - y) as [number, number];
  if (i < 0) return Infinity;
  const n = codes.length;
  return GAP_KM[GAPS.charCodeAt((i * (2 * n - i - 1)) / 2 + j - i - 1) - 35] ?? Infinity;
}
