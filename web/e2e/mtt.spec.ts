import { expect, test } from "@playwright/test";

// REFACTOR_PLAN 5-13: tournament hands (antes) next to the cash games. The game picker sits above the table picker on Study and
// Practice; an address or a record without a game keeps opening the cash game.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", localStorage.getItem("tessera.settings.v1") ?? JSON.stringify({ onboarded: true })));
});

test.describe("tournament", () => {
  test("Study switches to the tournament and back; the pot has the antes and the address names the game", async ({ page }) => {
    await page.goto("/study/");
    await page.waitForSelector(".cell");
    await expect(page.getByTestId("game-cash")).toHaveAttribute("aria-checked", "true");

    await page.getByTestId("game-mtt").click();
    await expect(page.getByTestId("game-mtt")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("study-sub")).toContainText("9-max トーナメント · 100bb", { timeout: 15_000 });
    // one table size: nothing to pick, and the note about chips and ICM
    await expect(page.getByTestId("table-picker")).toHaveCount(0);
    await expect(page.getByText(/トーナメント・9人・100bb・アンティ合計1bb/)).toBeVisible();
    // blinds 1.5 + antes 1
    await expect(page.getByTestId("study-pot")).toContainText("2.5");

    await page.getByTestId("depth-30").click();
    await expect(page.getByTestId("study-sub")).toContainText("9-max トーナメント · 30bb", { timeout: 15_000 });
    await expect(page).toHaveURL(/#d=30&g=mtt&t=9&p=root$/);

    // the choice is there after a reload, with a depth only the tournament has
    await page.goto("/practice/");
    await expect(page.getByTestId("game-mtt")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("depth-30")).toHaveAttribute("aria-checked", "true");

    // an address without a game is a cash game's (every address written before 5-13)
    await page.goto("/study/#d=40&p=root");
    await expect(page.getByTestId("study-sub")).toContainText("6-max キャッシュ · 40bb", { timeout: 15_000 });
    await expect(page.getByTestId("game-cash")).toHaveAttribute("aria-checked", "true");
    // and an address of a tournament position opens it: UTG has folded, UTG+1 acts
    await page.goto("/study/#d=20&g=mtt&t=9&p=F");
    await expect(page.getByTestId("study-sub")).toContainText("9-max トーナメント · 20bb", { timeout: 15_000 });
    await expect(page.getByText("UTG+1").first()).toBeVisible();
  });

  test("Practice asks tournament hands; going back to cash games finds the table selected before", async ({ page }) => {
    await page.goto("/practice/");
    await page.getByTestId("table-2").click();
    await expect(page.getByTestId("seat-BTN")).toHaveCount(0);
    await page.getByTestId("game-mtt").click();
    await expect(page.getByTestId("seat-UTG+2")).toBeVisible();
    await page.getByTestId("game-cash").click();
    await expect(page.getByTestId("table-2")).toHaveAttribute("aria-checked", "true");

    await page.getByTestId("game-mtt").click();
    await page.getByTestId("depth-20").click();
    await page.getByTestId("seat-UTG").click();
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
    await expect(page.getByTestId("session")).toContainText("UTG");
    await page.locator('[data-testid^="action-"]').first().click();
    await expect(page.getByTestId("result")).toBeVisible();
  });
});
