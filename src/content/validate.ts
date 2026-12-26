import { CATEGORIES, CONTENT_WARNINGS, type Category, type ContentWarning, type Difficulty, type Option, type OrderItem, type Pack, type Question } from "./types.ts";
import { isLatLon, MAP_IDS, onMap, type MapId } from "../engine/geo.ts";
import { canAsk, COUNTRY_MAPS, type CountryMapId } from "../engine/countries.ts";
import { namedOptions } from "./spoilers.ts";

// Validation shared by scripts/build-packs.ts and the in-app importer.
// The importer shows the messages to players, so they come in both UI languages: m(slovak, english).

export interface ValidationResult {
  pack: Pack | null;
  errors: string[];
  warnings: string[];
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const AS_OF = /^\d{4}(-(0[1-9]|1[0-2]))?$/;
const LANGS = ["sk", "cs", "en"];
const STALE_YEARS = 2;

type Msg = (sk: string, en: string) => string;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export interface ValidateOptions {
  now?: Date;
  /** Also warn when a correct pick option's reason names another option. An authoring lint for
   *  packs:check: it builds a Unicode regex per option pair and takes seconds for all packs, so the
   *  room server (on every room creation) and the importer leave it off. */
  spoilers?: boolean;
  /** Language of the messages, default Slovak. */
  lang?: "sk" | "en";
}

export function validatePack(input: unknown, { now = new Date(), spoilers = false, lang: messages = "sk" }: ValidateOptions = {}): ValidationResult {
  const m: Msg = (sk, en) => (messages === "en" ? en : sk);
  const errors: string[] = [];
  const warnings: string[] = [];
  const err = (path: string, msg: string) => errors.push(`${path}: ${msg}`);

  if (!isObj(input)) return { pack: null, errors: [m("Balíček musí byť objekt.", "The pack must be an object.")], warnings };

  const id = str(input.id);
  if (!id || !SLUG.test(id)) err("id", m("chýba alebo nie je v tvare malé-písmená-a-pomlčky", "missing or not in the form lower-case-with-dashes"));
  const title = str(input.title);
  if (!title) err("title", m("chýba názov", "the title is missing"));
  const lang = str(input.lang) ?? "";
  if (!LANGS.includes(lang)) err("lang", m(`musí byť jedno z: ${LANGS.join(", ")}`, `must be one of: ${LANGS.join(", ")}`));
  const license = str(input.license) ?? "CC0-1.0";
  const adult = input.adult === undefined ? false : input.adult;
  if (typeof adult !== "boolean") err("adult", m("musí byť true alebo false", "must be true or false"));
  const cw = input.warnings == null ? [] : input.warnings;
  if (!Array.isArray(cw) || cw.some((w) => !(CONTENT_WARNINGS as readonly unknown[]).includes(w)))
    err("warnings", m(`musí byť zoznam z: ${CONTENT_WARNINGS.join(", ")}`, `must be a list of: ${CONTENT_WARNINGS.join(", ")}`));
  const category = input.category;
  if (category !== undefined && !(CATEGORIES as readonly unknown[]).includes(category))
    err("category", m(`musí byť jedno z: ${CATEGORIES.join(", ")}`, `must be one of: ${CATEGORIES.join(", ")}`));
  let defaultOn = input.defaultOn;
  if (defaultOn !== undefined && typeof defaultOn !== "boolean") err("defaultOn", m("musí byť true alebo false", "must be true or false"));
  if (adult === true && defaultOn === true) err("defaultOn", m("18+ balíček je vždy predvolene vypnutý", "an 18+ pack is always off by default"));
  // Crude content never switches itself on: packs with warnings are 18+ or off by default.
  // Not an error, so packs imported before this rule still load.
  if (adult === false && Array.isArray(cw) && cw.length && defaultOn !== false) {
    if (defaultOn === true) err("defaultOn", m("balíček s varovaniami nesmie byť predvolene zapnutý", "a pack with warnings must not be on by default"));
    else {
      warnings.push(m("balíček má varovania, preto je predvolene vypnutý (doplň defaultOn: false alebo adult: true)", "the pack has warnings, so it is off by default (add defaultOn: false or adult: true)"));
      defaultOn = false;
    }
  }
  const version = input.version === undefined ? 1 : input.version;
  if (!Number.isInteger(version)) err("version", m("musí byť celé číslo", "must be a whole number"));

  const questions: Question[] = [];
  if (!Array.isArray(input.questions) || input.questions.length === 0) {
    err("questions", m("balíček nemá žiadne otázky", "the pack has no questions"));
  } else {
    const seen = new Set<string>();
    input.questions.forEach((q, i) => {
      const where = `questions[${i}]${isObj(q) && typeof q.id === "string" ? ` (${q.id})` : ""}`;
      const res = validateQuestion(q, where, now, spoilers, m);
      errors.push(...res.errors);
      warnings.push(...res.warnings);
      if (res.question) {
        if (seen.has(res.question.id)) err(where, m(`duplicitné id "${res.question.id}"`, `duplicate id "${res.question.id}"`));
        seen.add(res.question.id);
        questions.push(res.question);
      }
    });
  }

  if (errors.length) return { pack: null, errors, warnings };
  const pack: Pack = {
    id: id!,
    title: title!,
    lang,
    license,
    adult: adult as boolean,
    version: version as number,
    questions,
  };
  const description = str(input.description);
  if (description) pack.description = description;
  const author = str(input.author);
  if (author) pack.author = author;
  if (defaultOn === false && !adult) pack.defaultOn = false;
  if (category !== undefined) pack.category = category as Category;
  if (Array.isArray(cw) && cw.length) pack.warnings = [...new Set(cw as ContentWarning[])];
  return { pack, errors, warnings };
}

function validateQuestion(q: unknown, where: string, now: Date, spoilers: boolean, m: Msg) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const err = (msg: string) => errors.push(`${where}: ${msg}`);
  if (!isObj(q)) {
    err(m("otázka musí byť objekt", "a question must be an object"));
    return { question: null, errors, warnings };
  }

