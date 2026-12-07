/** the turn report in post-flop Study (REFACTOR_PLAN 5-5, docs/17 G4); the numbers are checked in turnReport.test.ts */
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

test.describe("turn report on a 390px screen", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("every turn with its strategy and equity; sorting; a row opens its turn with the same numbers", async ({ page }) => {
    await page.goto("/study/postflop/#s=srp-btn-bb&f=2&n=0");
    await expect(page.locator(".cell")).toHaveCount(169);
    // check, check: the turn is dealt
    await page.getByTestId("pf-next-1").click();
    await expect(page.getByTestId("pf-actor")).toContainText("BTN");
    await page.getByTestId("pf-next-1").click();
    const report = page.getByTestId("turn-report");
    await expect(report).toContainText("ターン別レポート");
    const rows = report.getByTestId("turn-row");
    await expect(rows).toHaveCount(49);

    // most betting first, then the highest equity first
    const values = (attr: string) => rows.evaluateAll((els, a) => els.map((e) => Number(e.getAttribute(a))), attr);
    await report.getByTestId("turn-sort-aggression").click();
    await expect(report.getByTestId("turn-sort-aggression")).toHaveAttribute("aria-checked", "true");
    const bets = await values("data-aggression");
    expect(bets).toEqual([...bets].sort((a, b) => b - a));
    await report.getByTestId("turn-sort-equity").click();
    const eqs = await values("data-equity");
    expect(eqs).toEqual([...eqs].sort((a, b) => b - a));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // the top row opens its turn: four cards on the board, and the same strategy and equity as in the report
    const top = rows.first();
    const equity = Number(await top.getAttribute("data-equity"));
    const text = (await top.locator("span.truncate").textContent()) ?? "";
    await top.click();
    await expect(page.getByLabel("board").first().locator("[role=img]")).toHaveCount(4);
    await expect(page.locator(".cell")).toHaveCount(169);
    // the average equity under the equity chart
    await expect(page.getByText(`${(equity * 100).toFixed(1)}%`, { exact: true }).first()).toBeVisible();
    // the first share named in the row is the action mix of the opened turn (one decimal there, rounded in the row)
    const [, share, action] = text.match(/^(\d+)% (.+?)(?: · |$)/)!;
    const item = page.getByRole("region", { name: "アクション内訳" }).locator("li").filter({ hasText: action }).first();
    // its second line is the share (the first is the name, which can hold a bet size in %)
    const shown = Number(((await item.locator("div").nth(1).textContent()) ?? "").replace("%", ""));
    expect(Math.abs(shown - Number(share))).toBeLessThanOrEqual(0.5);
  });

  test("works in English", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await page.goto("/study/postflop/#s=srp-btn-bb&f=2&n=0");
    await page.getByTestId("pf-next-1").click();
    await page.getByTestId("pf-next-1").click();
    await expect(page.getByTestId("turn-report")).toContainText("Turn report");
    await expect(page.getByTestId("turn-sort-equity")).toContainText("Highest equity");
  });
});
