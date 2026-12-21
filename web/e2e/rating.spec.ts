import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { appDbReady } from "./appDb";

/** the rating on the stats screen (REFACTOR_PLAN 5-9, docs/17 G9) */

const DAY = 86_400_000;

async function settings(page: Page, lang?: "en") {
  await page.addInitScript((l) => localStorage.setItem("tessera.settings.v1", JSON.stringify(l ? { onboarded: true, lang: l } : { onboarded: true })), lang);
}

/** writes finished attempts into the app's own database (the screen has to have opened it once) */
async function seed(page: Page, rows: object[], heading: string) {
  await page.goto("/stats/");
  await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  await appDbReady(page);
  await page.evaluate(
    (list) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("tessera");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("attempts", "readwrite");
          for (const r of list) tx.objectStore("attempts").add(r);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    rows,
  );
  await page.reload();
}

const base = { sessionId: "t", mode: "spot", solution: "cash6max-100bb", nodeId: 0, pos: "root", hand: 0, seat: 0, chosen: 0, best: 0, score: 100, ms: 900, rng: false, timeout: false, hint: false };

/**
 * Three counted answers and one with a hint (not counted). From 1000, 32 × (points − expected points) each:
 * opening (900) best → 1011.5, facing an open (1000) blunder → 995.0, river (1200) best → 1019.5.
 */
function rows(now: number) {
  return [
    { ...base, ts: now - 2 * DAY, spot: "rfi", grade: "best", evLoss: 0 },
    { ...base, ts: now - DAY, spot: "vsOpen", grade: "blunder", evLoss: 1.5, chosen: 1, score: 0 },
    { ...base, ts: now - DAY + 1000, spot: "vsOpen", grade: "best", evLoss: 0, hint: true },
    { ...base, ts: now, mode: "postSpot", solution: "post:srp-btn-bb", pos: "QsJd6s@root", seat: 5, spot: "postRiver", grade: "best", evLoss: 0 },
  ];
}

test.describe("rating", () => {
  test("the number, its move in 7 days and the line of 30 days, from the answers without a hint", async ({ page }) => {
    await settings(page);
    await seed(page, rows(Date.now()), "成績");
    const card = page.getByTestId("rating");
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading", { name: "実力の目安（レーティング）" })).toBeVisible();
    await expect(page.getByTestId("rating-value")).toHaveText("1019");
    await expect(page.getByTestId("rating-change")).toHaveText("7日で +19");
    await expect(card).toContainText("3問から"); // the answer with a hint is not counted
    await expect(card).toContainText("あと27問は大きく動きます");
    const chart = card.getByRole("img", { name: "実力の目安の推移（30日）" });
    await expect(chart).toBeVisible();
    // three days with a number: three points on the line
    await expect(chart.locator("circle")).toHaveCount(3);
    // the card comes before the summary numbers
    const top = await card.boundingBox();
    const summary = await page.getByText("平均スコア", { exact: true }).first().boundingBox();
    expect(top && summary && top.y < summary.y).toBe(true);
    const w = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(w).toBeLessThanOrEqual(0);
  });

  test("not shown before the first answer; in English", async ({ page }) => {
    await settings(page, "en");
    await page.goto("/stats/");
    await expect(page.getByRole("heading", { name: "Stats", exact: true })).toBeVisible();
    await expect(page.getByTestId("rating")).toHaveCount(0);
    await seed(page, rows(Date.now()), "Stats");
    const card = page.getByTestId("rating");
    await expect(card.getByRole("heading", { name: "Skill estimate (rating)" })).toBeVisible();
    await expect(page.getByTestId("rating-value")).toHaveText("1019");
    await expect(page.getByTestId("rating-change")).toHaveText("+19 in 7 days");
    await expect(card).toContainText("From 3 answers");
    await expect(card.getByRole("img", { name: "Skill estimate over 30 days" })).toBeVisible();
  });
});
