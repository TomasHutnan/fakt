// Plays full games through the real UI. Usage: node scripts/e2e.ts [baseUrl] [scenario]
// A scenario name (e.g. english, review, mix/2) runs just that one.
// Needs a running server (npm run build && npx vite preview).
import { chromium, type Page } from "playwright";
import { allBut } from "../src/engine/game.ts";
import { en } from "../src/ui/en.ts";
import { sk, type Texts } from "../src/ui/sk.ts";

const base = process.argv[2] ?? "http://localhost:4173/";
const browser = await chromium.launch();
const only = process.argv[3];
const errors: string[] = [];
let chainCards = 0;
let betRounds = 0;
let mapPins = 0;
let countries = 0;
let reportLinks = 0;
let packPicks = 0;
let socialLines = 0;
/** Form responses the app tried to send; intercepted, never reach Google. */
const posts: URLSearchParams[] = [];

/** The browser language decides which UI language a new visitor gets. */
async function newPage(locale = "sk-SK"): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale });
  page.setDefaultTimeout(8000);
  await page.route("https://docs.google.com/forms/**", (route) => {
    posts.push(new URLSearchParams(route.request().postData() ?? ""));
    return route.fulfill({ status: 200, body: "" });
  });
  return page;
}

async function playGame(page: Page, mode: "picks" | "mix", players: string[], revealEach: boolean, t: Texts = sk) {
  await page.goto(base);
  await page.evaluate(() => localStorage.clear());
  await page.goto(base);
  if (!revealEach) {
    await page.getByRole("button", { name: t.settings }).click();
    await page.getByRole("button", { name: t.revealEachOff }).click();
    await page.locator(".topbar .btn").first().click();
  }
  await page.getByRole("button", { name: t.newGame }).click();
  // Set players
  const inputs = page.locator(".player-row input");
  while ((await inputs.count()) > players.length) await page.locator(".player-row .btn--icon").last().click();
  while ((await inputs.count()) < players.length) await page.getByRole("button", { name: t.addPlayer }).click();
  for (let i = 0; i < players.length; i++) await inputs.nth(i).fill(players[i]);
  // All question types are on at first; "picks" leaves only the pick cards.
  if (mode === "picks") for (const f of allBut("pick")) await page.locator("#formats").getByRole("button", { name: t.formatNames[f], exact: true }).click();
  await page.getByRole("button", { name: t.rounds(5) }).click();
  await page.getByRole("button", { name: t.start }).click();
  // Fail at once when the game cannot start (no questions), not after 400 idle steps.
  await page.locator(".screen--setup .error").waitFor({ timeout: 300 }).then(
    async () => { throw new Error(`${mode}: ${await page.locator(".screen--setup .error").textContent()}`); },
    () => {},
  );

  // Set when the player leaves a scrolled-down screen: the next screen must start at the top.
  let expectTop = false;
  for (let step = 0; step < 400; step++) {
    if (expectTop) {
      expectTop = false;
      const y = await page.evaluate(() => window.scrollY);
      if (y !== 0) errors.push(`new screen opened scrolled down (scrollY ${y})`);
    }
    if (await page.locator(".screen--over").count()) return;
    // Last place picks the pack (every 3rd round with 2+ players).
    if (await page.locator(".q--packpick").count()) {
      packPicks++;
      await page.locator(".q--packpick button.opt").last().click();
      continue;
    }
    if (await page.locator(".handover").count()) {
      await page.locator(".handover").click();
      continue;
    }
    if (await page.locator(".turnend").count()) {
      const report = page.locator(".q__source .link-btn", { hasText: t.reportCard });
      // Once per game: open the report panel and send a report (the form post is intercepted).
      if (!reportLinks && (await report.count())) {
        await report.click();
        await page.locator(".report .segmented__opt", { hasText: t.problems.boring }).click();
        await page.locator(".report__comment").fill("test");
        await page.locator(".report .btn--primary").click();
        await page.locator(".report--sent").waitFor({ timeout: 3000 });
        await page.locator(".report--sent .btn").click();
        reportLinks++;
      }
      if (await report.count()) {
        const below = await page.evaluate(() => document.querySelector(".q__source")!.getBoundingClientRect().top >= document.querySelector(".turnend .btn--primary")!.getBoundingClientRect().bottom);
        if (!below) errors.push("the sources are not below the continue button");
      }
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      expectTop = await page.evaluate(() => window.scrollY > 0);
      await page.locator(".turnend .btn--primary").click();
      continue;
    }
    if (await page.locator(".q--reveal").count()) {
      socialLines += await page.locator(".social__line").count();
      await page.locator(".q--reveal .actions .btn--primary").click();
      continue;
    }
    // Guess and bet: everyone bets in turn, then the answer can be shown.
    if (await page.locator(".q--bet").count()) {
      betRounds++;
      const show = page.locator(".q--bet .actions .btn--primary");
      if (await show.isEnabled()) errors.push("the answer can be shown before anyone has bet");
      const tiles = page.locator(".q--bet button.bets__tile");
      for (let i = 0; i < players.length; i++) {
        await tiles.nth(Math.floor(Math.random() * (await tiles.count()))).click();
        await page.waitForTimeout(360); // the guard against double taps
      }
      if ((await page.locator(".q--bet .chip").count()) !== players.length) errors.push("not every bet is on the table");
      await show.click();
      if ((await page.locator(".q--reveal .bets .chip").count()) !== players.length) errors.push("the bets are not shown with the answer");
      continue;
    }
    const pick = page.locator(".q--pick .options button.opt:not([disabled])");
    if (await page.locator(".q--pick").count()) {
      // Reasons wait for the end of the turn: one could give away other correct options.
      if (await page.locator(".q--pick .opt__why").count()) errors.push("a reason is shown during a pick turn");
      const bank = page.locator(".q--pick .actions .btn--primary");
      if ((await bank.count()) && (await bank.isEnabled()) && Math.random() < 0.4) await bank.click();
      else await pick.nth(Math.floor(Math.random() * (await pick.count()))).click();
      continue;
    }
    if (await page.locator(".q--chain").count()) {
      chainCards++;
      const bank = page.locator(".q--chain .btn--primary:not([disabled])");
      if ((await bank.count()) && Math.random() < 0.2) await bank.click();
      else await page.locator(".options--pair .opt:not([disabled])").nth(Math.random() < 0.5 ? 0 : 1).click();
      continue;
    }
    if (await page.locator(".q--country").count()) {
      countries++;
      const submit = page.locator(".q--country .actions .btn--primary:not([disabled])");
      const box = (await page.locator(".map__frame").boundingBox())!;
      // Taps on open sea choose nothing.
      while (!(await submit.count())) await page.mouse.click(box.x + box.width * (0.1 + Math.random() * 0.8), box.y + box.height * (0.1 + Math.random() * 0.7));
      if ((await page.locator(".map__pick").count()) !== 1) errors.push("the chosen country is not highlighted");
      await submit.click();
      continue;
    }
    if (await page.locator(".q--map").count()) {
      mapPins++;
      if (Math.random() < 0.3) await page.locator(".map__zoom").click();
      const box = (await page.locator(".map__frame").boundingBox())!;
      await page.mouse.click(box.x + box.width * (0.1 + Math.random() * 0.7), box.y + box.height * (0.1 + Math.random() * 0.6));
      await page.locator(".q--map .actions .btn--primary:not([disabled])").click();
      continue;
    }
    if (await page.locator(".q--order:not(.q--reveal) .order-item--draggable").count()) {
      if (Math.random() < 0.5) await arrowSecondUp(page);
      else await dragFirstToLast(page);
      await page.locator(".q--order .actions .btn--primary").click();
      continue;
    }
    if (await page.locator(".q--number").count()) {
      await page.locator("#number-guess").fill(String(Math.round(Math.random() * 3000)));
      await page.locator(".q--number .actions .btn--primary").click();
      continue;
    }
    if (await page.locator(".q--choice").count()) {
      const opts = page.locator(".q--choice .options button.opt");
      await opts.nth(Math.floor(Math.random() * (await opts.count()))).click();
      continue;
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`${mode}: game did not finish`);
}

// Drags the first row below the last one and checks it moved.
/** Moves the second row up with the keyboard and checks that it is first now. */
async function arrowSecondUp(page: Page) {
  const texts = page.locator(".order-item--draggable .order-item__text");
  const second = (await texts.nth(1).textContent()) ?? "";
  await page.locator(".order-item--draggable").nth(1).press("ArrowUp");
  const first = (await texts.first().textContent()) ?? "";
  if (first !== second) errors.push(`arrow key did not move "${second}" up (first is "${first}")`);
}
async function dragFirstToLast(page: Page) {
  const items = page.locator(".order-item--draggable");
  const first = (await items.first().locator(".order-item__text").textContent()) ?? "";
  const a = (await items.first().locator(".order-item__text").boundingBox())!;
  const b = (await items.last().boundingBox())!;
  await page.mouse.move(a.x + 5, a.y + a.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(a.x + 5, a.y + ((b.y + b.height + 4 - a.y) * i) / 10);
  await page.mouse.up();
  const last = (await items.last().locator(".order-item__text").textContent()) ?? "";
  if (last !== first) errors.push(`drag did not move "${first}" to the end (last is "${last}")`);
}

/** Independent scenarios, each on its own page; four run at a time. */
const scenarios: { name: string; run: () => Promise<void> }[] = (
  [
    ["picks", ["Ana", "Bo", "Cyril"], true],
    ["mix", ["Ana", "Bo"], true],
    ["mix", ["Ana", "Bo", "Cyril"], false],
    ["mix", ["Sólo"], true],
    ["mix", ["Sólo"], false],
    ["picks", ["Sólo"], true],
  ] as const
).map(([mode, players, revealEach]) => ({
  name: `${mode}/${players.length}`,
  run: async () => {
    const page = await newPage();
    page.on("pageerror", (e) => errors.push(`${mode}/${players.length}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`${mode}/${players.length} console: ${m.text()}`));
    await playGame(page, mode, [...players], revealEach);
    const title = await page.locator(".over__title").textContent();
    if (players.length > 1 && !(await page.locator(".title-row").count())) errors.push(`${mode}/${players.length}: no titles at the end`);
    console.log(`✓ ${mode} with ${players.length} player(s), answers ${revealEach ? "per turn" : "after round"}: ${title}`);
    await page.close();
  },
}));
// Game over: rate a card, then quick start from Home with the same players.
scenarios.push({
  name: "review",
  run: async () => {
    const page = await newPage();
    page.on("pageerror", (e) => errors.push(`review: ${e.message}`));
    await playGame(page, "picks", ["Ana", "Bo"], true);
    await page.locator(".review__btn").first().click();
    // Leaving the screen sends the rating right away instead of after the delay.
    await page.getByRole("button", { name: "Domov" }).click();
    await page.waitForTimeout(300);
    const rating = posts.find((b) => b.get("entry.295936394") === "👍");
    if (!rating?.get("entry.395949983")) errors.push(`rating not sent: ${posts.map(String).join(" | ")}`);
    const report = posts.find((b) => b.get("entry.1415300164") === "Nuda");
    if (report?.get("entry.1837133220") !== "test" || !report.get("entry.265971660")) errors.push(`report not sent: ${posts.map(String).join(" | ")}`);
    await page.getByRole("button", { name: /Rýchla hra/ }).click();
    if (!(await page.locator(".handover").count())) errors.push("quick start did not start a game");
    const round = (await page.locator(".handover__round").textContent()) ?? "";
    if (!round.includes("/ 5")) errors.push(`quick start round label: ${round}`);
    console.log("✓ rating and report sent, quick start");
    await page.close();
  },
});
// English: a visitor with an English browser, then the language switch.
scenarios.push({
  name: "english",
  run: async () => {
    const page = await newPage("en-GB");
    page.on("pageerror", (e) => errors.push(`english: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`english console: ${m.text()}`));
    await playGame(page, "mix", ["Ana", "Bo"], true, en);
    const htmlLang = await page.evaluate(() => document.documentElement.lang);
    if (htmlLang !== "en") errors.push(`html lang is ${htmlLang}`);
    await page.getByRole("button", { name: en.home, exact: true }).click();
    // Slovak-only packs are listed last and are off.
    await page.getByRole("button", { name: en.packs }).click();
    const foreign = page.locator(".pack-group").last();
    if (!(await foreign.textContent())?.includes(en.groupForeign)) errors.push("no section for Slovak-only packs");
    await foreign.locator(".pack-group__head").click();
    if (await foreign.locator("input:checked").count()) errors.push("a Slovak-only pack is on for English players");
    await page.getByRole("button", { name: en.allOn }).click();
    if (await foreign.locator("input:checked").count()) errors.push("“Turn all on” switched on Slovak-only packs");
    // An English pack turned off stays off in Slovak on the first visit there.
    const own = page.locator(".pack-group").first();
    await own.locator(".pack-group__head").click();
    const box = own.locator("input.toggle").first();
    const id = await box.getAttribute("id");
    await box.uncheck();
    await page.locator(".topbar .btn").first().click();
    await page.getByRole("button", { name: "Slovenčina" }).click();
    await page.getByRole("button", { name: sk.newGame }).waitFor();
    await page.getByRole("button", { name: sk.packs }).click();
    const closed = page.locator(".pack-group__head[aria-expanded=false]");
    while (await closed.count()) await closed.first().click();
    if (await page.locator(`#${id}`).isChecked()) errors.push(`${id} was turned off in English but is on in Slovak`);
    const on = await page.locator("input.toggle:checked").count();
    if (on < 20) errors.push(`only ${on} packs on after switching to Slovak`);
    await page.reload();
    await page.getByRole("button", { name: sk.newGame }).waitFor();
    console.log(`✓ English game, switch to Slovak (${on} packs on)`);
    await page.close();
  },
});
const queue = scenarios.filter((s) => !only || s.name === only);
if (!queue.length) errors.push(`no scenario ${only}: ${scenarios.map((s) => s.name).join(", ")}`);
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try {
        await s.run();
      } catch (e) {
        errors.push(`${s.name}: ${(e as Error).message.split("\n").slice(0, 3).join(" ")}`);
      }
    }
  }),
);
// Cards are drawn at random and some runs meet no higher-or-lower card or no bets: play short games until both come.
for (let batch = 0; !only && !(chainCards && betRounds) && !errors.length && batch < 4; batch++) {
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      const page = await newPage();
      page.on("pageerror", (e) => errors.push(`extra mix: ${e.message}`));
      try {
        await playGame(page, "mix", ["Ana", "Bo", "Cyril"], true);
      } catch (e) {
        errors.push(`extra mix: ${(e as Error).message.split("\n").slice(0, 3).join(" ")}`);
      }
      await page.close();
    }),
  );
}
await browser.close();
console.log(`chain cards seen: ${chainCards}, bet rounds: ${betRounds}, map pins: ${mapPins}, countries: ${countries}, reports sent: ${reportLinks}, pack picks: ${packPicks}, social lines: ${socialLines}`);
if (!only && !chainCards) errors.push("no higher-or-lower card seen");
if (!only && !betRounds) errors.push("no guess-and-bet round seen");
if (!only && !packPicks) errors.push("no pack pick seen");
if (!only && !socialLines) errors.push("no social line seen");
if (!only && !reportLinks) errors.push("no report sent");
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
