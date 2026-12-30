import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";
import { sameDeals } from "./deals";
import { atNoon } from "./ready";
import { tooWide } from "./layout";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

test.describe("postflop study", () => {
  test("navigates flop -> turn and shows the combos of a chart cell", async ({ page }) => {
    await page.goto("/study/postflop/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await expect(page.getByTestId("pf-actor")).toContainText("BB");
    // OOP checks, IP bets (first bet size), OOP calls -> a turn card is dealt
    await page.getByTestId("pf-next-1").click();
    await expect(page.getByTestId("pf-actor")).toContainText("BTN");
    await page.getByTestId("pf-next-2").first().click();
    await page.getByTestId("pf-next-1").click();
    const cards = page.getByTestId("deal-card");
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeGreaterThanOrEqual(3);
    await cards.first().click();
    await expect(page.locator(".cell")).toHaveCount(169);
    // board now has four cards
    await expect(page.getByLabel("board").first().locator("[role=img]")).toHaveCount(4);
    await page.locator('[data-cls="14"]').click();
    await expect(page.getByTestId("pf-hand-panel")).toBeVisible();
    await expect(page.getByTestId("pf-hand-panel").locator("tbody tr")).not.toHaveCount(0);
  });

  test("hand-type filter dims cells and the flop / scenario can be switched", async ({ page }) => {
    await page.goto("/study/postflop/");
    await page.getByTestId("flop-1").click();
    await expect(page.getByLabel("board").first().locator("[role=img]")).toHaveCount(3);
    await page.getByRole("button", { name: "フラッシュドロー" }).click();
    const lit = await page.locator('.cell[data-dim="false"]').count();
    expect(lit).toBeGreaterThanOrEqual(0);
    expect(lit).toBeLessThan(169);
    await page.getByRole("button", { name: "すべて", exact: true }).click();
    await expect(page.locator('.cell[data-dim="true"]')).toHaveCount(0);
    const scenarios = page.locator('[data-testid^="scenario-"]');
    if ((await scenarios.count()) > 1) {
      await scenarios.nth(1).click();
      await expect(page.locator(".cell")).toHaveCount(169);
    }
  });

  test("an equity band lights the hands in it; the EV distribution of the range (REFACTOR_PLAN 5-10)", async ({ page }) => {
    await page.goto("/study/postflop/#s=srp-btn-bb&p=As7d2c@root");
    await expect(page.locator(".cell")).toHaveCount(169);
    await expect(page.getByTestId("pf-actor")).toContainText("BB");
    const lit = page.locator('.cell[data-dim="false"]');
    // A7s on A 7 2 (two pair): in the top band, not in the bottom one
    await page.getByTestId("eq-band-3").click();
    await expect(page.getByTestId("eq-band-3")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("eq-band-3")).toHaveText("75〜100%");
    await expect(page.locator('.cell[data-cls="7"]')).toHaveAttribute("data-dim", "false");
    const top = await lit.count();
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(169);
    await page.getByTestId("eq-band-0").click();
    await expect(page.getByTestId("eq-band-3")).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator('.cell[data-cls="7"]')).toHaveAttribute("data-dim", "true");
    const bottom = await lit.count();
    expect(bottom).toBeGreaterThan(0);
    // with a hand type too: both must hold, so no more cells than the band alone
    await page.getByRole("button", { name: "フラッシュドロー" }).click();
    await expect(page.getByRole("button", { name: "フラッシュドロー" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => lit.count()).toBeLessThanOrEqual(bottom);
    await page.getByRole("button", { name: "すべて", exact: true }).click();
    await expect.poll(() => lit.count()).toBe(bottom);
    // pressed again: no band
    await page.getByTestId("eq-band-0").click();
    await expect(page.locator('.cell[data-dim="true"]')).toHaveCount(0);

    const ev = page.getByTestId("ev-dist");
    await expect(ev).toBeVisible();
    await expect(ev.getByRole("img", { name: "EVの分布" })).toBeVisible();
    // one curve, from the lowest EV to the highest
    await expect(ev.locator("path")).toHaveCount(1);
    await expect(page.getByTestId("ev-mean")).toHaveText(/^-?\d+(\.\d+)?bb$/);
    const w = await tooWide(page);
    expect(w).toBeLessThanOrEqual(0);
  });

  test("'practise this flop' opens the drill pre-filled with the flop", async ({ page }) => {
    await page.goto("/study/postflop/#s=srp-btn-bb&f=2&n=0");
    await page.getByTestId("practice-this-flop").click();
    await expect(page).toHaveURL(/practice\/#mode=postSpot&scenario=srp-btn-bb&flop=2/);
    await expect(page.getByTestId("mode-postSpot")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/フロップ: /)).toBeVisible();
    await page.getByTestId("start-practice").click();
    await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
    // the board of the drill is the chosen flop (Q♠ J♦ 6♠)
    await expect(page.getByTestId("post-table")).toContainText("Q");
  });

  test("deep link restores scenario, flop and node", async ({ page }) => {
    // each address is opened from another page: the screen reads its address once, when it loads
    const open = async (hash: string) => {
      await page.goto("/study/saved/");
      await page.goto(`/study/postflop/${hash}`);
    };
    // the flop by its board (flop 2 = "Qs Jd 6s"), the node by its line: BB checks, BTN to act
    await open("#s=srp-btn-bb&p=QsJd6s@X");
    await expect(page.getByTestId("flop-2")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("pf-actor")).toContainText("BTN", { timeout: 20_000 });
    // a line today's data does not have opens the root of its flop instead of failing …
    await open("#s=srp-btn-bb&p=QsJd6s@X-B999");
    await expect(page.getByTestId("flop-2")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("pf-actor")).toContainText("BB", { timeout: 20_000 });
    // … and a flop it does not have opens the first flop
    await open("#s=srp-btn-bb&p=AsAhAd@root");
    await expect(page.getByTestId("flop-0")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("pf-actor")).toContainText("BB", { timeout: 20_000 });
  });

  test("a line's probability is the one on its own board: a dealt card does not make it 1/49", async ({ page }) => {
    const percent = async (e: Locator) => Number((await e.textContent())!.match(/([\d.]+)%$/)![1]);
    const reach = page.getByTestId("pf-reach");
    await page.goto("/study/postflop/#s=srp-btn-bb&p=As7d2c@X");
    await expect(page.getByTestId("pf-actor")).toContainText("BTN", { timeout: 20_000 });
    // BTN bets small, BB calls, a turn card
    const small = page.getByTestId("pf-next-2").first();
    const bet = ((await percent(reach)) * (await percent(small))) / 100;
    await small.click();
    await expect(page.getByTestId("pf-actor")).toContainText("BB");
    expect(await percent(reach)).toBeCloseTo(bet, -0.5);
    const called = ((await percent(reach)) * (await percent(page.getByTestId("pf-next-1")))) / 100;
    expect(called).toBeGreaterThan(20);
    await page.getByTestId("pf-next-1").click();
    await page.locator('[data-testid="deal-card"]:not([disabled])').nth(20).click();
    await expect(page.getByTestId("pf-actor")).toContainText("BB");
    // (a card takes hands away from both players, so not the very same number)
    const turn = await percent(reach);
    expect(turn / called).toBeGreaterThan(0.8);
    expect(turn / called).toBeLessThan(1.2);
  });

  test("the chosen flop is in view in the row of flops", async ({ page }) => {
    // the last flop of the first 21 ("Ac Kd 4h") is far outside the row's start; the page itself must not move
    await page.goto("/study/postflop/#s=srp-btn-bb&p=AcKd4h@root");
    const chosen = page.getByTestId("flop-20");
    await expect(chosen).toHaveAttribute("aria-selected", "true");
    await expect(chosen).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    // a flop cut off by the row's edge comes into view when it is chosen, and one in view stays where it is
    const x = async (id: string) => Math.round((await page.getByTestId(id).boundingBox())!.x);
    const row = page.getByRole("listbox");
    await row.evaluate((e) => {
      e.scrollLeft += e.querySelector('[data-testid="flop-5"]')!.getBoundingClientRect().left - e.getBoundingClientRect().left + 30;
    });
    await expect(page.getByTestId("flop-5")).not.toBeInViewport({ ratio: 1 });
    // (not click(), which scrolls the row itself)
    await page.getByTestId("flop-5").dispatchEvent("click");
    await expect(page.getByTestId("flop-5")).toBeInViewport({ ratio: 1 });
    const before = await x("flop-5");
    await page.getByTestId("flop-6").dispatchEvent("click");
    await expect(page.getByTestId("flop-6")).toBeInViewport({ ratio: 1 });
    expect(await x("flop-5")).toBe(before);
  });

  test("the flops can be narrowed to a kind of board; the chosen flop is always one of those shown", async ({ page }) => {
    await page.goto("/study/postflop/");
    const kind = page.getByTestId("study-board");
    const flops = page.getByRole("listbox").getByRole("option");
    const all = await flops.count();
    await expect(kind.locator("option").first()).toHaveText(`すべてのフロップ（${all}種）`);
    // "As 7d 2c" (flop 0) is a rainbow board: it stays chosen, at the place it was opened
    await page.getByTestId("pf-next-1").click();
    await expect(page.getByTestId("pf-actor")).toContainText("BTN");
    await kind.selectOption("suit.rainbow");
    const rainbow = await flops.count();
    expect(rainbow).toBeGreaterThan(1);
    expect(rainbow).toBeLessThan(all);
    await expect(kind.locator("option:checked")).toHaveText(`レインボー（${rainbow}種）`);
    await expect(page.getByTestId("flop-0")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("pf-actor")).toContainText("BTN");
    // it is not a monotone board: the first monotone flop opens, from its start
    await kind.selectOption("suit.monotone");
    await expect(page.getByTestId("flop-0")).toHaveCount(0);
    await expect(flops.first()).toHaveAttribute("aria-selected", "true");
    // (in view in its row: the page itself may have been scrolled to the buttons)
    await page.getByRole("listbox").scrollIntoViewIfNeeded();
    await expect(flops.first()).toBeInViewport({ ratio: 1 });
    const suits = await flops.evaluateAll((els) => els.map((e) => new Set([...e.querySelectorAll("[data-suit]")].map((x) => x.getAttribute("data-suit"))).size));
    expect(suits.every((n) => n === 1)).toBe(true);
    await expect(page.getByTestId("pf-actor")).toContainText("BB");
    // back to every flop: the chosen one stays, in view in the longer row
    const chosen = await flops.first().getAttribute("data-testid");
    await kind.selectOption("");
    await expect(flops).toHaveCount(all);
    await expect(page.getByTestId(chosen!)).toHaveAttribute("aria-selected", "true");
    await page.getByRole("listbox").scrollIntoViewIfNeeded();
    await expect(page.getByTestId(chosen!)).toBeInViewport({ ratio: 1 });
  });

  test("every shipped scenario opens on its flop with its own player to act (REFACTOR_PLAN 3-5)", async ({ page }) => {
    test.setTimeout(240_000);
    const index = JSON.parse(readFileSync(path.resolve(__dirname, "../public/postflop/index.json"), "utf8")) as { flops: string[]; scenarios: { id: string; oop: string }[] };
    expect(index.scenarios).toHaveLength(12);
    const board = index.flops[0].replace(/ /g, "");
    for (const sc of index.scenarios) {
      await page.goto("/study/saved/");
      await page.goto(`/study/postflop/#s=${sc.id}&p=${board}@root`);
      await expect(page.getByTestId(`scenario-${sc.id}`), sc.id).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("flop-0"), sc.id).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId("pf-actor"), sc.id).toContainText(sc.oop, { timeout: 20_000 });
      await expect(page.locator(".cell"), sc.id).toHaveCount(169);
    }
  });

  test("scenarios are chosen in two steps, and the chosen one is always on screen", async ({ page }) => {
    // opened by its address, a 3-bet pot shows its group and its button
    await page.goto("/study/saved/");
    await page.goto("/study/postflop/#s=3bp-btn-bb&p=QsJd6s@root");
    await expect(page.getByTestId("group-scenario-100-2")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("scenario-3bp-btn-bb")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("scenario-3bp-btn-bb")).toBeInViewport();
    await expect(page.getByTestId("scenario-3bp-btn-bb")).toHaveText("BTN vs BB");
    // the single raised pots: the group opens on its first scenario
    await page.getByTestId("group-scenario-100-1").click();
    await expect(page.getByTestId("scenario-srp-btn-bb")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("scenario-3bp-btn-bb")).toHaveCount(0);
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("scenario-srp-co-bb").click();
    await expect(page.getByTestId("scenario-srp-co-bb")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("pf-actor")).toContainText("BB", { timeout: 20_000 });
    // the same picker on the practice setup
    await page.goto("/practice/");
    await page.getByTestId("mode-post").click();
    await page.getByTestId("group-pscenario-100-2").click();
    await expect(page.getByTestId("pscenario-3bp-btn-bb")).toHaveAttribute("aria-pressed", "true");
  });

  test("an address written before position keys (flop and node numbers) is still read, and rewritten with the key", async ({ page }) => {
    await page.goto("/study/postflop/#s=srp-btn-bb&f=2&n=0");
    await expect(page.getByTestId("flop-2")).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/\/study\/postflop\/#s=srp-btn-bb&p=QsJd6s@root$/, { timeout: 20_000 });
  });
});

