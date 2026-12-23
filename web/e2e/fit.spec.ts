/** things that must fit a phone: the chosen tab in view, one-line numbers, chips not covered by cards */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

/** the number of lines a text takes */
const lines = (l: Locator) =>
  l.evaluate((e) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
  });

test.describe("the row of tabs", () => {
  const cases = [
    ["/study/", "Study"],
    ["/study/report/", "Study"],
    ["/study/saved/", "Study"],
    ["/learn/", "Study"],
    ["/solve/", "Solve"],
    ["/odds/", "Solve"],
  ] as const;
  for (const width of [320, 390]) {
    test(`the tab of the open page is in view at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      for (const [href, name] of cases) {
        await page.goto(href);
        const chosen = page.getByRole("navigation", { name, exact: true }).locator('[aria-current="page"]');
        await expect(chosen, href).toHaveAttribute("href", new RegExp(`${href}$`));
        await expect(chosen, href).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => window.scrollY), href).toBe(0);
      }
    });
  }

  test("a row wider than the screen fades out on the side where there are more tabs", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const row = page.getByRole("navigation", { name: "Study", exact: true });
    await page.goto("/study/");
    await expect(row).toHaveAttribute("data-more", "right");
    await page.goto("/learn/");
    await expect(row).toHaveAttribute("data-more", "left");
    // every tab fits: nothing to fade
    await page.setViewportSize({ width: 1180, height: 800 });
    await expect(row).toHaveAttribute("data-more", "");
  });
});

test("short numbers stay on one line", async ({ page }) => {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/builder/");
    expect(await lines(page.getByTestId("brush-value")), `brush at ${width}`).toBe(1);
    await page.goto("/study/postflop/");
    await expect(page.locator(".cell")).toHaveCount(169);
    expect(await lines(page.getByTestId("pf-exploit")), `exploitability at ${width}`).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  }
});

/** the chips on the table, and what covers them: a card, or the edge of the table */
async function chipFaults(page: Page): Promise<{ n: number; faults: string[] }> {
  return page.getByTestId("post-table").evaluate((table) => {
    const t = table.getBoundingClientRect();
    const chips = [...table.querySelectorAll<HTMLElement>('[data-testid^="post-bet-"]')];
    const faults: string[] = [];
    for (const c of chips) {
      const r = c.getBoundingClientRect();
      if (r.left < t.left || r.right > t.right) faults.push(`${c.textContent} is cut off by the table`);
      for (const card of table.querySelectorAll("[role=img]")) {
        const k = card.getBoundingClientRect();
        if (k.left < r.right && k.right > r.left && k.top < r.bottom && k.bottom > r.top) faults.push(`${c.textContent} is under ${card.getAttribute("aria-label")}`);
      }
    }
    return { n: chips.length, faults };
  });
}

test("post-flop practice: the opponent's bet is not covered by the board", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/practice/#mode=postSpot&scenario=srp-btn-bb&flop=0");
  await page.getByTestId("hero-oop").click();
  await page.getByTestId("start-practice").click();
  const answer = page.locator('[data-testid^="action-"]').first();
  let seen = 0;
  for (let i = 0; i < 25 && seen < 2; i++) {
    await expect(answer).toBeVisible({ timeout: 25_000 });
    // (the chips slide in for a moment)
    await expect.poll(async () => (await chipFaults(page)).faults, { timeout: 2_000 }).toEqual([]);
    seen += (await chipFaults(page)).n > 0 ? 1 : 0;
    await answer.click();
    await page.getByTestId("next-hand").click();
  }
  expect(seen, "spots with a bet").toBe(2);
});

test("the names of the practice modes break between words, not inside one", async ({ page }) => {
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/practice/");
    const split = await page.locator('[data-testid^="mode-"] > span:first-child').evaluateAll((els) =>
      els.flatMap((e) => {
        const node = e.firstChild!;
        return [...(node.textContent ?? "").matchAll(/通し|スポット|練習/g)].filter((m) => {
          const r = document.createRange();
          r.setStart(node, m.index);
          r.setEnd(node, m.index + m[0].length);
          return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1;
        }).map((m) => `${e.textContent}: ${m[0]}`);
      }),
    );
    expect(split, `at ${width}px`).toEqual([]);
  }
});

/**
 * The chips whose amount something else covers (what a tap on its left end, middle and right end would hit). Every amount
 * is measured as long as "13.5", so the answer does not depend on the hands that were dealt.
 */
const coveredChips = (page: Page) =>
  page.locator('[data-testid^="bet-"]').evaluateAll((chips) => {
    const amounts = chips.map((c) => c.lastChild!.textContent);
    chips.forEach((c) => (c.lastChild!.textContent = "13.5"));
    const covered = chips.filter((c) => {
      const range = document.createRange();
      range.selectNodeContents(c.lastChild!);
      const r = range.getBoundingClientRect();
      return [r.left + 1, (r.left + r.right) / 2, r.right - 1].some((x) => !c.contains(document.elementFromPoint(x, (r.top + r.bottom) / 2)));
    });
    chips.forEach((c, i) => (c.lastChild!.textContent = amounts[i]));
    return covered.map((c) => `${c.getAttribute("data-testid")}: ${c.textContent}`);
  });

test("pre-flop practice: the chips are readable before and after the answer, and the numbers stay on one line", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/practice/");
  await page.getByTestId("start-practice").click();
  const answers = page.locator('[data-testid^="action-"]');
  for (let i = 0; i < 8; i++) {
    await expect(answers.first()).toBeVisible({ timeout: 25_000 });
    // (the chips slide in for a moment)
    await expect.poll(() => coveredChips(page), { message: `question ${i}`, timeout: 2_000 }).toEqual([]);
    await answers.nth(1).click();
    const result = page.getByTestId("result");
    await expect(result).toBeVisible();
    await expect.poll(() => coveredChips(page), { message: `answer ${i}`, timeout: 2_000 }).toEqual([]);
    for (const n of await result.getByTestId("stat-ev").all()) expect(await lines(n), await n.innerText()).toBe(1);
    // the best action's star stays beside its name
    for (const n of await result.getByTestId("stat-name").filter({ hasText: /フォールド|コール|オールイン/ }).all()) expect(await lines(n), await n.innerText()).toBe(1);
    await page.getByTestId("next-hand").click();
  }
  await page.goto("/stats/");
  const seats = page.getByTestId("heatmap").locator("tbody th");
  await expect(seats.first()).toHaveText("UTG");
  for (const s of await seats.all()) expect(await lines(s), await s.innerText()).toBe(1);
});

test("Solve: the lock panel shows the whole name of each action", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/solve/");
  await page.getByTestId("acc-draft").click();
  await page.getByTestId("solve-run").click();
  await expect(page.getByTestId("solve-result")).toBeVisible({ timeout: 80_000 });
  const names = page.locator('[data-testid^="lock-label-"]');
  await expect(names.first()).toBeVisible();
  expect(await names.evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent))).toEqual([]);
});
