/** the replay of an imported hand (REFACTOR_PLAN 5-8, docs/17 G7); the steps themselves are checked in replay.test.ts */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { H_ALLIN, H_BAD_3BET, H_CO_OPEN } from "../src/lib/__tests__/fixtures/hands";

const FILE = { name: "hands.txt", mimeType: "text/plain", buffer: Buffer.from([H_CO_OPEN, H_BAD_3BET, H_ALLIN].join("\n\n\n")) };

async function importHands(page: Page) {
  await page.goto("/analyze/");
  await expect(page.getByTestId("hh-file")).toBeAttached();
  await page.getByTestId("hh-file").setInputFiles(FILE);
  await expect(page.getByTestId("hh-report")).toContainText("新規 3");
  // every hand, not only the ones with mistakes
  await page.getByRole("button", { name: "ミスのあるハンド" }).click();
  await expect(page.getByTestId("hh-hand")).toHaveCount(3);
}

const boardCards = (page: Page) => page.getByTestId("table-board").locator("[role=img]");

test.describe("hand replay on a 390px screen", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
  });

  test("steps through a hand; the hero's graded decision shows the solution's numbers", async ({ page }) => {
    await importHands(page);
    await page.locator('[data-testid=hh-replay][href*="230000000002"]').click();
    await expect(page).toHaveURL(/\/analyze\/replay\/#h=230000000002$/);
    const caption = page.getByTestId("replay-caption");
    const pos = page.getByTestId("replay-pos");
    await expect(caption).toHaveText("ブラインド");
    await expect(pos).toHaveText(/^1 \/ \d+$/);
    await expect(page.getByTestId("replay-decision")).toHaveCount(0);

    // to the hero's 3-bet with 72o: graded a big mistake, the solution folds
    await page.getByTestId("replay-mine").click();
    await expect(caption).toHaveText(/^あなた（BTN）: レイズ 8/);
    const decision = page.getByTestId("replay-decision");
    await expect(decision).toContainText("大ミス");
    await expect(decision.getByRole("row", { name: /フォールド/ })).toBeVisible(); // the numbers of every action, open
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // one step at a time, with the buttons and the arrow keys, to the flop
    const before = Number((await pos.textContent())!.split(" / ")[0]);
    await page.getByTestId("replay-next").click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await expect(pos).toHaveText(new RegExp(`^${before + 1} / `));
    while ((await caption.textContent()) !== "フロップ") await page.getByTestId("replay-next").click();
    await expect(boardCards(page)).toHaveCount(3);
    await expect(boardCards(page).first()).toHaveAttribute("aria-label", "Q of spades");

    // the end: the turn was the last card, nothing more to step to
    await page.getByTestId("replay-last").click();
    await expect(caption).toHaveText("ハンドの終わり");
    await expect(boardCards(page)).toHaveCount(4);
    await expect(page.getByTestId("replay-next")).toBeDisabled();
    await expect(page.getByTestId("replay-mine")).toBeDisabled();

    // back to the list
    await page.getByRole("link", { name: /ハンドの一覧へ/ }).click();
    await expect(page).toHaveURL(/\/analyze\/$/);
  });

  test("post-flop decisions say they are not graded; a showdown shows the other player's cards", async ({ page }) => {
    await importHands(page);
    await page.locator('[data-testid=hh-replay][href*="230000000001"]').click();
    await page.getByTestId("replay-mine").click();
    await expect(page.getByTestId("replay-caption")).toHaveText(/^あなた（CO）: レイズ 2\.5/);
    await expect(page.getByTestId("replay-decision")).toBeVisible();
    await page.getByTestId("replay-mine").click();
    await expect(page.getByTestId("replay-caption")).toHaveText(/^あなた（CO）: ベット 3/);
    await expect(page.getByTestId("replay-note")).toHaveText("ポストフロップの判断は採点していません（採点はプリフロップだけ）");
    await expect(page.getByTestId("replay-decision")).toHaveCount(0);

    await page.goto("/analyze/");
    await page.getByRole("button", { name: "ミスのあるハンド" }).click();
    await page.locator('[data-testid=hh-replay][href*="230000000003"]').click();
    await page.getByTestId("replay-last").click();
    await expect(boardCards(page)).toHaveCount(5);
    await expect(page.getByRole("img", { name: "K of hearts" })).toBeVisible();
    await expect(page.getByRole("img", { name: "K of diamonds" })).toBeVisible();
  });

  test("a hand that is not on this device says so; English", async ({ page }) => {
    await page.goto("/analyze/replay/#h=no-such-hand");
    await expect(page.getByTestId("replay-missing")).toContainText("この端末にありません");
    await importHands(page);
    // from the next page on, in English
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await page.goto("/analyze/replay/#h=230000000002");
    await expect(page.getByTestId("replay-caption")).toHaveText("Blinds");
    await page.getByTestId("replay-mine").click();
    await expect(page.getByTestId("replay-caption")).toHaveText(/^You \(BTN\): Raise 8/);
    // another hand on the same page, only the address changes: that hand, from its first step
    await page.evaluate(() => (location.hash = "#h=230000000003"));
    await expect(page.getByTestId("replay-pos")).toHaveText(/^1 \/ /);
    await expect(page.getByTestId("replay-caption")).toHaveText("Blinds");
    await page.getByTestId("replay-mine").click();
    await expect(page.getByTestId("replay-caption")).toHaveText(/^You \(SB\): All-in 100/);
  });
});