  const id = str(q.id);
  if (!id || !SLUG.test(id)) err(m("id chýba alebo nie je v tvare malé-písmená-a-pomlčky", "id is missing or not in the form lower-case-with-dashes"));
  const prompt = str(q.prompt);
  if (!prompt) err(m("chýba znenie otázky (prompt)", "the question text (prompt) is missing"));
  const difficulty = q.difficulty === undefined ? 2 : q.difficulty;
  if (difficulty !== 1 && difficulty !== 2 && difficulty !== 3) err(m("difficulty musí byť 1, 2 alebo 3", "difficulty must be 1, 2 or 3"));
  const source = str(q.source);
  if (!source) err(m("chýba zdroj (source)", "the source is missing"));
  let asOf: string | undefined;
  if (q.asOf !== undefined) {
    asOf = typeof q.asOf === "string" || typeof q.asOf === "number" ? String(q.asOf).trim() : "";
    if (!AS_OF.test(asOf)) err(m('asOf musí byť v tvare "RRRR" alebo "RRRR-MM"', 'asOf must look like "YYYY" or "YYYY-MM"'));
    else if (now.getFullYear() - Number(asOf.slice(0, 4)) > STALE_YEARS)
      warnings.push(m(`${where}: údaj k ${asOf} môže byť zastaraný`, `${where}: data from ${asOf} may be out of date`));
  }
  const tags = Array.isArray(q.tags) ? q.tags.filter((t): t is string | number => typeof t === "string" || typeof t === "number").map(String) : undefined;
  const note = str(q.note) ?? undefined;

  const base = {
    id: id ?? "",
    prompt: prompt ?? "",
    difficulty: difficulty as Difficulty,
    source: source ?? "",
    ...(tags ? { tags } : {}),
    ...(asOf ? { asOf } : {}),
    ...(note ? { note } : {}),
  };

