import { describe, expect, it } from "vitest";
import type { Pack } from "../content/types.ts";
import { en } from "./en.ts";
import { pickLang } from "./i18n.ts";
import { addedPacks, carryOver, isForeign, startsOn } from "./packLang.ts";
import { sk } from "./sk.ts";

const pack = (id: string, lang: string, extra: Partial<Pack> = {}): Pack => ({
  id, title: id, lang, license: "CC0-1.0", adult: false, version: 1, questions: [], ...extra,
});

describe("UI language", () => {
  it("keeps a saved choice and returning Slovak players, else follows the browser", () => {
    expect(pickLang("en", true, ["sk"])).toBe("en");
    expect(pickLang(null, true, ["en-US"])).toBe("sk");
    expect(pickLang(null, false, ["en-US", "en", "sk"])).toBe("sk");
    expect(pickLang(null, false, ["cs-CZ"])).toBe("sk");
    expect(pickLang(null, false, ["de", "en"])).toBe("en");
    expect(pickLang("xx", false, [])).toBe("sk");
  });
  it("has English plurals and ordinals", () => {
    expect(en.questionsCount(1)).toBe("1 question");
    expect(en.questionsInPacks(40, 1)).toBe("40 questions in 1 pack");
    expect([1, 2, 3, 4, 11, 12, 13, 21].map(en.shouldBe).join()).toBe(
      ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st"].map((x) => `belongs in ${x} place`).join(),
    );
  });
  it("covers every nested Slovak text", () => {
    const keys = (o: object, at = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${at}${k}.`) : [at + k]));
    expect(keys(en).sort()).toEqual(keys(sk).sort());
  });
});

describe("packs per language", () => {
  const list = [pack("geo", "en"), pack("alk", "en", { adult: true }), pack("drevo", "sk"), pack("film", "sk")];
  it("starts English players with English packs only", () => {
    expect(list.filter((p) => startsOn(p, "en")).map((p) => p.id)).toEqual(["geo"]);
    expect(isForeign(pack("cz", "cs"), "sk")).toBe(false);
    expect(startsOn(pack("cz", "cs"), "sk")).toBe(true);
  });
  it("carries the choice over for packs that exist in both languages", () => {
    const known = ["geo", "alk", "drevo", "film"];
    expect(carryOver(list, "en", ["alk", "drevo"], known)).toEqual(["alk"]);
    expect(carryOver(list, "en", ["drevo"], ["drevo"])).toEqual(["geo"]); // geo was never seen: default
    expect(carryOver(list, "en", null, known)).toBeNull();
  });
  it("switches on a pack that just got an English version", () => {
    expect(addedPacks(list, "en", ["alk"], ["drevo"]).map((p) => p.id)).toEqual(["geo"]);
    expect(addedPacks(list, "en", ["geo"], [])).toEqual([]); // turned off by the player: stays off
  });
});
