/** the EV of each action next to the best, in Study's hand details (REFACTOR_PLAN 5-4, docs/17 G5); the numbers are checked in evCompare.test.ts */
import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

/** the rows of the comparison: their grade and EV, top to bottom */
async function rows(box: Locator) {
  return box.locator("tbody tr").evaluateAll((trs) =>
    trs.map((tr) => ({ grade: tr.getAttribute("data-grade"), ev: Number((tr.children[1].textContent ?? "").replace("−", "-")) })),
  );
}

test.describe("EV of each action on a 390px screen", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("pre-flop: a hand's actions from the best EV down, with the gap and the practice grade", async ({ page }) => {
    // the big blind facing a button open at 100bb; T9s
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await page.locator('[data-cls="57"]').click();
    const box = page.getByTestId("hand-panel").getByTestId("ev-compare");
    await expect(box).toContainText("アクションごとのEV");
    const r = await rows(box);
    expect(r.length).toBeGreaterThanOrEqual(3);
    expect(r[0].grade).toBe("best");
    for (let i = 1; i < r.length; i++) expect(r[i].ev).toBeLessThanOrEqual(r[i - 1].ev);
    // the best has no gap, the worst a gap in bb (mixed actions can tie with the best)
    await expect(box.locator("tbody tr").first().locator("td").nth(1)).toHaveText("–");
    await expect(box.locator("tbody tr").last().locator("td").nth(1)).toHaveText(/^−\d+\.\d\d$/);
    await expect(box.locator("tbody tr").first()).toContainText("最善");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("post-flop: one combo at a time, another combo by tapping it", async ({ page }) => {
    await page.goto("/study/postflop/#s=srp-btn-bb&f=2&n=0");
    await expect(page.locator(".cell")).toHaveCount(169);
    // after the big blind checks: the button bets or checks; AKo
    await page.getByTestId("pf-next-1").click();
    await expect(page.getByTestId("pf-actor")).toContainText("BTN");
    await page.locator('[data-cls="13"]').click();
    const panel = page.getByTestId("pf-hand-panel");
    const box = panel.getByTestId("ev-compare");
    await expect(box).toBeVisible();
    const picks = panel.locator("tbody button[aria-pressed]");
    expect(await picks.count()).toBeGreaterThan(1);
    await expect(picks.first()).toHaveAttribute("aria-pressed", "true");
    const title = await box.locator("h4").textContent();
    expect((await rows(box))[0].grade).toBe("best");
    await picks.nth(1).click();
    await expect(picks.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(picks.first()).toHaveAttribute("aria-pressed", "false");
    await expect(box.locator("h4")).not.toHaveText(title ?? "");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("works in English", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await page.locator('[data-cls="57"]').click();
    const box = page.getByTestId("hand-panel").getByTestId("ev-compare");
    await expect(box).toContainText("EV of each action");
    await expect(box).toContainText("Practice grade");
  });
});