  // An unquoted comma inside a YAML flow mapping ({ text: a, b, why: … }) silently
  // turns the rest of the text into a key, so stray keys are always an error.
  const unknownKeys = (o: Obj, allowed: string[], label: string) => {
    for (const k of Object.keys(o))
      if (!allowed.includes(k)) err(m(`${label}: neznámy kľúč „${k}“ (čiarka v texte bez úvodzoviek?)`, `${label}: unknown key “${k}” (a comma in unquoted text?)`));
  };
  const options = (v: unknown, label: string): Option[] => {
    if (!Array.isArray(v)) {
      err(m(`${label} musí byť zoznam možností`, `${label} must be a list of options`));
      return [];
    }
    return v.map((o, j) => option(o, `${label}[${j}]`)).filter((o): o is Option => o !== null);
  };
  const option = (o: unknown, label: string): Option | null => {
    if (typeof o === "string") {
      err(m(`${label}: možnosť "${o}" nemá vysvetlenie (why)`, `${label}: option "${o}" has no explanation (why)`));
      return null;
    }
    if (!isObj(o)) {
      err(m(`${label}: možnosť musí mať text a why`, `${label}: an option needs text and why`));
      return null;
    }
    unknownKeys(o, ["text", "why"], label);
    const text = str(o.text);
    const why = str(o.why);
    if (!text) err(m(`${label}: chýba text`, `${label}: text is missing`));
    if (!why) err(m(`${label}: chýba vysvetlenie (why)`, `${label}: the explanation (why) is missing`));
    return text && why ? { text, why } : null;
  };
  const noDuplicates = (texts: string[]) => {
    const lower = texts.map((t) => t.toLocaleLowerCase("sk"));
    const seen = new Set<string>();
    const dup = lower.find((t) => seen.has(t) || (seen.add(t), false));
    if (dup) err(m(`možnosť "${dup}" je tam dvakrát`, `option "${dup}" appears twice`));
  };

