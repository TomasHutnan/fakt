import { describe, expect, it } from "vitest";
import { namedOptions } from "./spoilers.ts";

describe("namedOptions", () => {
  const texts = ["Hron", "Váh", "Poprad", "Bratislava", "Bratislava – Petržalka", "C"];
  it("finds another option named as a whole word", () => {
    expect(namedOptions("Tečie popri Poprade aj cez Váh.", "Hron", texts)).toEqual(["Váh"]);
  });
  it("ignores the option itself, substrings of words and very short texts", () => {
    expect(namedOptions("Hron je dlhší. Vitamín C.", "Hron", texts)).toEqual([]);
    expect(namedOptions("Leží v Bratislave", "Bratislava – Petržalka", texts)).toEqual([]);
  });
  it("loose mode catches inflected forms", () => {
    expect(namedOptions("Ústi do Váhu pri Poprade.", "Hron", texts, true)).toEqual(["Váh", "Poprad"]);
  });
});