test.describe("aggregate report", () => {
  test("groups the solved flops by texture and links back to the study", async ({ page }) => {
    await page.goto("/study/report/");
    const bars = page.getByTestId("rep-bars").locator("li");
    await expect(bars.first()).toBeVisible();
    const before = await bars.count();
    await page.getByRole("button", { name: "スート", exact: true }).click();
    await expect(page.getByTestId("rep-bars").locator("li").first()).toContainText(/レインボー|ツートーン|モノトーン/);
    await page.getByRole("button", { name: "つながり", exact: true }).click();
    expect(before).toBeGreaterThan(1);
    const rows = page.getByTestId("rep-table").locator("tbody tr");
    expect(await rows.count()).toBeGreaterThanOrEqual(8);
    await rows.first().getByRole("link").click();
    await expect(page).toHaveURL(/study\/postflop\/#s=/);
    await expect(page.locator(".cell")).toHaveCount(169);
  });

  test("narrows to a combination of textures and shows the frequency of each bet size (REFACTOR_PLAN 5-9)", async ({ page }) => {
    await page.goto("/study/report/");
    const rows = page.getByTestId("rep-table").locator("tbody tr");
    // wait for the flops to load before counting the rows (the table can be empty for a moment)
    const count = page.getByTestId("rep-filter-count");
    await expect(count).toHaveText(/^[1-9]\d* \/ [1-9]\d* 種のフロップ$/);
    const total = Number((await count.textContent())!.split(" ")[0]);
    await expect(rows).toHaveCount(total);
    await expect(count).toHaveText(`${total} / ${total} 種のフロップ`);
    // paired and rainbow
    await page.getByTestId("rep-filter-paired").selectOption("yes");
    await page.getByTestId("rep-filter-suit").selectOption("rainbow");
    await expect(page.getByTestId("rep-filter-count")).toHaveText(`3 / ${total} 種のフロップ`);
    await expect(rows).toHaveCount(3);
    await expect(page.getByTestId("rep-table").locator('[aria-label="Ks Kd 5c"]')).toHaveCount(1);
    // the bars hold only the kept flops: grouped by suit, one bar of three
    await page.getByRole("button", { name: "スート", exact: true }).click();
    await expect(page.getByTestId("rep-bars").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("rep-bars").locator("li")).toContainText(/レインボー\s*\(3\)/);

    // the bet sizes the scenario was solved with, as a share of the pot (now a third and three quarters of 5.5bb)
    const oopSizes = page.locator('[data-testid^="rep-metric-oop@"]');
    const ipSizes = page.locator('[data-testid^="rep-metric-ip@"]');
    expect(await oopSizes.count()).toBeGreaterThanOrEqual(2);
    expect(await ipSizes.count()).toBeGreaterThanOrEqual(2);
    // the buttons by side, short; the full name above the bars, the short one in the table
    await expect(page.getByRole("group", { name: "OOP", exact: true }).locator('[data-testid^="rep-metric-oop@"]')).toHaveCount(await oopSizes.count());
    await expect(oopSizes.first()).toHaveText(/^\d+%ベット$/);
    const label = (await oopSizes.first().textContent())!;
    await oopSizes.first().click();
    await expect(oopSizes.first()).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("rep-metric-name")).toHaveText(`OOPのベット頻度（${label.replace("ベット", "")}ポット）`);
    await expect(page.getByTestId("rep-table").locator("thead")).toContainText(`OOP ${label}`);
    await expect(rows.first().locator("td").first()).toHaveText(/^\d+%$/);
    await ipSizes.last().click();
    await expect(page.getByTestId("rep-metric-name")).toHaveText(/^IPのベット頻度（\d+%ポット、OOPチェック後）$/);
    await page.getByTestId("rep-metric-eqOop").click();
    await expect(page.getByTestId("rep-metric-name")).toHaveText("OOPのレンジ・エクイティ");
    await expect(page.getByTestId("rep-table").locator("thead")).toContainText("OOP エクイティ");

    // a combination no solved flop has, then back to every flop
    await page.getByTestId("rep-filter-suit").selectOption("monotone");
    await expect(page.getByTestId("rep-none")).toBeVisible();
    await expect(rows).toHaveCount(0);
    await page.getByTestId("rep-filter-clear").click();
    await expect(rows).toHaveCount(total);
    await expect(page.getByTestId("rep-filter-clear")).toHaveCount(0);
    const w = await tooWide(page);
    expect(w).toBeLessThanOrEqual(0);
  });
});

