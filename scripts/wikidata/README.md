# Wikidata card generator

Drafts pick, order, number and choice cards from Wikidata (CC0) for a pack writer to finish. It never writes to `packs/`: drafts go to `drafts/` (gitignored).

```
npm run wikidata:gen -- --list                 topics
node scripts/wikidata-gen.ts filmy hry          one or more topics (or: all)
  --min-fame=N   override the fame bar     --verbose   list every kept item
  --refresh      ignore the cache          --stdout    print instead of writing drafts/
```

Answers from Wikidata and the pageview API are cached in `.cache/wikidata/` (gitignored), so only the first run of a topic is slow (a few minutes for the pageviews) and reruns while tuning a topic are instant.

## What it does

1. **Pool**: one SPARQL pattern per topic (`topics.ts`), e.g. feature films in Czech or Slovak from CZ/SK/ČSSR.
2. **Fame**: culture topics use the yearly pageviews of the item's sk + cs Wikipedia articles, which track what people here know (Pelíšky 69k a year, Ikarie XB 1 3.7k). Sitelinks only measure international reach. Geography topics still use sitelinks. Items below the bar, with clashing labels or with disagreeing values are kept out, and the run prints the items just below the bar.
3. **Relations** (director, cast, performer, developer) and **source links** (ČSFD, Discogs, MobyGames, IMDb) are fetched for the famous items. People, bands and studios chosen automatically are ranked by their own pageviews, so the cards ask about Bohdalová and Polívka, not character actors with 40 credits.
4. **Cards**:
   - `byRel`: "Ktoré z týchto filmov režíroval X?" Decoys are famous items of the same era whose relation is known and is someone else. They are spread over the cards, so not every card has the same decoys.
   - `orderByRel`: one subject's items ordered by year (a band's albums).
   - `whoRel`: "Kto režíroval film X?", one of four; decoys are directors of the same era.
   - `order` and `number`: by value (years, counts, heights).
   - `rank` and `split`: geography ("among the N highest", "in Slovakia or not").
5. **Checks**: the draft is run through the pack validator, and a card whose subject an existing pack already asks about gets an `OVERLAP` comment.

## Reading a draft

Each option has a comment: QID, `pv=` pageviews or `sl=` sitelinks, `label cs` or `FIXME label from en`, `dates A–B` when Wikidata has several dates, and the item's first source link. The card's `source` puts the non-Wikipedia page first: for `byRel` cards that is the subject's full list (ČSFD filmography, Discogs discography).

## What the writer must still do

The generator saves the searching. It does not make a card publishable:

- **Check every option against the card's non-Wikipedia source, wrong ones included.** Wikidata's cast and credit lists are incomplete, so a "wrong" film may star the actor after all. The subject's ČSFD or Discogs page is the full list. Replace the Wikidata link in `source` with the pages you opened.
- **Drop options nobody at the table would know**, even when they cleared the fame bar.
- **Rewrite the `why` lines.** The drafts only say "Film z roku 1985" or "Režíroval ho X": make them worth reading, and keep correct reasons free of the other options' names.
- **Fix the Slovak**: prompts that dodge declension (`vydal(a)`, `interpreta X`), labels marked FIXME, Czech titles where the Slovak one is better known (or the other way round).
- **Check years** marked `dates A–B` (festival vs. cinema premiere, early access vs. 1.0).
- Mind `OVERLAP`, then run the usual pipeline: Gemini Helium fact-check, `packs:check`, `node scripts/sweep-report.ts <pack>`.

## Adding a topic

Add an entry to `TOPICS` in `topics.ts`: a `body` that binds `?item` (and `?val` for a number or a year), a fame bar, the relations and external-id properties to fetch, and the cards. Known external ids are listed in `EXT` in `cards.ts`. Keep the pool narrow (fixed classes, `VALUES` of countries): WDQS stops a query after 60 s, and `P31/P279*` walks over big classes like films time out. Run the topic, read what the log says was dropped just below the bar, and tune `fame.min`.
