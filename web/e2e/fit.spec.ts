/** things that must fit a phone: the chosen tab in view, one-line numbers, chips not covered by cards */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { hydrated } from "./ready";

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

/**
 * The bars of the answer whose name (with the best action's star) or numbers break over two lines or leave the card, on
 * phones of 320 to 390px. A phone's own font can be wider than this machine's: the letters are also measured 5% further
 * apart. At 390px a bar with a short name has its numbers beside the name.
 */
async function brokenBars(page: Page): Promise<string[]> {
  const out: string[] = [];
  for (const [width, spacing] of [[320, "0.05em"], [360, "0.05em"], [390, "0.05em"], [390, ""]] as const) {
    await page.setViewportSize({ width, height: 844 });
    const bad = await page.getByTestId("result").locator("li").evaluateAll((bars, spacing) => {
      const tops = (e: Element) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        // (the star and the numbers are smaller or larger than the text beside them: one line = less than half a line apart)
        return [...range.getClientRects()].map((r) => r.bottom);
      };
      return bars.flatMap((bar) => {
        (bar as HTMLElement).style.letterSpacing = spacing;
        const name = bar.querySelector('[data-testid="stat-name"]')!;
        const ev = bar.querySelector('[data-testid="stat-ev"]')!;
        const apart = (y: number[]) => Math.max(...y) - Math.min(...y) > 9;
        const right = bar.getBoundingClientRect().right + 0.5;
        const faults = [
          apart(tops(name)) && "the name breaks",
          apart(tops(ev.parentElement!)) && "the numbers break",
          [name, ev].some((e) => e.getBoundingClientRect().right > right) && "leaves the card",
          !spacing && /フォールド|コール/.test(name.textContent!) && apart([...tops(name), ...tops(ev)]) && "the numbers are not beside the name",
        ].filter(Boolean);
        (bar as HTMLElement).style.letterSpacing = "";
        return faults.map((f) => `${name.textContent} ${ev.parentElement!.textContent}: ${f}`);
      });
    }, spacing);
    out.push(...bad.map((x) => `${width}px${spacing && ", wide letters"}: ${x}`));
  }
  return out;
}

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
    expect(await brokenBars(page), `bars ${i}`).toEqual([]);
    await page.getByTestId("next-hand").click();
  }
  await page.goto("/stats/");
  const seats = page.getByTestId("heatmap").locator("tbody th");
  await expect(seats.first()).toHaveText("UTG");
  for (const s of await seats.all()) expect(await lines(s), await s.innerText()).toBe(1);
});

test("the counts above the practice table stay on one line, after many hands too", async ({ page }) => {
  await page.goto("/practice/");
  await page.getByTestId("start-practice").click();
  const counts = page.getByTestId("hands-count").locator("..");
  await expect(counts).toBeVisible();
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const faults = await counts.evaluate((row) => {
      const before = row.innerHTML;
      // 120 hands with a total of 9,876
      const [hands, , total] = [...row.children];
      hands.lastElementChild!.textContent = "120";
      total.lastElementChild!.textContent = "9876";
      const out = [...row.children].flatMap((e) => {
        const r = document.createRange();
        r.selectNodeContents(e);
        const y = [...r.getClientRects()].map((x) => x.bottom);
        return Math.max(...y) - Math.min(...y) > 9 ? [`${e.textContent} breaks`] : [];
      });
      const button = document.querySelector('[data-testid="finish"]')!.getBoundingClientRect();
      const first = hands.getBoundingClientRect();
      if (first.left < button.right || button.width < 44) out.push("the counts reach the button");
      if (total.getBoundingClientRect().right > window.innerWidth - 8) out.push("the counts leave the screen");
      row.innerHTML = before;
      return out;
    });
    expect(faults, `at ${width}px`).toEqual([]);
    await page.reload();
    await page.getByTestId("start-practice").click();
    await expect(counts).toBeVisible();
  }
});

/**
 * `text-wrap: pretty` / `balance` on an element (globals.css) also sets it to wrap, over the `white-space: nowrap` of
 * these two: the long name took several lines, and on an iPhone a chip of a scrolling row got one letter per line.
 */
test("one-line texts keep to one line: a long saved name is cut, the chips of a scrolling row are not wrapped", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/builder/");
  await hydrated(page.getByTestId("range-text"));
  await page.getByTestId("range-text").fill("AA,KK");
  await page.getByTestId("range-import").click();
  await page.getByLabel("名前").fill("UTGのオープンに対するBTNのコールレンジ（100bb・2026年12月の見直し）");
  await page.getByTestId("range-save").click();
  const name = page.getByTestId("saved-ranges").locator("p").first();
  await expect(name).toContainText("UTGのオープンに対する");
  expect(await lines(name)).toBe(1);
  expect(await name.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);

  await page.goto("/study/");
  const chips = page.getByRole("button", { name: "ペア", exact: true }).locator("xpath=..").getByRole("button");
  await expect(chips.first()).toBeVisible();
  expect(await chips.count()).toBeGreaterThan(5);
  for (const chip of await chips.all()) expect(await lines(chip), (await chip.textContent()) ?? "").toBe(1);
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