test.describe("postflop practice", () => {
  test("spot drill: pick a postflop spot, answer and see the EV loss", async ({ page }) => {
    await atNoon(page);
    await page.goto("/practice/");
    await page.getByTestId("mode-postSpot").click();
    await page.getByTestId("start-practice").click();
    await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("post-table")).toBeVisible();
    await page.locator('[data-testid^="action-"]').first().click();
    await expect(page.getByTestId("result")).toBeVisible();
    await expect(page.getByTestId("ev-loss")).toHaveText(/^(0\.00|−\d+\.\d\d)$/);
    await page.getByTestId("next-hand").click();
    await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
    // the postflop attempts show up in the stats heat-map column
    await page.goto("/stats/");
    await expect(page.getByTestId("today-count")).toHaveText("1");
  });

  test("the time limit checks where a check is free, and says so", async ({ page }) => {
    await sameDeals(page);
    await page.goto("/practice/#mode=postSpot&scenario=srp-btn-bb&flop=0");
    await page.getByTestId("timer-5").click();
    await page.getByTestId("start-practice").click();
    const result = page.getByTestId("result");
    await expect(result).toBeVisible({ timeout: 25_000 });
    await expect(result).toContainText("あなたの選択: チェック"); // (no bet to fold to)
    await expect(result).toContainText("時間切れ（自動でチェック）");
  });

  test("spot practice on the turn and the river: what was done on the streets before stays on the screen", async ({ page }) => {
    await sameDeals(page);
    await page.emulateMedia({ reducedMotion: "reduce" }); // (nothing of the line is played then: it was not to be seen at all)
    await page.goto("/practice/#mode=postSpot&scenario=3bp-btn-bb&flop=2"); // (a flop both ways: bet and checked through)
    await page.getByTestId("street-0").click(); // the turn and the river
    await page.getByTestId("start-practice").click();
    const line = page.getByTestId("line-so-far");
    const seen = new Set<string>();
    for (let i = 0; i < 40 && seen.size < 4; i++) {
      await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
      const cards = await page.getByTestId("post-table").getByLabel("board").locator("> *").count();
      // one part per street that is over: both checked, or who bet and what came of it
      const move = "(両者チェック|(BB|BTN) ベット \\d+%( → (BB|BTN) (レイズ \\d+%|オールイン))? → コール)";
      await expect(line).toHaveText(new RegExp(`^フロップ ${move}${cards === 5 ? ` ターン ${move}` : ""}$`));
      const text = await line.innerText();
      seen.add(`${cards} cards`).add(text.includes("ベット") ? "a bet" : "checks only");
      // and it is still there next to the answer
      await page.locator('[data-testid^="action-"]').first().click();
      await expect(page.getByTestId("result")).toBeVisible();
      await expect(line).toHaveText(text);
      await page.getByTestId("next-hand").click();
    }
    expect([...seen].sort()).toEqual(["4 cards", "5 cards", "a bet", "checks only"]);
  });

  test("play-through: the opponent acts and the hero decides street by street", async ({ page }) => {
    await page.goto("/practice/");
    await page.getByTestId("mode-post").click();
    await page.getByTestId("hero-oop").click();
    await page.getByTestId("start-practice").click();
    for (let i = 0; i < 4; i++) {
      await expect(page.locator('[data-testid^="action-"], [data-testid="hand-end"]').first()).toBeVisible({ timeout: 25_000 });
      if (await page.getByTestId("hand-end").isVisible()) {
        await page.getByTestId("hand-end").getByRole("button").click();
        continue;
      }
      // check/call (keeps the hand going)
      const call = page.getByTestId("action-1");
      await ((await call.count()) ? call.first() : page.locator('[data-testid^="action-"]').first()).click();
      await expect(page.getByTestId("result")).toBeVisible();
      await page.getByTestId("next-hand").click();
    }
    await expect(page.getByTestId("hands-count")).toContainText(/[1-9]/);
  });

  test("play-through: after an answer the hand goes on from the same table, not from the flop", async ({ page }) => {
    await sameDeals(page);
    await page.goto("/practice/");
    await page.getByTestId("mode-post").click();
    await page.getByTestId("hero-oop").click();
    await page.getByTestId("start-practice").click();
    // every number of cards the table has shown
    await page.evaluate(() => {
      const seen: number[] = [];
      Object.assign(window, { seen });
      new MutationObserver(() => {
        const n = document.querySelector('[data-testid="post-table"] [aria-label="board"]')?.children.length;
        if (n && n !== seen.at(-1)) seen.push(n);
      }).observe(document.body, { subtree: true, childList: true });
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: number[] }).seen.splice(0));
    let late = 0; // answers on the turn and later after which the hand went on
    for (let i = 0; i < 40 && late < 3; i++) {
      const answer = page.locator('[data-testid^="action-"]').first();
      const end = page.getByTestId("hand-end");
      await expect(answer.or(end)).toBeVisible({ timeout: 25_000 });
      if (await end.isVisible()) {
        await end.getByRole("button").click();
        continue;
      }
      const cards = await page.getByTestId("post-table").getByLabel("board").locator("> *").count();
      await answer.click(); // check, or fold
      const next = page.getByTestId("next-hand");
      const goesOn = (await next.innerText()) === "次へ";
      await seen();
      await next.click();
      if (!goesOn) continue;
      await expect(answer.or(end)).toBeVisible({ timeout: 25_000 });
      expect(Math.min(cards, ...(await seen())), `a hand that goes on with ${cards} cards`).toBe(cards);
      if (cards > 3) late++;
    }
    expect(late).toBe(3);
  });

  test("a preflop play-through that reaches a BTN-vs-BB flop continues with the same hand on the flop", async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto("/practice/");
    await page.getByTestId("mode-hand").click();
    await page.getByTestId("seat-BB").click();
    await page.getByTestId("start-practice").click();
    let linked = false;
    for (let i = 0; i < 30 && !linked; i++) {
      await expect(page.locator('[data-testid^="action-"], [data-testid="hand-end"]').first()).toBeVisible({ timeout: 25_000 });
      if (await page.getByTestId("hand-end").isVisible()) {
        await page.getByTestId("hand-end-next").click();
        continue;
      }
      // call whenever there is something to call, otherwise check (this closes the action heads-up)
      const call = page.getByTestId("action-1");
      await ((await call.count()) ? call.first() : page.locator('[data-testid^="action-"]').first()).click();
      await expect(page.getByTestId("result")).toBeVisible();
      linked = (await page.getByTestId("next-hand").innerText()).includes("フロップへ");
      if (!linked) await page.getByTestId("next-hand").click();
    }
    expect(linked, "no BTN-vs-BB single raised pot within 30 hands").toBe(true);
    await page.getByTestId("next-hand").click();
    // now on the flop: a board of three cards and the hero's own seat is the big blind (out of position)
    await expect(page.getByTestId("post-table")).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("post-table").getByText("BB", { exact: true }).first()).toBeVisible();
    await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
  });

  test("with the sizes grouped, a spot never asks two bet sizes (REFACTOR_PLAN 5-2)", async ({ page }) => {
    await page.goto("/practice/");
    await page.getByTestId("mode-postSpot").click();
    await page.getByTestId("toggle-grouped").click();
    await page.getByTestId("start-practice").click();
    const bar = page.getByRole("group", { name: "Actions" });
    for (let i = 0; i < 4; i++) {
      await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
      // one bet (raise) at most: no second size, and an all-in only where it is the only bet
      await expect(bar.getByTestId("action-2-1")).toHaveCount(0);
      if (await bar.getByTestId("action-2").count()) await expect(bar.getByTestId("action-3")).toHaveCount(0);
      await page.locator('[data-testid^="action-"]').last().click();
      await expect(page.getByTestId("result")).toBeVisible();
      await page.getByTestId("next-hand").click();
    }
  });

  test("the RNG mode works for postflop spots", async ({ page }) => {
    await page.goto("/practice/");
    await page.getByTestId("mode-postSpot").click();
    await page.getByTestId("toggle-rng").click();
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("rng-panel")).toBeVisible({ timeout: 25_000 });
  });
});
