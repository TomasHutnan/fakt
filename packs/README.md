# Question packs

This folder holds the Slovak originals. English versions live in [`en/`](en/README.md).

One YAML file per pack. `npm run packs:check` validates all packs; `npm run packs` also builds them to `public/packs/`.

Packs are **CC0-1.0** unless a pack sets its own `license`. Never copy question text from other quizzes, apps or chart sites. Facts are free to use; the wording and the choice of wrong options must be our own.

## Pack

```yaml
id: sk-priroda            # lower-case-with-dashes, same as the file name
title: Slovenská príroda
description: Ryby, huby, štíty, jaskyne a zvieratá.
category: zemepis         # section in the pack list: kultura | historia | spolocnost | peniaze | zemepis | veda | jedlo | tradicie | sport
                          # (required for packs in this repo; 18+ packs are listed under 18+ anyway)
lang: sk                  # sk | cs | en
license: CC0-1.0          # optional, default CC0-1.0
adult: false              # true = labelled 18+ and off by default
defaultOn: false          # optional: off until the player switches it on (niche or mildly crude packs).
                          # Default true; adult packs are always off.
warnings: [vulgar, racism]  # optional content warnings shown on the pack: vulgar, sexual, drugs,
                          # dark-humor, racism, abuse, gross. A pack with warnings is adult or defaultOn: false (set it explicitly).
version: 1
questions: [...]
```

## Question types

Every question has `id` (unique in the pack), `type`, `prompt`, `difficulty` (1 easy, 2 medium, 3 hard), `source` (URL preferred) and optionally `tags`, `asOf`, `note`.

`asOf: "2026-11"` is **required** for anything that changes: charts, play counts, populations, records, prices, office holders. Always quote it as a string.

### pick — the main format

Players see 10 options and pick the true ones. The game draws 10 from the lists with 2–6 correct, so a question needs **at least 10 options in total** and at least 2 in each list. More is better (12–16): the card varies between games.

```yaml
- id: ryby-sladkovodne
  type: pick
  prompt: Ktoré z týchto rýb žijú vo voľnej prírode v slovenských riekach a jazerách?
  difficulty: 1
  source: https://sk.wikipedia.org/wiki/Zoznam_rýb_Slovenska
  correct:
    - text: hlavátka podunajská
      why: Žije v Dunaji a jeho prítokoch; je to najväčšia lososovitá ryba Európy.
  wrong:
    - text: treska škvrnitá
      why: Morská ryba severného Atlantiku.
```

### order — arrange by value

At least 4 items with distinct values; the game uses 4–5 of them. About half of these questions are played as a "higher or lower" chain instead (up to 6 items, one after another), so more items are better. `direction: desc` (default) means highest first.

```yaml
- id: najvyssie-stity
  type: order
  prompt: Zoraď štíty od najvyššieho.
  direction: desc
  unit: m n. m.
  difficulty: 2
  source: https://...
  items:
    - { text: Gerlachovský štít, value: 2655 }
    - { text: Lomnický štít, value: 2634 }
    - { text: Kriváň, value: 2494 }
    - { text: Rysy, value: 2503 }
```

### number — type a number

```yaml
- id: obyvatelia-kosice
  type: number
  prompt: Koľko obyvateľov majú Košice?
  answer: 228000
  unit: obyvateľov
  scale: log          # log = relative error (populations, amounts); linear = absolute (years)
  tolerance: 0.05     # log: fraction (0.05 = within 5 % is full points); linear: units (e.g. 2 years)
                      # the game derives the asked precision from it: below 1 unit (log: below 1 unit of
                      # answer × tolerance) the player is asked for decimals, otherwise for a whole number
  asOf: "2025"
  why: Druhé najväčšie mesto Slovenska.
  difficulty: 2
  source: https://...
```

### choice — one of four

```yaml
- id: rieka-kosice
  type: choice
  prompt: Ktorá rieka preteká Košicami?
  correct: { text: Hornád, why: ... }
  wrong:
    - { text: Hron, why: ... }
    - { text: Torysa, why: ... }
    - { text: Ondava, why: ... }
```

### map — put a pin on a blank map

Maps: `slovakia`, `europe`, `world` (no names, only borders). Closest pin wins, like a number guess.

```yaml
- id: kde-je-krivan
  type: map
  map: slovakia         # use the smallest map that fits; on a phone one pixel of the world map is about 100 km
  prompt: Kde leží Kriváň?
  place: Kriváň         # shown at the right spot afterwards
  lat: 49.1628
  lon: 19.9994
  tolerance: 15         # optional, km that still count as spot on; default 15 / 120 / 400 by map,
                        # more for large things (a desert, a big lake)
  why: Vrch vo Vysokých Tatrách.
```

Ask about things people know of but cannot place. Coordinates from Wikidata; check that the pin lands where the source says.

### country — tap the right country

Maps: `europe`, `world`. The whole country lights up when tapped. The right one scores fully, a wrong one by the gap between the borders (a neighbour is a near miss).

```yaml
- id: krajina-moldavsko
  type: country
  map: europe
  country: MD           # two-letter ISO 3166-1 code; the app knows the names in both languages
  prompt: Kde leží Moldavsko?
  why: Medzi Rumunskom a Ukrajinou.
```

Also good for "In which country …?" with a surprising answer; then the `why` names the country. The check refuses countries that are too small to hit on that map or lie partly outside it. Leave out states whose status is disputed.

## Writing guide

- **Slovak, natural and correct.** Diacritics always. Sentence case. No full stop after options.
- **Not too obscure.** Most people at the table should recognise at least a few options. If nobody could get anything, the card is not fun. Aim for difficulty mix ~40 % 1, ~40 % 2, ~20 % 3.
- **Every option has a one-line `why`**, true or false. It is shown after the card and is half the fun: a surprising fact, a reason, a joke. Longer only when really needed.
- **A correct option's `why` must not name the card's other options** (true or false): it is shown after the turn and would give the rest away, or the same card in another round. Say "jedna z dvoch najvyšších" instead of naming the other one. `packs:check` warns on exact names; `node scripts/sweep-report.ts` also finds inflected forms.
- **Order items must not give the order away**: no "PlayStation" next to "PlayStation 2" or "Bengoro" next to "Bengoro II" (the check warns). They also meet in "higher or lower" chains.
- **Wrong options must be plausible.** A wrong option that is obviously wrong is wasted. The best wrong options are the ones people argue about.
- **Each option must be unambiguously true or false.** If it depends on interpretation, drop it.
- **Verify every fact against the source.** Every card needs at least one non-Wikipedia source that you opened: official statistics (ŠÚ SR, Eurostat), official sites, encyclopaedias (Britannica), reputable media. Wikipedia may be a second source. Several sources go in one string, separated by `; `. If two sources disagree, use neither or explain in `why`.
- **Mix of types per pack:** roughly 60 % pick, 15 % order, 15 % number, 10 % choice.
- **Number answers: whole numbers where you can.** Use decimals only when the decimal is the fact itself (Bolt's 9,58 s, the 30,126 Sk euro rate); otherwise pick a unit that gives a whole number. Keep `tolerance` at 1 unit or more unless you really want players to type decimals.
- Use `asOf` for anything that changes. Prefer stable facts where the choice is free.
- Adult packs: frank and funny, but factual. No instructions for anything dangerous or illegal.
