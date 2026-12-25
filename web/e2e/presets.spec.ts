/** saved practice setups and practising one kind of board (REFACTOR_PLAN 5-7, docs/17 G2・G10); the stored shape is checked in presets.test.ts */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { appDbReady } from "./appDb";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

const actions = (page: Page) => page.locator('[data-testid^="action-"]');

/** the suits of the first three board cards of the post-flop table ("Q of spades" → "spades") */
async function flopSuits(page: Page): Promise<string[]> {
  const labels = await page.getByTestId("post-table").getByLabel("board").locator("[role=img]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  return labels.slice(0, 3).map((l) => l.split(" of ")[1]);
}

test.describe("saved practice setups", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("saves a preflop setup, keeps it after a reload and starts it with its stack depth in one tap", async ({ page }) => {
    await page.goto("/practice/");
    await expect(page.getByTestId("presets")).toHaveCount(0); // nothing saved yet: no list
    await page.getByTestId("depth-40").click();
    await expect(page.getByTestId("depth-40")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("seat-BTN").click();
    await page.getByTestId("preset-save").click();
    // a name to start from: the mode, the depth and the seat
    const name = page.getByTestId("preset-name");
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("スポット練習 · 40bb · BTN");
    await name.fill("BTN 40bb");
    await page.getByTestId("preset-confirm").click();
    await expect(page.getByTestId("preset-status")).toContainText("「BTN 40bb」を保存しました");
    await expect(page.getByTestId("preset-start")).toHaveText("▶ BTN 40bb");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // after a reload the depth is back at 100bb, the setup is still there
    await page.reload();
    await expect(page.getByTestId("depth-100")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("preset-start").click();
    await expect(page.getByTestId("session-title")).toHaveText("BTN 40bb", { timeout: 20_000 });
    await expect(actions(page).first()).toBeVisible({ timeout: 20_000 });
    // the session ran on the 40bb solution: back on the setup screen, 40bb is chosen
    await page.getByTestId("finish").click();
    await expect(page.getByTestId("depth-40")).toHaveAttribute("aria-checked", "true");
  });

  test("a post-flop setup with one kind of board deals only that kind; a setup can be deleted", async ({ page }) => {
    await page.goto("/practice/");
    await page.getByTestId("mode-postSpot").click();
    const board = page.getByTestId("practice-board");
    await expect(board).toBeVisible();
    await expect(board.locator("option").first()).toHaveText(/^すべてのフロップ（\d+種）$/);
    await board.selectOption("suit.monotone");
    await expect(board.locator("option:checked")).toHaveText(/^モノトーン（[1-9]\d*種）$/);
    await page.getByTestId("street-1").click();
    await page.getByTestId("street-2").click(); // the flop only: three cards on the table
    await page.getByTestId("preset-save").click();
    await expect(page.getByTestId("preset-name")).toHaveValue(/^ポストフロップ スポット · .+ · モノトーン$/);
    await page.getByTestId("preset-confirm").click();
    await expect(page.getByTestId("preset-start")).toContainText("モノトーン");

    for (let i = 0; i < 2; i++) {
      if (i) {
        await page.getByTestId("finish").click();
        await expect(page.getByTestId("preset-start")).toBeVisible();
      }
      await page.getByTestId("preset-start").click();
      await expect(actions(page).first()).toBeVisible({ timeout: 25_000 });
      const suits = await flopSuits(page);
      expect(suits).toHaveLength(3);
      expect(new Set(suits).size, `flop suits ${suits.join(", ")}`).toBe(1);
    }

    await page.getByTestId("finish").click();
    // it asks first, and a second tap on the same place takes the question back
    const remove = page.getByRole("button", { name: /^「ポストフロップ スポット · .+ · モノトーン」を消す$/ });
    await remove.dblclick();
    await expect(page.getByTestId("preset-start")).toBeVisible();
    await expect(page.getByTestId("delete-yes")).toHaveCount(0);
    await remove.click();
    await page.getByTestId("delete-yes").click();
    await expect(page.getByTestId("presets")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("start-practice")).toBeVisible();
    await expect(page.getByTestId("presets")).toHaveCount(0);
  });

  test("a setup whose data is gone is shown but cannot start; one saved on a flop finds the flop by its board", async ({ page }) => {
    await page.goto("/practice/");
    await expect(page.getByTestId("start-practice")).toBeVisible();
    const post = (id: string, name: string, scenario: string, flop: string | null) => ({
      id,
      name,
      created: id === "gone" ? 1 : 2,
      ts: 1,
      solution: null,
      start: { type: "post", config: { kind: "spot", scenario, hero: null, streets: [0], rng: false, timer: 0, flop, board: null } },
    });
    // written into the app's own database, as a backup from a device with other data would
    await appDbReady(page);
    await page.evaluate(
      (list) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("tessera");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction("meta", "readwrite");
            tx.objectStore("meta").put(list, "practice.presets");
            tx.oncomplete = () => {
              open.result.close();
              resolve();
            };
          };
        }),
      [post("gone", "消えたシナリオ", "no-such-scenario", null), post("qj6", "QJ6", "srp-btn-bb", "Qs Jd 6s")],
    );
    await page.reload();
    const starts = page.getByTestId("preset-start");
    await expect(starts).toHaveCount(2);
    await expect(starts.nth(1)).toBeDisabled();
    await expect(starts.nth(1)).toContainText("この条件のデータがありません");
    await expect(starts.nth(0)).toBeEnabled();
    await starts.nth(0).click();
    await expect(actions(page).first()).toBeVisible({ timeout: 25_000 });
    const labels = await page.getByTestId("post-table").getByLabel("board").locator("[role=img]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(labels).toEqual(["Q of spades", "J of diamonds", "6 of spades"]);
  });

  test("works in English", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await page.goto("/practice/");
    await page.getByTestId("preset-save").click();
    await page.getByTestId("preset-name").fill("Any spot");
    await page.getByTestId("preset-confirm").click();
    await expect(page.getByTestId("preset-status")).toContainText("Saved “Any spot”");
    await expect(page.getByRole("button", { name: "Delete “Any spot”" })).toBeVisible();
    await page.getByTestId("mode-postSpot").click();
    await expect(page.getByTestId("practice-board").locator("option").first()).toHaveText(/^Every flop \(\d+\)$/);
  });
});
