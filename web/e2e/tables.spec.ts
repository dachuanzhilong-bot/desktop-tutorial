import { expect, test } from "@playwright/test";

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

  // Next writes the address Study has just written once more a moment later (its router's copy). An address followed in
  // between was overwritten by it: the page stayed where it was, or showed the new position under the old address.
  for (const order of ["after", "before"] as const) {
    test(`an address followed while Study's own is being written is not lost (Next writes ${order} the hashchange)`, async ({ page }) => {
      await page.goto("/study/#d=40&t=9&p=root");
      await expect(page.getByTestId("study-sub")).toContainText("9-max キャッシュ · 40bb", { timeout: 15_000 });
      await page.evaluate((early) => {
        const write = history.replaceState;
        let done = false;
        history.replaceState = function (state: unknown, title: string, url?: string | URL | null) {
          write.call(history, state, title, url);
          if (done || (state as { __NA?: boolean } | null)?.__NA || !String(url).endsWith("p=F")) return;
          done = true; // Study has written the position it opened: the user goes elsewhere before Next's copy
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
