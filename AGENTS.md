# AGENTS.md

Project name: **Fakt?** (Slovak/Czech "really?", reads as "fact"), hosted at `fakt.hutnan.dev`.

Context for AI agents and new sessions. Keep this file short and current; update it when a decision is made.

## What this is

A free, non-monetized knowledge quiz game for playing alone or with a group of friends on one phone passed around. Static website (PWA), maybe an app later. Inspired by playing https://chytrak.eu/ with friends, which has too few questions, no custom question sets, and sells extra questions.

Goals, in the owner's words:

- Question sets ("packs") live in this repo, and users can also import a pack locally.
- Slovak-specific and fun content from all parts of life: top 5 songs of Slovak rap/pop stars, which fish live in Slovakia, etc.
- Not too obscure. A wrong answer should still be something to laugh about.
- Packs can be switched off if a topic does not interest the group.

## Status (2026-12-07)

Live at `fakt.hutnan.dev` on the owner's VPS; a version tag (`v1.2.0`) builds the image, the owner pulls it. Playtest rounds merged 2026-11-17 and 2026-11-19/20 (scoring, standings, auto-submit, tie-break, titles, room glitches); favourite topics decided but not built (see `notes/Decisions.md`).

- Built: seven question types (each can be switched off in the setup and the room lobby, `offFormats`; replaced the Mix and Classic modes, owner 2026-12-26), rooms (everyone on own phone + big screen), last place picks the pack every 3rd round (the double final round was dropped), tie-break for a shared lead (one number card for the tied leaders), social lines and end titles, all formats, per-turn answers drawn in place, 4 designs (Kartotéka default, gallery at `#designs`), post-game ratings (👍/😐/👎) and per-card reports sent in the background to the owner's Google Form, quick settings (design, sound, vibration) during a game, rooms: answers count down and move on with a pace (the host can pause them), big screen fits the window (regions scroll themselves, full screen and close buttons, can open from the players' link), standings after every card (big screen, or phones without one), auto-submit of the current answer at the deadline, all maps zoom and move with two fingers, while guessing and on the answer (`useGestures` in `src/ui/Map.tsx`; one finger places the pin), pick scoring min(k, 3) with 2–6 true options, quick starts, "+N nové" badges, lobby: rename yourself and the host changes game settings (not packs), new questions scroll to the top, pick reasons only after the turn, opt-in packs (`defaultOn: false`), pack categories (collapsible sections, 18+ last) and search, sticky back bar, vibration/sound settings, import, offline PWA.
- Content: **52 packs / 1,535 questions** (latest: Slovensko na mape 31, Slovak towns described without naming them, answered with a pin; Slovenská televízia 28; Svet na mape 47, all map and country cards of Svet a zemepis plus 29 that describe a country without naming it; Firmy na Slovensku 17, sales and profits, to be updated every year; 94 map and 46 country cards; Šport vo svete +7 chess/hobbyhorsing, Reklamy a znelky 21, Doprava vo svete 26, Burzy, aukcie a drahé veci 27, Ceny kedysi a dnes 31, Veda a vesmír grown to 34, Čierny trh 32, Práva a rovnosť 32, Katastrofy 33) (4 adult, 7 opt-in: Dano Drevo, Politické hlášky, athletics legends and season, Zvláštne jedlá sveta, Práva a rovnosť, Čierny trh). Target of 1,000 reached.
- Pack categories (2026-11-20): Kultúra, História, Spoločnosť a kauzy (`spolocnost`), Peniaze a firmy (`peniaze`), Zemepis, Veda, Jedlo a pitie (`jedlo`), Jazyk a tradície, Šport, 18+.
- Source review and spoiler sweep (merged and deployed 2026-12-07): every pack has non-Wikipedia sources the writer opened (1 wiki-only card left: `sk-dano-drevo/dd-geri-gabor`) and no correct reason names another option. `node scripts/sweep-report.ts [--json] [pack…]` lists wiki-only cards and correct reasons naming other options (loose match); `packs:check` warns on exact names. Run it on every new pack.
- English (owner, 2026-12-26; merged 2026-12-26): English UI with a language switch and all 22 default world packs in `packs/en/` (704 cards; each adapted by a Sonnet writer, reviewed by Helium). Next: a playtest with an English speaker, then a new pack "Slovakia for beginners" (25–30 cards written in English), then the opt-in packs. How it works: Decisions → Languages and `packs/en/README.md`.
- Next, in order (owner, 2026-12-07): (1) the scandal packs Škandály vo svete and Kauzy na Slovensku (owner reads before push); (2) the culture packs (Slovak TV done 2026-12-27; cult films drafted on `feature/cult-films` but left out: too hard, the owner had not heard of most of the films; next internet/YouTube, 80s/90s music, games, subtitle count cards). Draft them with the Wikidata generator (`node scripts/wikidata-gen.ts <topic>`, merged 2026-12-07; topics filmy, tv, tv-diely, albumy, kapely, hry; drafts in gitignored `drafts/`; workflow in `scripts/wikidata/README.md`): the writer checks every option, wrong ones included, against the card's ČSFD/Discogs/MobyGames source (Wikidata credit lists are incomplete), then the usual Helium pass. **Wikidata-based packs wait for the owner's review before push** (owner, 2026-12-07). Then a playtest. Points stay as they are and there is no separate solo mode (owner, 2026-12-05). Full list: `notes/Roadmap.md`.
- Owner's notes (not in the repo): `notes/Description.md` is the hub; `notes/Decisions.md` holds the decision log and open questions; `notes/Content.md` the content rules and pipeline; pack lists in `notes/Content/` (Done, Planned, Ideas, Not doing). `docs/research-report.html` is pre-decision research (the notes win where they disagree).

