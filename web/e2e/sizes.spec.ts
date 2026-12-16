import { expect, test } from "@playwright/test";

// REFACTOR_PLAN 3-4: a 3-bet comes in two sizes. At 40bb the big blind facing an open has five options (fold, call, the
// two 3-bets and the re-shove): on a 390px wide phone they all fit, can be tapped, keep their labels and answer.
// Not 20bb: there a quarter of these questions face an open-shove (fold or call only). practice.test.ts checks that
// every 40bb question has the five.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

test.describe("five options on a 390px screen", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("practice: the big blind facing an open at 40bb", async ({ page }) => {
    await page.goto("/practice/#seat=5&spot=vsOpen");
    await page.getByTestId("depth-40").click();
    await expect(page.getByTestId("depth-40")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });

    const bar = page.getByRole("group", { name: "Actions" });
    const buttons = bar.getByRole("button");
    await expect(buttons).toHaveCount(5);
    // one test id per button: the second raise size has its own
    for (const id of ["action-0", "action-1", "action-2", "action-2-1", "action-3"]) await expect(bar.getByTestId(id)).toHaveCount(1);
    for (let i = 0; i < 5; i++) {
      const b = buttons.nth(i);
      const box = (await b.boundingBox())!;
      expect(box.x, `button ${i} starts on screen`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `button ${i} ends on screen`).toBeLessThanOrEqual(390);
      expect(box.width, `button ${i} is wide enough to tap`).toBeGreaterThanOrEqual(44);
      expect(box.height, `button ${i} is tall enough to tap`).toBeGreaterThanOrEqual(44);
      // the label and the amount are not cut off
      const clipped = await b.locator("span").evaluateAll((spans) => spans.filter((s) => s.scrollWidth > s.clientWidth + 1).length);
      expect(clipped, `button ${i} shows its whole text`).toBe(0);
    }
    // the page does not scroll sideways
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // the two 3-bets are told apart: their amounts differ, and the larger is answered with the number key of its place
    const small = await bar.getByTestId("action-2").innerText();
    const large = await bar.getByTestId("action-2-1").innerText();
    expect(small).not.toBe(large);
    await expect(bar.getByTestId("action-2-1")).toHaveAttribute("aria-keyshortcuts", "4");
    const amount = (await bar.getByTestId("action-2-1").locator("span").nth(1).innerText()).trim();
    await bar.getByTestId("action-2-1").click();
    const result = page.getByTestId("result");
    await expect(result).toBeVisible();
    await expect(page.getByTestId("grade")).toBeVisible();
    // the answer names the size that was chosen
    await expect(result).toContainText(new RegExp(`\\s${amount.replace(".", "\\.")}\\b`));
  });

  test("practice with the sizes grouped (REFACTOR_PLAN 5-2): the two 3-bets and the re-shove are one 'raise'", async ({ page }) => {
    await page.goto("/practice/#seat=5&spot=vsOpen");
    await page.getByTestId("depth-40").click();
    await expect(page.getByTestId("depth-40")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("toggle-grouped").click();
    await expect(page.getByTestId("toggle-grouped")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });

    const bar = page.getByRole("group", { name: "Actions" });
    await expect(bar.getByRole("button")).toHaveCount(3);
    for (const id of ["action-0", "action-1", "action-2"]) await expect(bar.getByTestId(id)).toHaveCount(1);
    const raise = bar.getByTestId("action-2");
    // one "raise" without an amount, answered with R
    await expect(raise).toContainText("レイズ");
    await expect(raise).not.toContainText(/\d/);
    await expect(raise).toHaveAttribute("aria-keyshortcuts", "R");
    await page.keyboard.press("r");
    const result = page.getByTestId("result");
    await expect(result).toBeVisible();
    await expect(page.getByTestId("grade")).toBeVisible();
    // the frequency bars are the three answers
    await expect(result).toContainText("レイズ");
  });

  test("study: the legend of a decision with two 3-bet sizes names both", async ({ page }) => {
    // BB facing a BTN open at 100bb: fold, call, 3-bet to 9, 3-bet to 11
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await page.waitForSelector(".cell");
    const legend = page.locator("ul").filter({ has: page.locator('[data-k="raise2"]') }).first();
    await expect(legend).toContainText("9");
    await expect(legend).toContainText("11");
    // the action buttons print each amount once: "レイズ 9", not "レイズ 9 9" (the button adds the amount to the label)
    const raises = page.getByTestId("next-2");
    await expect(raises).toHaveCount(2);
    await expect(raises.nth(0).locator("span").first()).toHaveText("レイズ 9");
    await expect(raises.nth(1).locator("span").first()).toHaveText("レイズ 11");
    // a decision with one raise size keeps its label: the button's open to 2.5
    await page.goto("/study/#d=100&p=F-F-F");
    await expect(page.getByTestId("next-2").locator("span").first()).toHaveText("レイズ 2.5");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
