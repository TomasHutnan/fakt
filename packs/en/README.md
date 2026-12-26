# English packs

`packs/en/<id>.yaml` is the English version of `packs/<id>.yaml`. Slovak is the master: write and fix facts there first. A file without a Slovak original is a pack of its own (written directly in English).

These are **adaptations, not literal translations**. The facts and sources stay, the text is written so that it reads as if it had been English from the start. The format and the general rules are in [`../README.md`](../README.md).

## File

```yaml
id: svet-geografia        # same id and file name as the Slovak pack
title: World geography
description: ...
category: zemepis         # category, adult, defaultOn, warnings and license: same as the Slovak pack
lang: en
version: 1                # the English pack has its own version
omitted:                  # Slovak cards without an English version, each with the reason
  exonyma-nemecke-mesta: about Slovak names of German cities
questions:
  - id: susedia-nemecka   # same question id, so a card played in one language counts as played in the other
    basis: "1a2b3c4d"     # written by the stamp script: which Slovak text this card comes from
    adapted: "..."        # only when options, numbers or the question itself differ from the Slovak card: what and why
    type: pick
    ...
```

- Keep the **order of cards, options and items** as in the Slovak file. The check compares them line by line.
- Copy `type`, `map`, `lat`, `lon`, `country`, `answer`, `scale`, `tolerance`, `direction`, `value`, `asOf` and `source` unchanged. Rate `difficulty` again: for a player from anywhere, not for a Slovak.
- `node scripts/stamp-en.ts <id>` fills in missing `basis` lines. When the Slovak card changes later, `packs:check` warns; update the English text, then stamp that card by name: `node scripts/stamp-en.ts <id> <question-id>`.
- `npm run packs:check` fails when facts differ and warns about numbers that do not match.

## What to watch for

- **English gives the answer away.** Check every card for this. "Which waterways are man-made?" is a fair question in Slovak, but in English the answers are all "… Canal" and the wrong options "… Strait". Other traps: the English name contains the answer, one option is the only one that sounds English, an abbreviation spells itself out. Reword the question, swap options, or omit the card.
- **Rewording changes which options are true.** After rewording a prompt, go through every option again, true and false. When "Nordic cross" became "off-centre cross", Greece suddenly fitted too.
- **Slovak viewpoint.** "Our neighbour", "the same time as Slovakia", "in Slovak it is called": rewrite for a reader anywhere, or omit the card. Slovakia as one option among countries is fine.
- **Cards about the Slovak language** (names, spelling, first letters): omit, or rebuild the card if it also works in English.
- **Official English names**: films, books, institutions and places as English speakers know them (Cologne, Munich, Forbidden City), never a back-translation of the Slovak title.
- **Familiar to whom?** A decoy that every Slovak knows may mean nothing abroad. Swap it for one that a foreign player would argue about, and check it against a source.
- **New or swapped facts need a source you opened**, added to `source`. Never add a fact from memory.
- **Reasons**: one line, same content, natural English, keep the joke if it works. If it does not, drop the joke, not the fact. A correct option's reason must still not name the card's other options.

## Style

- British spelling, metric units. `1,234.5`, `12%`, `€5`, `19 June 1946`, `68 km`, `km²`.
- Sentence case in titles and options. No full stop after options, full stop after reasons.
- Plain, short sentences. Many players will not be native speakers.
- `unit` reads after the number: `124,000,000 people`. For years leave `unit` out.
