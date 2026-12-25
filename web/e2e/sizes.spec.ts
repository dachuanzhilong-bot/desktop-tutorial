import { expect, test, type Page } from "@playwright/test";

// REFACTOR_PLAN 3-4: a 3-bet comes in two sizes. At 40bb the big blind facing an open has five options (fold, call, the
// two 3-bets and the re-shove): on a 390px wide phone they all fit, can be tapped, keep their labels and answer.
// Not 20bb: there a quarter of these questions face an open-shove (fold or call only). practice.test.ts checks that
// every 40bb question has the five. Four or more buttons go on two rows on a phone, so no label breaks (lib/util/barLayout.ts).

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

/** labels of the action buttons that take more than one line */
async function wrappedLabels(page: Page) {
  return page.getByRole("group", { name: "Actions" }).locator("button > span:first-child").evaluateAll((spans) =>
    spans.filter((s) => s.getBoundingClientRect().height > parseFloat(getComputedStyle(s).lineHeight) * 1.5).map((s) => s.textContent),
  );
}

test.describe("four options on a 360px screen", () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test("practice: the big blind facing an open at 100bb (fold, call, two 3-bets) keeps every label on one line", async ({ page }) => {
    await page.goto("/practice/#seat=5&spot=vsOpen");
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
    const bar = page.getByRole("group", { name: "Actions" });
    await expect(bar.getByRole("button")).toHaveCount(4);
    expect(await wrappedLabels(page)).toEqual([]);
    // two rows: fold and call above, the two 3-bets below, in the order of the keyboard shortcuts
    const boxes = await bar.getByRole("button").evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })));
    expect(boxes[0].y).toBe(boxes[1].y);
    expect(boxes[2].y).toBe(boxes[3].y);
    expect(boxes[2].y).toBeGreaterThan(boxes[0].y + boxes[0].h);
    expect(boxes[0].x).toBeLessThan(boxes[1].x);
    expect(boxes[2].x).toBeLessThan(boxes[3].x);
    for (const b of boxes) expect(b.x + b.w).toBeLessThanOrEqual(360);
    // the whole bar is on screen without scrolling
    await expect(bar).toBeInViewport({ ratio: 1 });
  });
});

test.describe("narrow rows and large text (A++ in the settings)", () => {
  test.use({ viewport: { width: 360, height: 780 } });

  /** a name on two lines or wider than its button, a button over the edge of the screen; and how many share each row */
  const look = (page: Page, scale: number) =>
    page.getByRole("group", { name: "Actions" }).first().evaluate(async (bar, x) => {
      document.documentElement.style.setProperty("--text-scale", String(x));
      await new Promise(requestAnimationFrame);
      const buttons = [...bar.querySelectorAll("button")];
      const faults = buttons.flatMap((b) => {
        const name = b.querySelector("span")!;
        const range = document.createRange();
        range.selectNodeContents(name);
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        const [text, box] = [range.getBoundingClientRect(), b.getBoundingClientRect()];
        return [
          ...(lines > 1 ? [`${name.textContent} takes ${lines} lines`] : []),
          ...(text.left < box.left || text.right > box.right ? [`${name.textContent} is wider than its button`] : []),
          ...(box.left < 0 || box.right > document.documentElement.clientWidth ? [`${name.textContent} leaves the screen`] : []),
        ];
      });
      if (document.documentElement.scrollWidth > document.documentElement.clientWidth) faults.push("the page is wider than the screen");
      const boxes = buttons.map((b) => b.getBoundingClientRect());
      const rows = [...new Set(boxes.map((r) => Math.round(r.top)))].map((y) => boxes.filter((r) => Math.round(r.top) === y));
      const [left, right] = [bar.getBoundingClientRect().left, bar.getBoundingClientRect().right];
      for (const r of rows) if (Math.abs(r[0].left - left) > 1 || Math.abs(r.at(-1)!.right - right) > 1) faults.push("a row does not fill the width");
      return { faults, rows: rows.map((r) => r.length), widths: rows.map((r) => Math.round(Math.max(...r.map((b) => b.width)) - Math.min(...r.map((b) => b.width)))) };
    }, scale);

  test("three options on two tables: the names are whole, side by side in the normal size", async ({ page }) => {
    // a row of 304px for フォールド, コール, オールイン: a third of it is one pixel too little for five letters
    await page.goto("/practice/#spot=vs4bet");
    await page.getByTestId("tables-2").click();
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("action-3").first()).toBeVisible({ timeout: 20_000 });
    expect(await look(page, 1)).toMatchObject({ faults: [], rows: [3] });
    expect(await look(page, 1.3)).toMatchObject({ faults: [], rows: [2, 1] });
  });

  test("five options: two rows, in large text too", async ({ page }) => {
    await page.goto("/practice/#seat=5&spot=vsOpen");
    await page.getByTestId("depth-40").click();
    await expect(page.getByTestId("depth-40")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("start-practice").click();
    await expect(page.getByTestId("action-3")).toBeVisible({ timeout: 20_000 });
    // as wide as each other in the normal size
    expect(await look(page, 1)).toEqual({ faults: [], rows: [2, 3], widths: [0, 0] });
    expect(await look(page, 1.15)).toMatchObject({ faults: [], rows: [2, 3] });
    // (here the all-in may take a row of its own)
    expect(await look(page, 1.3)).toMatchObject({ faults: [] });
  });

  test("study: the five next-action buttons", async ({ page }) => {
    await page.goto("/study/#d=40&p=F-F-F-F-R3");
    await expect(page.locator('[data-testid^="next-"]')).toHaveCount(5);
    for (const scale of [1, 1.15, 1.3]) {
      const wide = await page.locator('[data-testid^="next-"]').evaluateAll(async (bs, x) => {
        document.documentElement.style.setProperty("--text-scale", String(x));
        await new Promise(requestAnimationFrame);
        return bs.filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > document.documentElement.clientWidth).map((b) => b.textContent);
      }, scale);
      expect(wide, `text x${scale}`).toEqual([]);
    }
  });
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
    // each label stays on one line (「フォールド」 used to break into three)
    expect(await wrappedLabels(page)).toEqual([]);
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

  test("study: the five next-action buttons keep each label on one line", async ({ page }) => {
    // BB facing an SB open at 40bb: fold, call, two 3-bets, all-in (「フォールド」 and 「オールイン 40」 used to break)
    await page.goto("/study/#d=40&p=F-F-F-F-R3");
    await page.waitForSelector(".cell");
    const next = page.locator('[data-testid^="next-"]');
    await expect(next).toHaveCount(5);
    const wrapped = await next.locator("span:first-child").evaluateAll((spans) =>
      spans.filter((s) => s.getBoundingClientRect().height > parseFloat(getComputedStyle(s).lineHeight) * 1.5).map((s) => s.textContent),
    );
    expect(wrapped).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
