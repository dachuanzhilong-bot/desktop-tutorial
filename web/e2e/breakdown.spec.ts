/** the strategy by kind of hand in Study (REFACTOR_PLAN 5-3, docs/17 G3); the numbers are checked in breakdown.test.ts */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

/** the kinds on screen, in order, with their parts of the range */
async function kinds(page: Page) {
  const rows = page.getByTestId("breakdown").locator("li[data-kind]");
  await expect(rows.first()).toBeVisible();
  return rows.evaluateAll((els) => els.map((e) => ({ id: e.getAttribute("data-kind")!, share: Number(e.getAttribute("data-share")) })));
}

test.describe("strategy by kind of hand on a 390px screen", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("pre-flop: the big blind facing a button open, every kind of starting hand with a bar", async ({ page }) => {
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await page.waitForSelector(".cell");
    const box = page.getByTestId("breakdown");
    await expect(box).toContainText("ハンドの種類ごとの打ち方");
    const rows = await kinds(page);
    // the big blind defends wide: all nine kinds, pairs first
    expect(rows.map((r) => r.id)).toEqual(["bigPairs", "smallPairs", "suitedAces", "suitedBroadway", "suitedConnectors", "suitedGappers", "suitedOther", "offsuitBroadway", "offsuitOther"]);
    expect(rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1, 2);
    const aces = box.locator('li[data-kind="suitedAces"]');
    await expect(aces).toContainText("スーテッドA");
    // the bar has a part per action, and the line under it names how the kind plays
    await expect(aces.locator(".seg")).toHaveCount(4);
    await expect(aces).toContainText(/\d+% コール/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("post-flop: the hands are counted by what they make, the kinds follow the filters' order", async ({ page }) => {
    await page.goto("/study/postflop/#s=srp-btn-bb&f=2&n=0");
    await expect(page.locator(".cell")).toHaveCount(169);
    const box = page.getByTestId("breakdown");
    await expect(box).toContainText("ペアの無いハンドはドローで分ける");
    const rows = await kinds(page);
    const order = ["strong", "twopair", "overpair", "toppair", "weakpair", "combodraw", "flushdraw", "straightdraw", "air"];
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(rows.map((r) => r.id)).toEqual(order.filter((k) => rows.some((r) => r.id === k)));
    expect(rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1, 2);
    // the names are the hand-type filters' names
    await expect(box.locator('li[data-kind="air"]')).toContainText("ノーペア");
    // the next decision has its own breakdown
    const before = JSON.stringify(rows);
    await page.getByTestId("pf-next-1").click();
    await expect(page.getByTestId("pf-actor")).toContainText("BTN");
    await expect.poll(async () => JSON.stringify(await kinds(page))).not.toBe(before);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("works in English", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await page.waitForSelector(".cell");
    const box = page.getByTestId("breakdown");
    await expect(box).toContainText("Strategy by kind of hand");
    await expect(box.locator('li[data-kind="offsuitBroadway"]')).toContainText("Offsuit broadways");
  });
});
