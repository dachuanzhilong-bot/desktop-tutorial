import { expect, test } from "@playwright/test";
import { exceptionsOf } from "./network";

// REFACTOR_PLAN 3-6: heads-up and 9-seat tables next to the 6-seat one. The table picker sits above the depth picker on Study and
// Practice; an address or a record of the 6-seat table keeps opening the 6-seat table.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

test.describe("table sizes", () => {
  test("Study switches to the 9-seat table and back, and its addresses name the table", async ({ page }) => {
    await page.goto("/study/");
    await page.waitForSelector(".cell");
    await expect(page.getByTestId("table-6")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("study-sub")).toContainText("6-max キャッシュ · 100bb");

    await page.getByTestId("table-9").click();
    await expect(page.getByTestId("table-9")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("study-sub")).toContainText("9-max キャッシュ · 100bb", { timeout: 15_000 });
    await expect(page.getByTestId("depth-100")).toHaveAttribute("aria-checked", "true");
    await expect(page).toHaveURL(/#d=100&t=9&p=root$/);
    await expect(page.locator(".cell")).toHaveCount(169);
    // it has the other depths too; their note says they are rougher
    await page.getByTestId("depth-40").click();
    await expect(page.getByTestId("study-sub")).toContainText("9-max キャッシュ · 40bb", { timeout: 15_000 });
    await expect(page).toHaveURL(/#d=40&t=9&p=root$/);
    await expect(page.getByText(/9人・40bb.*より粗い近似/)).toBeVisible();

    // an address of a 9-seat position: UTG has folded, UTG+1 acts
    await page.goto("/study/#d=100&t=9&p=F");
    await expect(page.getByTestId("study-sub")).toContainText("9-max", { timeout: 15_000 });
    await expect(page.getByText("UTG+1").first()).toBeVisible();

    // an address without a table is a 6-seat one (every address written before 3-6)
    await page.goto("/study/#d=40&p=root");
    await expect(page.getByTestId("study-sub")).toContainText("6-max キャッシュ · 40bb", { timeout: 15_000 });
    await expect(page.getByTestId("table-6")).toHaveAttribute("aria-checked", "true");
  });

  test("practice at nine seats: the folds before a question go by at once", async ({ page }) => {
    await page.goto("/practice/#seat=8&spot=vsOpen");
    await page.getByTestId("table-9").click();
    await expect(page.getByTestId("table-9")).toHaveAttribute("aria-checked", "true");
    // how long the others act before the question
    await page.evaluate(() => {
      const at: Record<string, number> = {};
      new MutationObserver(() => {
        const phase = document.querySelector('[data-testid="session"]')?.getAttribute("data-phase");
        if (!phase || at[phase]) return;
        at[phase] = performance.now();
        if (phase === "asking") document.body.dataset.wait = String(Math.round(at.asking - at.animating));
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-phase"] });
    });
    await page.getByTestId("seat-BB").click();
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
    const wait = Number(await page.locator("body").getAttribute("data-wait"));
    // the big blind: seven others fold or raise. Half a second each took 4.2 s and more; 1.4 s when one of them raises
    expect(wait).toBeGreaterThan(900);
    expect(wait).toBeLessThan(3_000);
  });

  // Next wrote the address Study had just written once more a moment later (its router's copy). An address followed in
  // between was overwritten by it: the page stayed where it was, or showed the new position under the old address. Study
  // no longer makes Next do that (REFACTOR_PLAN 6-9); an address followed at that very moment must not be lost all the same.
  for (const order of ["after", "before"] as const) {
    test(`an address followed while Study's own is being written is not lost (Next writes ${order} the hashchange)`, async ({ page }) => {
      await page.goto("/study/#d=40&t=9&p=root");
      await expect(page.getByTestId("study-sub")).toContainText("9-max キャッシュ · 40bb", { timeout: 15_000 });
      await page.evaluate((early) => {
        const write = history.replaceState;
        let done = false;
        history.replaceState = function (state: unknown, title: string, url?: string | URL | null) {
          write.call(history, state, title, url);
          if (done || !String(url).endsWith("p=F")) return;
          done = true; // Study has written the address it was asked for: the user goes elsewhere before Next's copy
          const old = history.state as object | null;
          location.hash = "#d=40&p=root";
          if (early) write.call(history, { ...old, __NA: true }, "", url);
        };
        location.hash = "#d=100&t=9&p=F";
      }, order === "before");
      await expect(page.getByTestId("study-sub")).toContainText("6-max キャッシュ · 40bb", { timeout: 15_000 });
      await expect(page).toHaveURL(/#d=40&p=root$/);
      // and it stays: nothing is still on its way
      await page.waitForTimeout(500);
      await expect(page).toHaveURL(/#d=40&p=root$/);
      await expect(page.getByTestId("table-6")).toHaveAttribute("aria-checked", "true");
    });
  }

  // The position was kept by its number while the solution under it changed: a number the other tree does not have
  // ended in "something went wrong", one it has showed some other position for a moment.
  test("Study changes the table from an opened position: the first decision of the other table", async ({ page }) => {
    const crashes = exceptionsOf(page);
    for (const [from, to, name] of [
      ["#d=100&p=R2.5", "table-2", "ヘッズアップ キャッシュ · 100bb"],
      ["#d=100&t=9&p=R2.5", "table-2", "ヘッズアップ キャッシュ · 100bb"],
      ["#d=100&t=9&p=R2.5", "table-6", "6-max キャッシュ · 100bb"],
    ]) {
      await page.goto(`/study/${from}`);
      await expect(page).toHaveURL(new RegExp(`${from.replace(".", "\\.")}$`));
      await expect(page.locator(".cell")).toHaveCount(169);
      await expect(page.locator("nav:has([aria-current=step]) li")).toHaveCount(3); // root, UTG's raise, who is to act
      await page.getByTestId(to).click();
      await expect(page.getByTestId("study-sub")).toContainText(name, { timeout: 15_000 });
      await expect(page).toHaveURL(/&p=root$/);
      await expect(page.locator(".cell")).toHaveCount(169);
      await page.goto("/glossary/"); // (so that the next address opens the page anew)
    }
    expect(crashes).toEqual([]);
  });

  test("Study and Practice open the heads-up table under its own name", async ({ page }) => {
    await page.goto("/study/");
    await page.waitForSelector(".cell");
    await expect(page.getByTestId("table-2")).toHaveText("2人");
    await page.getByTestId("table-2").click();
    await expect(page.getByTestId("table-2")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("study-sub")).toContainText("ヘッズアップ キャッシュ · 100bb", { timeout: 15_000 });
    await expect(page).toHaveURL(/#d=100&t=2&p=root$/);
    // the small blind (the button) acts first: fold, limp or open 2.5bb
    await expect(page.getByText("SB").first()).toBeVisible();
    await expect(page.getByText("2人・100bb")).toBeVisible();
    // heads-up has the other depths too; their note says they are rougher
    await page.getByTestId("depth-40").click();
    await expect(page.getByTestId("study-sub")).toContainText("ヘッズアップ キャッシュ · 40bb", { timeout: 15_000 });
    await expect(page).toHaveURL(/#d=40&t=2&p=root$/);
    await expect(page.getByText(/2人・40bb.*100bb以外はモデルを調整していない/)).toBeVisible();

    await page.goto("/practice/");
    await page.getByTestId("table-2").click();
    await expect(page.getByTestId("seat-SB")).toBeVisible();
    await expect(page.getByTestId("seat-BTN")).toHaveCount(0);
    await page.getByTestId("seat-BB").click();
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
    await expect(page.getByTestId("session")).toContainText("BB");
    await page.locator('[data-testid^="action-"]').first().click();
    await expect(page.getByTestId("result")).toBeVisible();
  });

  test("Practice asks from the 9-seat table; a seat link of the 6-seat table goes back to it", async ({ page }) => {
    await page.goto("/practice/");
    await expect(page.getByTestId("seat-HJ")).toBeVisible();
    await expect(page.getByTestId("seat-UTG+1")).toHaveCount(0);
    await page.getByTestId("seat-HJ").click();
    await expect(page.getByTestId("seat-HJ")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("table-9").click();
    await expect(page.getByTestId("table-9")).toHaveAttribute("aria-checked", "true");
    // the 9-seat table's seats; the seats chosen at the 6-seat table are cleared
    await expect(page.getByTestId("seat-UTG+2")).toBeVisible();
    await expect(page.getByTestId("seat-HJ")).toHaveAttribute("aria-pressed", "false");
    await page.getByTestId("seat-UTG+1").click();
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
    await expect(page.getByTestId("session")).toContainText("UTG+1");
    await page.locator('[data-testid^="action-"]').first().click();
    await expect(page.getByTestId("result")).toBeVisible();

    // a weak-spot link (home, stats) names a 6-seat seat: the 6-seat table, its BTN (opened from another screen, as
    // those links are: the practice screen reads its address when it opens)
    await page.goto("/stats/");
    await page.goto("/practice/#seat=3&spot=rfi");
    await expect(page.getByTestId("table-6")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("seat-BTN")).toHaveAttribute("aria-pressed", "true");
  });
});

// A table just chosen (or a depth, a game) can still be on its way when "start" is tapped: on a slow connection the drill
// began with the solution chosen before, which was then changed under it (stacks of NaN, "something went wrong").
test.describe("a solution that is slow to come, or does not", () => {
  test.use({ serviceWorkers: "block" }); // (what a worker asks for, a test cannot hold back)

  for (const tables of [1, 2]) {
    test(`Practice at ${tables} table${tables > 1 ? "s" : ""}, started before the chosen solution is there, waits for it`, async ({ page }) => {
      let arrive = () => {};
      const arrived = new Promise<void>((done) => (arrive = done));
      await page.route("**/solutions/cash9max-100bb/**", async (route) => {
        await arrived;
        await route.continue();
      });
      const crashes = exceptionsOf(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/practice/");
      if (tables > 1) await page.getByTestId(`tables-${tables}`).click();
      await page.getByTestId("table-9").click();
      await page.getByTestId("start-practice").click();
      await expect(page.getByTestId("start-practice")).toHaveCount(0);
      await page.waitForTimeout(700); // (a question of the 6-seat table was here by now)
      await expect(page.getByTestId("session")).toHaveCount(0);
      arrive();
      const session = page.getByTestId("session").first();
      const answer = session.locator('[data-testid^="action-"]').first();
      for (let i = 0; i < 3; i++) {
        await expect(answer).toBeVisible({ timeout: 25_000 });
        await expect(session.getByText("UTG+1", { exact: true })).toBeVisible();
        await expect(session).not.toContainText("NaN");
        await answer.click();
        await session.getByTestId("next-hand").click();
      }
      expect(crashes).toEqual([]);
    });
  }

  test("Study: an action tapped while another table is on its way is left behind with its table", async ({ page }) => {
    let arrive = () => {};
    const arrived = new Promise<void>((done) => (arrive = done));
    await page.route("**/solutions/cash2max-100bb/**", async (route) => {
      await arrived;
      await route.continue();
    });
    const crashes = exceptionsOf(page);
    await page.goto("/study/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("table-2").click();
    await page.getByTestId("next-2").click(); // UTG raises, still at the 6-seat table
    await expect(page.getByTestId("study-pot")).toContainText("HJ");
    arrive();
    await expect(page.getByTestId("study-sub")).toContainText("ヘッズアップ キャッシュ · 100bb", { timeout: 15_000 });
    await expect(page.getByTestId("study-pot")).toContainText("SB");
    await expect(page).toHaveURL(/#d=100&t=2&p=root$/);
    await expect(page.locator(".cell")).toHaveCount(169);
    expect(crashes).toEqual([]);
  });

  // (the picture is made of the chart: with no chart yet, a tap did nothing at all)
  test("Study: Save as image and Print wait for a position that is still on its way", async ({ page }) => {
    let arrive = () => {};
    const arrived = new Promise<void>((done) => (arrive = done));
    // the part of the solution that holds the answers to a BTN open
    await page.route("**/solutions/cash6max-100bb/chunk-3.bin.gz**", async (route) => {
      await arrived;
      await route.continue();
    });
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await expect(page.getByTestId("study-pot")).toContainText("BB");
    await expect(page.locator(".cell")).toHaveCount(0);
    const buttons = [page.getByTestId("chart-image"), page.getByTestId("chart-print")];
    for (const b of buttons) await expect(b).toBeDisabled();
    arrive();
    await expect(page.locator(".cell")).toHaveCount(169);
    for (const b of buttons) await expect(b).toBeEnabled();
  });

  // The picker said 40bb above the chart of 100bb, and nothing else told them apart but the small line of its name.
  test("Study: a depth that cannot be loaded is not covered by the chart of the one before", async ({ page }) => {
    await page.route("**/solutions/cash6max-40bb/**", (route) => route.abort());
    await page.goto("/study/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("next-2").click(); // UTG raises
    await expect(page.getByTestId("study-pot")).toContainText("HJ");
    await page.getByTestId("depth-40").click();
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toContainText("読み込みに失敗しました");
    await expect(page.locator(".cell")).toHaveCount(0);
    // the depth before is there again, where it was left
    await page.getByTestId("depth-100").click();
    await expect(page.locator(".cell")).toHaveCount(169);
    await expect(page.getByTestId("study-pot")).toContainText("HJ");
    await expect(alert).toHaveCount(0);
    // a position of the depth that is missing, from a link: there once the connection is back
    await page.goto("/study/#d=40&p=F-R2.5");
    await expect(alert).toContainText("読み込みに失敗しました");
    await expect(page.locator(".cell")).toHaveCount(0);
    await page.unroute("**/solutions/cash6max-40bb/**");
    await alert.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByTestId("study-sub")).toContainText("6-max キャッシュ · 40bb");
    await expect(page.getByTestId("study-pot")).toContainText("CO");
    await expect(page.locator(".cell")).toHaveCount(169);
    await expect(page).toHaveURL(/#d=40&p=F-R2\.5$/);
  });

  test("Study: a flop that cannot be loaded says so in its place; another flop, and trying again, go on", async ({ page }) => {
    await page.route("**/postflop/srp-btn-bb/1.bin.gz**", (route) => route.abort());
    await page.goto("/study/postflop/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("flop-1").click();
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toContainText("読み込みに失敗しました");
    await expect(page.locator(".cell")).toHaveCount(0);
    await page.getByTestId("flop-2").click();
    await expect(page.locator(".cell")).toHaveCount(169);
    await expect(alert).toHaveCount(0);
    await page.getByTestId("flop-1").click();
    await expect(alert).toContainText("読み込みに失敗しました");
    await page.unroute("**/postflop/srp-btn-bb/1.bin.gz**");
    await alert.getByRole("button", { name: "再試行" }).click();
    await expect(page.locator(".cell")).toHaveCount(169);
    await expect(page.getByTestId("flop-1")).toHaveAttribute("aria-selected", "true");
  });

  test("Practice says so when the chosen solution cannot be loaded; the menu is there, and trying again goes on", async ({ page }) => {
    await page.route("**/solutions/cash9max-100bb/**", (route) => route.abort());
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/practice/");
    await expect(page.getByTestId("start-practice")).toBeVisible();
    await page.waitForLoadState("networkidle"); // the 6-seat solution is there
    await page.getByTestId("table-9").click();
    await page.getByTestId("start-practice").click();
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toContainText("読み込みに失敗しました");
    await expect(page.getByTestId("session")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible(); // (hidden while practising)
    await page.unroute("**/solutions/cash9max-100bb/**");
    await alert.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 25_000 });
    await expect(page.getByTestId("session").getByText("UTG+1", { exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeHidden();
  });
});
