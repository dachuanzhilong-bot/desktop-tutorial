import { expect, test } from "@playwright/test";
import { failNextWorker } from "./network";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

test.describe("ICM push/fold", () => {
  test("heads-up winner-take-all gives the chip-EV push/fold ranges", async ({ page }) => {
    await page.goto("/icm/");
    await page.getByTestId("icm-quick-hu").click();
    await page.getByTestId("icm-run").click();
    await expect(page.getByTestId("icm-result")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("icm-equity").locator("tbody tr")).toHaveCount(2);
    await expect(page.getByTestId("icm-equity")).toContainText("50.0%");
    // SB (acts first) jams about 58 % of the hands at 10bb
    const info = await page.getByTestId("icm-range-info").innerText();
    const pct = Number(/([\d.]+)%/.exec(info)![1]);
    expect(pct).toBeGreaterThan(54);
    expect(pct).toBeLessThan(63);
    await expect(page.getByTestId("icm-exploit")).toContainText("Exploitability");
    // a hand: AA always jams
    await page.locator('[data-cls="0"]').click();
    await expect(page.getByTestId("icm-hand")).toContainText("AA");
    await expect(page.getByTestId("icm-hand")).toContainText("100%");
    // the BB's call range is narrower than the SB's jam range
    await page.getByTestId("icm-view-1").click();
    const call = Number(/([\d.]+)%/.exec(await page.getByTestId("icm-range-info").innerText())![1]);
    expect(call).toBeGreaterThan(30);
    expect(call).toBeLessThan(pct);
  });

  test("the bubble: ICM equity differs from the chip share and an invalid prize list blocks the run", async ({ page }) => {
    await page.goto("/icm/");
    await page.getByTestId("icm-quick-bubble").click();
    await page.getByTestId("icm-acc-fast").click();
    await page.getByTestId("icm-payouts").fill("50, x");
    await expect(page.getByTestId("icm-run")).toBeDisabled();
    await page.getByTestId("icm-preset").selectOption("top3");
    await expect(page.getByTestId("icm-payouts")).toHaveValue("50, 30, 20");
    await page.getByTestId("icm-run").click();
    await expect(page.getByTestId("icm-result")).toBeVisible({ timeout: 60_000 });
    const rows = page.getByTestId("icm-equity").locator("tbody tr");
    await expect(rows).toHaveCount(4);
    // the shortest stack (9bb, BTN) holds ~15.5% of the chips but more of the prize pool
    const btn = rows.filter({ hasText: "BTN" });
    const cells = await btn.locator("td").allInnerTexts();
    const chips = parseFloat(cells[1]);
    const icm = parseFloat(cells[2]);
    expect(icm).toBeGreaterThan(chips + 2);
    // BB faces jams from three players
    await page.getByTestId("icm-view-3").click();
    await expect(page.getByTestId("icm-facing-0")).toBeVisible();
    await expect(page.getByTestId("icm-facing-2")).toBeVisible();
  });

  test("a result whose inputs have changed says so, until they are the same again", async ({ page }) => {
    await page.goto("/icm/");
    await page.getByTestId("icm-quick-hu").click();
    await page.getByTestId("icm-acc-fast").click();
    await page.getByTestId("icm-run").click();
    await expect(page.getByTestId("icm-result")).toBeVisible({ timeout: 60_000 });
    const note = page.getByTestId("result-of-before");
    await expect(note).toHaveCount(0);
    await page.getByTestId("icm-ante").fill("0.5");
    await expect(note).toContainText("変える前");
    await page.getByTestId("icm-ante").fill("0");
    await expect(note).toHaveCount(0);
    await page.getByTestId("icm-n-3").click();
    await expect(note).toBeVisible();
  });

  test.describe("a worker whose script did not arrive", () => {
    test.use({ serviceWorkers: "block" });

    test("says so, and the next try solves", async ({ page }) => {
      await page.goto("/icm/");
      await page.getByTestId("icm-quick-hu").click();
      await page.getByTestId("icm-acc-fast").click();
      await failNextWorker(page);
      await page.getByTestId("icm-run").click();
      await expect(page.getByRole("alert").filter({ hasText: "worker error" })).toBeVisible();
      await page.getByTestId("icm-run").click();
      await expect(page.getByTestId("icm-result")).toBeVisible({ timeout: 60_000 });
    });
  });

  test("keeps the setup between visits", async ({ page }) => {
    await page.goto("/icm/");
    await page.getByTestId("icm-n-3").click();
    await page.getByTestId("icm-stack-0").fill("33");
    await page.goto("/settings/");
    await page.goto("/icm/");
    await expect(page.getByTestId("icm-stack-0")).toHaveValue("33");
    await expect(page.getByTestId("icm-stacks").locator("li")).toHaveCount(3);
  });
});

test.describe("ICM practice", () => {
  test("asks spots from the solved table and grades the answers", async ({ page }) => {
    await page.goto("/icm/");
    await page.getByTestId("icm-quick-bubble").click();
    await page.getByTestId("icm-acc-fast").click();
    await page.getByTestId("icm-run").click();
    await expect(page.getByTestId("icm-result")).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("icm-drill-start").click();
    await expect(page.getByTestId("icm-drill-question")).toContainText("BTN");
    for (let i = 0; i < 3; i++) {
      await (i % 2 ? page.getByTestId("icm-drill-fold") : page.getByTestId("icm-drill-act")).click();
      await expect(page.getByTestId("icm-drill-result")).toBeVisible();
      await expect(page.getByTestId("icm-drill-result")).toContainText("EV損失");
      await page.getByTestId("icm-drill-next").click();
    }
    await expect(page.getByTestId("icm-drill-stats")).toContainText("回答 3回");
    // another position, answered with the keyboard
    await page.getByTestId("icm-drill-pos-0").click();
    await expect(page.getByTestId("icm-drill-question")).toContainText("CO");
    await page.keyboard.press("f");
    await expect(page.getByTestId("icm-drill-result")).toBeVisible();

    // the answers are kept on the device: the Stats screen sums them up and the drill shows them next time
    const stored = () =>
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const r = indexedDB.open("tessera");
            r.onsuccess = () => {
              const g = r.result.transaction("meta").objectStore("meta").get("icm.log");
              g.onsuccess = () => {
                resolve(Array.isArray(g.result) ? g.result.length : 0);
                r.result.close();
              };
            };
          }),
      );
    await expect.poll(stored).toBe(4);
    await page.goto("/stats/");
    const rec = page.getByTestId("icm-record");
    await expect(rec.locator("dd").first()).toHaveText("4");
    await expect(rec.getByRole("link")).toHaveAttribute("href", "/icm/");
    await page.goto("/icm/");
    await page.getByTestId("icm-run").click();
    await expect(page.getByTestId("icm-result")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("icm-drill-past")).toContainText("回答 4回");
  });
});