## Workflow

- Work on branches. **Merging into `main` and pushing require a passing review by Gemini Helium** (owner's rule; Helium replaced Hydrogen 2026-12-26: same price, found more in our bench and on the English branch). Run it with the `agy_review` MCP tool (`repo`, `base: main`, `model: gemini-helium-high`; long reviews through `agy_start` and `agy_result`): the server diffs the branch itself and asks for `severity file:line — issue` lines and a final `VERDICT: PASS|FAIL`. Fix blocker/major findings and re-run until PASS. Check findings before acting: Gemini is often wrong.
- Gemini runs only through the global `antigravity` MCP tools (`agy_ask`, `agy_research`, `agy_read`, `agy_write` with a dedicated `write_dir`), never as plain `agy`. agy's own allow-list does not confine it (tested 2026-12-03: it wrote files and ran shell commands), so the server runs it under bubblewrap: Gemini sees only the paths you name, writes only in `write_dir`, and has no shell (see `/mnt/data/dev/tools/mcp-servers/agy-sandbox`). There is no directory listing: name every file by its absolute path. Run `git status` after every run.
- **Content pipeline**: a Claude subagent drafts a pack from sources it opens itself → Gemini Helium fact-checks → the writer verifies each finding against a source and applies only confirmed ones (drops what can't be settled) → Helium re-review to PASS → merge. WebFetch returns a model summary, so check numbers against the raw page. **Every card needs at least one non-Wikipedia source the writer opened** (owner, 2026-11-20); Wikipedia may be a second source. Sensitive packs (Práva, Čierny trh, scandal packs) wait for the owner to read them before push. Long runs hit the usage limit: resume the same agent afterwards rather than starting over.
- Checks: `npm test`, `npm run packs:check`, `npm run build`; UI play test: `npx vite preview --port 4174` then `node scripts/e2e.ts http://localhost:4174/ [scenario]`; room play test (3 phones + big screen): `PORT=4180 FAKT_ROOMS_PER_IP=50 FAKT_CREATES_PER_10MIN=100 npm start` then `node scripts/e2e-rooms.ts http://localhost:4180/`; container: `docker build -t fakt . && docker run --rm -p 4180:8080 fakt`, then the e2e script against it; screenshots: `BASE_URL=http://localhost:4174/ node scripts/screenshots.ts <dir> [designId…]` (check all four designs, light and dark, after UI changes).
- Commits are not signed in this repo (owner's rule): use `git -c commit.gpgsign=false commit`, never re-sign or wait for GPG pinentry. Repo-local git config sets `commit.gpgsign=false`.

## Rules for agents

- `notes/` is a symlink into the owner's separate Obsidian vault. You may read and edit the Markdown there. **Never commit it, never `git add` it, never remove it from `.gitignore`.**
- `references/` (owner's material, e.g. subtitles) is not ours: never commit or edit it. Reading it as a source is fine.
- Commits on feature branches are allowed; merge to `main` and push only after a passing Helium review. Remote: `origin` = github.com/TomasHutnan/fakt (public).
- **Spend the Claude quota sparingly** (owner, 2026-11-17): pack writers and other subagents run on Sonnet (`model: sonnet`), mechanical tasks (page fetches, searches, bulk conversions, count checks) on Haiku; Opus only for the main session. Use Gemini for research lookups and fact-checks: `agy_research` / `agy_ask` MCP for web facts, `agy_read` for anything that reads the repo. Gemini answers are leads, not sources: every fact is still checked against the raw page it cites.
- Do not copy question text, names, artwork or visual identity from Chytrák, Smart10/Desítka or any other quiz product. Mechanics may be reused; content and identity must be original.
- Do not scrape or bulk-copy question pools or chart sites. Individual facts with a cited source are fine.
- Every question needs a `source`; time-sensitive facts need `asOf`; every pick/choice option (and every number question) needs a one-line `why`, and a correct pick option's `why` must not name the card's other options (it gives answers away); order items should have one. Language-model facts are checked against the source before merge.
- **Nothing hateful or untrue**, also in spicy packs. Quotes of real people verbatim as printed by a reliable source; no claims of wrongdoing beyond the source.
- **Scandals and crimes**: only official rulings, official findings and numbers, each cited (court, prosecutor, regulator, official report) with `asOf`. Ask about the case, not who was involved; never use real people's names as options or decoys next to a scandal (being named in a document is not an accusation). Details: `notes/Content.md` → Rules for planned packs.
- Crude content never switches on by itself: strong material (sexual, drugs, racism, heavy vulgarity) goes into an 18+ pack; mildly crude packs may be normal with `defaultOn: false`. Either way they need `warnings` (validation enforces it).
- Question content is primarily Slovak (Czech acceptable), with English versions in `packs/en/`. After changing a card that has one, update the English text too and stamp it. Code, comments and docs are in English.

## Decisions (owner, 2026-11-13)

- **Play**: one phone passed around, hand-over screen "pass to <name>, tap to continue". Multiplayer on own phones: see below. A team is simply entered as one player.
- **Pick cards**: 10 options, 2–6 true (count hidden; setting shows it). Each player plays the whole card alone. The k-th correct pick is worth min(k, 3) points (running total 1, 3, 6, 9, 12, 15); bank any time; wrong pick wipes the card (setting: only ends the turn). 10 rounds by default, target score as a setting.
- **Answers**: shown to each player right after their turn, drawn in place on the grid they answered in (setting: everyone after the round).
- **Formats**: pick, order (dragged), number guess (closeness solo, ranked in multiplayer; with 3+ players everyone then bets on whose guess is closest, `src/engine/bets.ts`), one of four, higher or lower (a chain derived from order questions; replaced "which is more", which was too easy, owner 2026-12-26). a pin on a blank map (`type: map`; Slovakia, Europe, world; drawn outlines, owner 2026-12-26), a country tapped on the map (`type: country`; all of it lights up, a wrong one scores by the gap between borders, owner 2026-12-26). Never free-text answers, photos or audio in the first year.
- **Later modes**: challenge link. A timeline (place events from mixed packs on a growing line) is skipped for now (owner 2026-12-26). "Which is which" (names into two piles) was tried and left out: too close to pick (owner 2026-12-26; branch `feature/sort`). Daily card, Teams, card-level content tags: not now. Bluff, typed list recall: dropped.
- **Languages** (owner, 2026-12-26, replaces "English packs written directly, no translation"): UI in Slovak and English (`src/ui/sk.ts` is the master, `en.ts` mirrors it, used as `ui` from `i18n.ts`). Slovak packs are the master; world packs are **adapted** to English in `packs/en/<same id>.yaml` with the same question ids (`packs:check` compares the facts and flags stale cards; `node scripts/stamp-en.ts <pack>` records the Slovak version). Packs that live from Slovak wording or local memory (Dano Drevo, Politické hlášky, Slovenčina, rap, TV, ads) stay Slovak-only; English players find them off, in their own section. New packs: Slovak first, English only if the topic works abroad. In a room the questions are in the host's language, the UI in each player's own. Czech allowed.
- **Content**: adult packs welcome (labelled, off by default, content-warning tags); niche or mildly crude packs can be normal but off by default (`defaultOn: false`, 2026-11-16); spicy packs live in the public repo. Target of 1,000 questions before sharing widely (reached 2026-11-19).
- **Packs**: YAML in `packs/`, built to per-pack JSON + index with hashes; importer accepts YAML and JSON, stores imports in the browser. Packs CC0 (per-pack `license` allowed); code MIT. CC BY-SA sources (Open Trivia DB, OpenTriviaQA) cannot go into CC0 packs.
- **Stack**: TypeScript + Vite + Preact, static SPA + PWA. Pure TS engine (state + action → state), decks from a seed.
- **Hosting** (2026-11-17): one Docker image (`ghcr.io/tomashutnan/fakt`, built by CI from version tags since 2026-12-26: `v1.2.0` → `1.2.0`, `1.2`, `latest`; `main` is only tested; steps in README → Deploy) serves the app and the room server on the owner's VPS behind caddy-docker-proxy (`compose.vps.yaml`); the owner pulls updates by hand in Dockge. GitHub Pages is retired.
- **Multiplayer** (2026-11-17): rooms on the same server, everyone on their own phone, optional big screen, remote play allowed; creator uploads enabled packs, the room runs the engine. See `notes/Decisions.md`. Limits (2026-12-27): 10 rooms in use and 20 creations per 10 minutes per address, empty rooms count only towards the total; a resent `create` carries a key and gets its room back; messages up to 3 MiB (`MAX_MESSAGE_BYTES`; the packs are 1.7 MiB). Only 12 connections at a time (6 per address) may upload that much, and only as their first message; all others may send 32 KiB, so unfinished uploads cannot exhaust the 256 MB container (`src/server/ws.ts`, 2026-12-28).
- **Reports/ratings**: owner's Google Form (`src/ui/links.ts`), posted in the background from the app (prefilled link only as an offline fallback), not GitHub issues.
- **App store**: keep possible as long as it does not limit the web version.

## Key research findings

- **Chytrák**: native app, one device, 1–5 players, 10 options with 5 true, escalating points, wrong pick wipes the question; same mechanic as the board game Smart10.
- **No openly licensed Slovak or Czech trivia pool exists.** Usable: Wikidata (CC0), Wikipedia/Wikiquote facts, ŠÚ SR / Eurostat / OWID (CC BY). Avoid: The Trivia API (CC BY-NC), Jeopardy dumps, TriviaQA, TMDB, scraped chart or quiz sites.

## Repo layout

```
packs/            question packs (YAML source, CC0) + README with format and writing guide; en/ = English versions + their guide
src/content/      pack types and validation (shared by build script and importer)
src/engine/       game rules: seeded RNG, card drawing, scoring, reducer, room reducer + views (pure, tested)
src/ui/           Preact screens, storage, texts (sk.ts, en.ts, i18n.ts), links (report form), feedback (vibration/sound), demo states
src/designs/      switchable designs: <id>/meta.ts + <id>/design.css (see README there)
src/server/       Node server in the container: static app, WebSocket room hub with limits and snapshots; runs via type stripping
src/net/          room protocol (shared) and the browser's reconnecting client
scripts/          build-packs, build-maps (outlines for map cards), translation + stamp-en (English packs), sweep-report, wikidata-gen (+ wikidata/), screenshots, room-shots, e2e play tests (one phone, rooms)
docs/             research report
notes/            symlink to the owner's Obsidian vault (ignored, never commit)
references/       owner's reference material (never commit)
```