  let question: Question | null = null;
  switch (q.type) {
    case "pick": {
      const correct = options(q.correct, "correct");
      const wrong = options(q.wrong, "wrong");
      if (correct.length < 2) err(m("pick potrebuje aspoň 2 správne možnosti", "pick needs at least 2 correct options"));
      if (wrong.length < 2) err(m("pick potrebuje aspoň 2 nesprávne možnosti", "pick needs at least 2 wrong options"));
      if (correct.length + wrong.length < 10) err(m("pick potrebuje spolu aspoň 10 možností", "pick needs at least 10 options in total"));
      noDuplicates([...correct, ...wrong].map((o) => o.text));
      const texts = [...correct, ...wrong].map((o) => o.text);
      for (const c of spoilers ? correct : []) {
        const named = namedOptions(c.why, c.text, texts);
        if (named.length) warnings.push(m(`${where}: vysvetlenie „${c.text}“ prezrádza ďalšie možnosti: ${named.join(", ")}`, `${where}: the reason of “${c.text}” gives away other options: ${named.join(", ")}`));
      }
      question = { ...base, type: "pick", correct, wrong };
      break;
    }
    case "order": {
      const items: OrderItem[] = [];
      if (!Array.isArray(q.items)) err(m("order potrebuje zoznam items", "order needs a list of items"));
      else
        q.items.forEach((it, j) => {
          if (!isObj(it)) return err(m(`items[${j}] musí mať text a value`, `items[${j}] needs text and value`));
          unknownKeys(it, ["text", "value", "label", "why"], `items[${j}]`);
          const text = str(it.text);
          const value = it.value;
          if (!text) err(m(`items[${j}]: chýba text`, `items[${j}]: text is missing`));
          if (typeof value !== "number" || !Number.isFinite(value)) err(m(`items[${j}]: value musí byť číslo`, `items[${j}]: value must be a number`));
          if (text && typeof value === "number") {
            const item: OrderItem = { text, value };
            const label = str(it.label);
            const why = str(it.why);
            if (label) item.label = label;
            if (why) item.why = why;
            items.push(item);
          }
        });
      if (items.length < 4) err(m("order potrebuje aspoň 4 položky", "order needs at least 4 items"));
      const values = items.map((i) => i.value);
      if (new Set(values).size !== values.length) err(m("order: hodnoty sa nesmú opakovať", "order: values must not repeat"));
      noDuplicates(items.map((i) => i.text));
      // "PlayStation" vs "PlayStation 2": the name gives the order away (also in "which is more" cards).
      for (const a of items)
        for (const b of items)
          if (b.text.startsWith(a.text + " ") && /^(\d+|[IVX]+)$/.test(b.text.slice(a.text.length + 1)))
            warnings.push(m(`${where}: „${a.text}“ a „${b.text}“ prezrádzajú poradie podľa čísla v názve`, `${where}: “${a.text}” and “${b.text}” give the order away by the number in the name`));
      const direction = q.direction === undefined ? "desc" : q.direction;
      if (direction !== "asc" && direction !== "desc") err(m("direction musí byť asc alebo desc", "direction must be asc or desc"));
      const unit = str(q.unit) ?? undefined;
      question = {
        ...base,
        type: "order",
        direction: direction as "asc" | "desc",
        items,
        ...(unit ? { unit } : {}),
      };
      break;
    }
    case "number": {
      const answer = q.answer;
      if (typeof answer !== "number" || !Number.isFinite(answer)) err(m("answer musí byť číslo", "answer must be a number"));
      const scale = q.scale ?? "linear";
      if (scale !== "linear" && scale !== "log") err(m("scale musí byť linear alebo log", "scale must be linear or log"));
      if (scale === "log" && typeof answer === "number" && answer <= 0) err(m("scale log potrebuje kladnú odpoveď", "scale log needs a positive answer"));
      const tolerance = q.tolerance;
      if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance <= 0) err(m("tolerance musí byť kladné číslo", "tolerance must be a positive number"));
      if (scale === "log" && typeof tolerance === "number" && tolerance >= 1)
        err(m("pri scale log je tolerance podiel, napr. 0.1 = 10 %", "with scale log, tolerance is a fraction, e.g. 0.1 = 10%"));
      const why = str(q.why);
      if (!why) err(m("chýba vysvetlenie (why)", "the explanation (why) is missing"));
      const unit = str(q.unit) ?? undefined;
      question = {
        ...base,
        type: "number",
        answer: answer as number,
        scale: scale as "linear" | "log",
        tolerance: tolerance as number,
        why: why ?? "",
        ...(unit ? { unit } : {}),
      };
      break;
    }
    case "choice": {
      const correct = option(q.correct, "correct");
      const wrong = options(q.wrong, "wrong");
      if (wrong.length < 3) err(m("choice potrebuje aspoň 3 nesprávne možnosti", "choice needs at least 3 wrong options"));
      if (correct) noDuplicates([correct, ...wrong].map((o) => o.text));
      question = correct ? { ...base, type: "choice", correct, wrong } : null;
      break;
    }
    case "map": {
      const map = q.map as MapId;
      const known = (MAP_IDS as readonly unknown[]).includes(map);
      if (!known) err(m(`map musí byť jedno z: ${MAP_IDS.join(", ")}`, `map must be one of: ${MAP_IDS.join(", ")}`));
      const at = { lat: q.lat, lon: q.lon };
      if (!isLatLon(at)) err(m("lat a lon musia byť súradnice v stupňoch", "lat and lon must be coordinates in degrees"));
      else if (known && !onMap(map, at)) err(m(`miesto leží mimo mapy ${map}`, `the place is outside the ${map} map`));
      const place = str(q.place);
      if (!place) err(m("chýba názov miesta (place)", "the name of the place (place) is missing"));
      const tolerance = q.tolerance;
      if (tolerance !== undefined && (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance <= 0)) err(m("tolerance musí byť kladné číslo (km)", "tolerance must be a positive number (km)"));
      const why = str(q.why);
      if (!why) err(m("chýba vysvetlenie (why)", "the explanation (why) is missing"));
      question = { ...base, type: "map", map, place: place ?? "", lat: at.lat as number, lon: at.lon as number, ...(tolerance === undefined ? {} : { tolerance: tolerance as number }), why: why ?? "" };
      break;
    }
    case "country": {
      const map = q.map as CountryMapId;
      const known = (COUNTRY_MAPS as readonly unknown[]).includes(map);
      if (!known) err(m(`map musí byť jedno z: ${COUNTRY_MAPS.join(", ")}`, `map must be one of: ${COUNTRY_MAPS.join(", ")}`));
      const country = str(q.country);
      if (!country || !/^[A-Z]{2}$/.test(country)) err(m("country musí byť dvojpísmenový kód krajiny (napr. MD)", "country must be a two-letter country code (such as MD)"));
      else if (known && !canAsk(map, country)) err(m(`krajina ${country} na mape ${map} nie je alebo je primalá`, `country ${country} is not on the ${map} map or too small there`));
      const why = str(q.why);
      if (!why) err(m("chýba vysvetlenie (why)", "the explanation (why) is missing"));
      question = { ...base, type: "country", map, country: country ?? "", why: why ?? "" };
      break;
    }
    default:
      err(m(`neznámy typ "${typeof q.type === "string" ? q.type : typeof q.type}" (pick, order, number, choice, map, country)`, `unknown type "${typeof q.type === "string" ? q.type : typeof q.type}" (pick, order, number, choice, map, country)`));
  }

  return { question: errors.length ? null : question, errors, warnings };
}
