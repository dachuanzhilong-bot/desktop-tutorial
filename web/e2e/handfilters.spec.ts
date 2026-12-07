/** the hand list's filters and the EV loss as a part of the pot (REFACTOR_PLAN 5-6, docs/17 G6); the rules are checked in analyze.match.test.ts */
import { expect, test } from "@playwright/test";
import { H_BAD_3BET, H_CO_OPEN, H_TOURNAMENT } from "../src/lib/__tests__/fixtures/hands";

const FILE = { name: "hands.txt", mimeType: "text/plain", buffer: Buffer.from([H_CO_OPEN, H_BAD_3BET, H_TOURNAMENT].join("\n\n\n")) };

test.describe("hand filters on a 390px screen", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("spot, street, EV loss and period narrow the list; the loss is also shown as a part of the pot", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
    await page.goto("/analyze/");
    await expect(page.getByTestId("hh-file")).toBeAttached();
    await page.getByTestId("hh-file").setInputFiles(FILE);
    await expect(page.getByTestId("hh-report")).toContainText("新規 2");
    const hands = page.getByTestId("hh-hand");
    const count = page.getByTestId("hh-count");

    // every hand, not only the ones with mistakes
    await page.getByRole("button", { name: "ミスのあるハンド" }).click();
    await expect(hands).toHaveCount(2);
    await expect(count).toHaveText("2ハンド");

    // spot: the choices are the spots of the imported hands
    const spot = page.getByTestId("hh-f-spot");
    await expect(spot.locator("option")).toHaveText(["スポット: すべて", "オープン（RFI）", "オープンへの対応"]);
    await spot.selectOption("vsOpen");
    await expect(hands).toHaveCount(1);
    await expect(hands.first()).toContainText("BTN");
    await spot.selectOption("");
    await expect(hands).toHaveCount(2);

    // street: both saw the flop; the CO open went to the river, the 3-bet hand ended on the turn
    await page.getByTestId("hh-f-street").selectOption("flop");
    await expect(hands).toHaveCount(2);
    await page.getByTestId("hh-f-street").selectOption("river");
    await expect(hands).toHaveCount(1);
    await expect(hands.first().getByTestId("hh-solve")).toBeVisible();
    await page.getByTestId("hh-f-street").selectOption("any");

    // EV loss: only the 72o 3-bet loses 0.6bb or more
    await page.getByTestId("hh-f-loss").selectOption("0.6");
    await expect(hands).toHaveCount(1);
    await expect(hands.first()).toContainText("大ミス");
    await expect(count).toHaveText("1ハンド");

    // its loss in bb and as a part of the pot before the 3-bet
    const loss = hands.first().getByTestId("hh-loss");
    await expect(loss).toContainText(/ポットの\d+%/);
    const pot = Number(await loss.getAttribute("data-pot"));
    expect(pot).toBeGreaterThan(1.5);
    const text = (await loss.textContent()) ?? "";
    const [, bb, share] = text.match(/−([\d.]+)bb\s*ポットの(\d+)%/)!;
    expect(Math.abs(Number(share) - (100 * Number(bb)) / pot)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // period: the hands were played in 2024
    await page.getByTestId("hh-f-period").selectOption("7d");
    await expect(hands).toHaveCount(0);
    await expect(count).toHaveText("条件に合うハンドはありません");
    await page.getByTestId("hh-f-period").selectOption("all");
    await expect(hands).toHaveCount(1);
  });

  test("works in English", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await page.goto("/analyze/");
    await expect(page.getByTestId("hh-file")).toBeAttached();
    await page.getByTestId("hh-file").setInputFiles(FILE);
    await expect(page.getByTestId("hh-hand").first()).toBeVisible();
    await expect(page.getByTestId("hh-f-spot").locator("option").first()).toHaveText("Spot: All");
    await expect(page.getByTestId("hh-f-street").locator("option").nth(1)).toHaveText("Saw the flop");
    await expect(page.getByTestId("hh-count")).toHaveText(/^Hands: \d+$/);
    await expect(page.getByTestId("hh-loss").first()).toContainText(/\d+% of the pot/);
  });
});
