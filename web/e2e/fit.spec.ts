/** things that must fit a phone: the chosen tab in view, one-line numbers, chips not covered by cards */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { sameDeals } from "./deals";
import { hydrated } from "./ready";
import { brokenTexts, numbersOutside, tooWide } from "./layout";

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
    expect(await tooWide(page)).toBeLessThanOrEqual(0);
  }
});

/**
 * How often to look at chips that are sliding in or fading out. The pauses of `expect.poll` grow to a second: the last
 * look of a limit of two seconds comes after 0.9 s, and on a busy machine chips take that long to get to their place.
 */
const intervals = [100];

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
    await expect.poll(async () => (await chipFaults(page)).faults, { timeout: 2_000, intervals }).toEqual([]);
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
 * The chips whose amount something else covers (what a tap on its left end, middle and right end would hit), or whose
 * amount is broken over two lines. Every amount is measured as long as "13.5", so the answer does not depend on the hands
 * that were dealt.
 */
const coveredChips = (page: Page) =>
  page.locator('[data-testid^="bet-"]').evaluateAll((chips) => {
    const amounts = chips.map((c) => c.lastChild!.textContent);
    chips.forEach((c) => (c.lastChild!.textContent = "13.5"));
    const covered = chips.filter((c) => {
      const range = document.createRange();
      range.selectNodeContents(c.lastChild!);
      const r = range.getBoundingClientRect();
      if (r.height > 1.5 * parseFloat(getComputedStyle(c).lineHeight)) return true;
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
    await expect.poll(() => coveredChips(page), { message: `question ${i}`, timeout: 2_000, intervals }).toEqual([]);
    await answers.nth(1).click();
    const result = page.getByTestId("result");
    await expect(result).toBeVisible();
    await expect.poll(() => coveredChips(page), { message: `answer ${i}`, timeout: 2_000, intervals }).toEqual([]);
    expect(await brokenBars(page), `bars ${i}`).toEqual([]);
    await page.getByTestId("next-hand").click();
  }
  await page.goto("/stats/");
  const seats = page.getByTestId("heatmap").locator("tbody th");
  await expect(seats.first()).toHaveText("UTG");
  for (const s of await seats.all()) expect(await lines(s), await s.innerText()).toBe(1);
});

/** the room a page gets on a phone: an iPhone in Safari and an Android phone in Chrome, with the browser's bars */
const PHONES = [
  ["iPhone SE", 375, 553],
  ["iPhone 13 mini", 375, 629],
  ["iPhone 15", 393, 659],
  ["narrow Android phone", 360, 668],
] as const;

/** what of an open question needs scrolling, and what on its table lies over something else */
const questionFaults = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const tooTall = document.documentElement.scrollHeight - window.innerHeight;
    if (tooTall > 0) out.push(`the page is ${tooTall}px taller than the screen`);
    for (const b of document.querySelectorAll('[data-testid^="action-"]')) {
      const r = b.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) out.push(`the answer ${b.textContent} is not on the screen`);
    }
    // the cards (faces and backs), the boxes of the seats, the chips and the texts of the table; a text's box is taller than
    // its letters: 3px do not count
    const table = document.querySelector(".felt")!;
    const edge = table.getBoundingClientRect();
    const pieces: { name: string; el: Element; r: DOMRect }[] = [...table.querySelectorAll(".rounded-control")].map((el) => ({ name: `the seat "${el.textContent}"`, el, r: el.getBoundingClientRect() }));
    const chips = '[data-testid^="bet-"], [data-testid^="post-bet-"]';
    for (const el of table.querySelectorAll("*")) {
      const text = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
      const cardBack = el.matches("span[aria-hidden]") && getComputedStyle(el).backgroundImage.startsWith("repeating");
      if (el.matches("[role=img]") || cardBack) pieces.push({ name: el.getAttribute("aria-label") ?? "a card back", el, r: el.getBoundingClientRect() });
      else if (text.length && !el.closest("[role=img]")) {
        const range = document.createRange();
        range.setStartBefore(text[0]);
        range.setEndAfter(text[text.length - 1]);
        const r = range.getBoundingClientRect();
        if (r.height > 2 * parseFloat(getComputedStyle(el).fontSize)) out.push(`"${el.textContent}" is broken over two lines`);
        pieces.push(el.matches(chips) ? { name: `the chips "${el.textContent}"`, el, r: el.getBoundingClientRect() } : { name: `"${el.textContent}"`, el, r });
      }
    }
    // (the card backs of the top seats stand out over the rail)
    for (const p of pieces) if (p.name !== "a card back" && p.r.width && (p.r.left < edge.left || p.r.right > edge.right || p.r.top < edge.top || p.r.bottom > edge.bottom)) out.push(`${p.name} leaves the table`);
    // long chips may touch the edge of their own seat's box or cards, not its texts
    const own = (a: Element, b: Element) => a.matches(chips) && a.parentElement !== table && a.parentElement!.contains(b) && b.matches(".rounded-control, [role=img], span[aria-hidden]");
    pieces.forEach((a, i) => {
      for (const b of pieces.slice(i + 1)) {
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (x > (own(a.el, b.el) || own(b.el, a.el) ? 8 : 3) && y > 3) out.push(`${a.name} and ${b.name} lie over each other`);
      }
    });
    return out;
  });

/** once the new chips and last actions are in place (they come after the old ones have faded out) */
async function nothingWrong(faults: () => Promise<string[]>, message: string) {
  await new Promise((done) => setTimeout(done, 500));
  await expect.poll(faults, { message, timeout: 3_000, intervals }).toEqual([]);
}

for (const [phone, width, height] of PHONES) {
  test(`post-flop practice, ${phone}: every answer is on the screen, nothing on the table is covered`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height });
    await page.goto("/practice/#mode=postSpot&scenario=srp-btn-bb&flop=0");
    await page.getByTestId("street-0").click(); // turn and river: up to four answers
    await page.getByTestId("start-practice").click();
    const answers = page.locator('[data-testid^="action-"]');
    let four = 0;
    let bets = 0;
    for (let i = 0; i < 30 && (four < 2 || bets < 2); i++) {
      await expect(answers.first()).toBeVisible({ timeout: 25_000 });
      await nothingWrong(() => questionFaults(page), `question ${i}`);
      if ((await answers.count()) >= 4) four++;
      if (await page.locator('[data-testid^="post-bet-"]').count()) bets++;
      await answers.first().click();
      await page.getByTestId("next-hand").click();
    }
    expect([four, bets].map((n) => n >= 2), "questions with four answers, and with a bet on the table").toEqual([true, true]);
  });

  test(`pre-flop practice, ${phone}: every answer is on the screen, nothing on the table is covered`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height });
    const answers = page.locator('[data-testid^="action-"]');
    // the hero has raised before, and the seat beside it is taken
    await page.goto("/practice/#spot=vs3bet");
    await page.getByTestId("start-practice").click();
    await expect(answers.first()).toBeVisible({ timeout: 25_000 });
    await nothingWrong(() => questionFaults(page), "facing a 3-bet");
    await page.goto("about:blank");
    for (const players of [2, 6, 9]) {
      await page.goto("/practice/");
      await page.getByTestId(`table-${players}`).click();
      await page.getByTestId("start-practice").click();
      let four = 0;
      for (let i = 0; i < 40 && four < 1; i++) {
        await expect(answers.first()).toBeVisible({ timeout: 25_000 });
        await nothingWrong(async () => [...(await questionFaults(page)), ...(await coveredChips(page))], `${players} players, question ${i}`);
        if ((await answers.count()) >= 4) four++;
        await answers.first().click();
        await page.getByTestId("next-hand").click();
      }
      expect(four, `${players} players: a question with four answers`).toBe(1);
    }
  });
}

test("Study opens at its top on a low screen; its line of actions shows the end, in a row of its own", async ({ page }) => {
  for (const [width, height] of [[375, 553], [852, 393]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/study/#d=100&p=F-F-F-R2.5-R11-F-R25.5"); // nine items in the row: wider than both screens
    const line = page.locator("nav:has([aria-current=step]) ol");
    await expect(line.getByRole("listitem")).toHaveCount(9);
    // (the row itself can be below the screen)
    const end = () =>
      line.evaluate((row) => {
        const r = row.getBoundingClientRect();
        const now = row.querySelector("[aria-current=step]")!.getBoundingClientRect();
        return { scrolls: row.scrollWidth > row.clientWidth && row.scrollLeft > 0, shown: now.left >= r.left && now.right <= r.right };
      });
    expect(await end(), `the row at ${width}px`).toEqual({ scrolls: true, shown: true });
    expect(await page.evaluate(() => window.scrollY), `the page at ${width} x ${height}`).toBe(0);
    // a step further in the line: the row follows, the page stays where the user is
    await page.evaluate(() => window.scrollTo(0, 120));
    const y = await page.evaluate(() => window.scrollY);
    await page.getByTestId("next-3").evaluate((b: HTMLElement) => b.click());
    await expect(line.getByRole("listitem")).toHaveCount(10);
    expect(await end(), `the row after a step at ${width}px`).toEqual({ scrolls: true, shown: true });
    expect(await page.evaluate(() => window.scrollY), `after a step at ${width} x ${height}`).toBe(y);
    await page.goto("about:blank");
  }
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
      if (total.getBoundingClientRect().right > document.documentElement.clientWidth - 8) out.push("the counts leave the screen");
      if (Math.abs(first.bottom - total.getBoundingClientRect().bottom) > 9) out.push("the counts take two lines");
      row.innerHTML = before;
      return out;
    });
    expect(faults, `at ${width}px`).toEqual([]);
    await page.reload();
    await page.getByTestId("start-practice").click();
    await expect(counts).toBeVisible();
  }
});

test("post-flop practice: the small table above an answer fits, with five cards, a large pot and a long action", async ({ page }) => {
  await page.goto("/practice/#mode=postSpot&scenario=srp-btn-bb");
  await page.getByTestId("start-practice").click();
  await page.locator('[data-testid^="action-"]').first().click({ timeout: 20_000 });
  const table = page.getByTestId("post-table-mini");
  await expect(table).toBeVisible();
  const faults = await table.evaluate((t) => {
    const [board, pot, hero] = [...t.children];
    while (board.childElementCount < 5) board.append(board.firstElementChild!.cloneNode(true));
    pot.lastElementChild!.firstChild!.textContent = "112.5";
    hero.lastElementChild!.textContent = "BTN · ベット 127%";
    const out: string[] = [];
    for (const width of [320, 360, 375, 393]) {
      document.body.style.width = `${width}px`;
      const box = t.getBoundingClientRect();
      for (const e of [board, pot, hero]) if (e.getBoundingClientRect().right > box.right || e.getBoundingClientRect().left < box.left) out.push(`${width}px: ${e.textContent} leaves the table`);
      const words = document.createRange();
      words.selectNodeContents(hero.lastElementChild!);
      if (new Set([...words.getClientRects()].map((x) => Math.round(x.top))).size > 2) out.push(`${width}px: the action takes more than two lines`);
    }
    return out;
  });
  expect(faults).toEqual([]);
});

test("the card of an answer holds a large loss and the note about the random number: two tables, large text too", async ({ page }) => {
  await sameDeals(page);
  await page.emulateMedia({ reducedMotion: "reduce" }); // (the actions before each question take no time)
  await page.setViewportSize({ width: 360, height: 780 });
  // 200bb, facing a 4-bet: going all in with a hand that folds costs 10bb and more
  await page.goto("/practice/#spot=vs4bet");
  await page.getByTestId("depth-200").click();
  await expect(page.getByTestId("depth-200")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("toggle-rng").click();
  await page.getByTestId("tables-2").click();
  await page.getByTestId("start-practice").click();
  const card = page.getByTestId("result").first();
  const loss = card.getByTestId("ev-loss");
  const note = card.getByText("乱数が指すアクションではありません");
  for (let i = 0; i < 15; i++) {
    await page.getByTestId("action-3").first().click({ timeout: 20_000 });
    await expect(card).toBeVisible();
    if ((await note.isVisible()) && (await loss.innerText()).length >= 6) break;
    await card.getByTestId("next-hand").click();
  }
  await expect(note).toBeVisible();
  await expect(loss).toHaveText(/^−\d\d+\.\d\d$/);
  for (const scale of [1, 1.15, 1.3]) {
    const [text, box] = await card.evaluate(async (c, x) => {
      document.documentElement.style.setProperty("--text-scale", String(x));
      await new Promise(requestAnimationFrame);
      const r = document.createRange();
      r.selectNodeContents(c.querySelector('[data-testid="ev-loss"]')!);
      return [r, c].map((e) => e.getBoundingClientRect()).map(({ left, right }) => ({ left, right }));
    }, scale);
    expect(text.left, `text x${scale}`).toBeGreaterThan(box.left);
    expect(text.right, `text x${scale}`).toBeLessThan(box.right);
    expect(await tooWide(page), `text x${scale}: pixels wider than the screen`).toBeLessThanOrEqual(0);
    expect(await brokenTexts(page), `text x${scale}: broken over two lines`).toEqual([]);
  }
});

test("the summary of a practice and the statistics hold a large average loss, large text too", async ({ page }) => {
  await sameDeals(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 393, height: 780 });
  await page.goto("/practice/#spot=vs4bet");
  await page.getByTestId("depth-200").click();
  await expect(page.getByTestId("depth-200")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("start-practice").click();
  const summary = page.getByTestId("summary");
  const large = summary.getByText(/^\d\d\.\d\dbb$/);
  for (let i = 0; i < 15; i++) {
    await page.getByTestId("action-3").click({ timeout: 20_000 }); // all in, as above: one question, whose loss is the average
    await expect(page.getByTestId("result")).toBeVisible();
    await page.getByTestId("finish").click();
    await expect(summary).toBeVisible();
    if (await large.isVisible()) break;
    await summary.getByRole("button", { name: "もう一度" }).click();
  }
  await expect(large).toBeVisible();
  const faults: string[] = [];
  const look = async (where: string) => {
    for (const width of [360, 375, 393, 412])
      for (const scale of [1, 1.15, 1.3]) {
        await page.setViewportSize({ width, height: 780 });
        await page.evaluate(async (x) => {
          document.documentElement.style.setProperty("--text-scale", String(x));
          await new Promise(requestAnimationFrame);
        }, scale);
        if ((await tooWide(page)) > 0) faults.push(`${where}, ${width}px, text x${scale}: wider than the screen`);
        faults.push(...[...(await brokenTexts(page)), ...(await numbersOutside(page))].map((x) => `${where}, ${width}px, text x${scale}: ${x}`));
      }
  };
  await look("the summary");
  await page.goto("/stats/");
  await expect(page.locator("main").getByText(/^\d\d\.\d\dbb$/)).toBeVisible();
  await look("the statistics");
  expect(faults).toEqual([]);
});

/**
 * `transition-duration: 0.01ms` for every element made each change of size or colour a transition of its own, which the
 * elements inside followed one frame per level later: numbers stood broken for a moment when the text size changed.
 */
test("with less motion a change is on the screen at once, in every element", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await hydrated(page);
  const sizes = await page.evaluate(() => {
    const read = () => ["html", 'nav[aria-label="Primary"] a', "main h1"].map((x) => parseFloat(getComputedStyle(document.querySelector(x)!).fontSize));
    const before = read();
    document.documentElement.style.setProperty("--text-scale", "1.3");
    return read().map((after, i) => Number((after / before[i]).toFixed(2)));
  });
  expect(sizes).toEqual([1.3, 1.3, 1.3]);
});

// a label or a bet that leaves the table fades out: with less motion the question began with what a seat had done before
// (the opener's "raise 2.5" under its 4-bet, the check of the flop on the turn), for 0.3 seconds
for (const [game, link] of [
  ["pre-flop", "spot=vs4bet"],
  ["post-flop", "mode=postSpot&scenario=3bp-btn-bb&flop=2"],
] as const)
  test(`with less motion the table is at rest when a question is asked (${game})`, async ({ page }) => {
    await sameDeals(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // the words and numbers on the table at the moment of the question
    await page.addInitScript(() => {
      let was: string | undefined;
      new MutationObserver(() => {
        const session = document.querySelector<HTMLElement>('[data-testid="session"]');
        const phase = session?.dataset.phase;
        if (phase === "asking" && was !== phase) document.documentElement.dataset.asked = session!.querySelector(".felt")!.textContent!;
        was = phase;
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-phase"] });
    });
    await page.goto(`/practice/#${link}`);
    if (game === "post-flop") await page.getByTestId("street-0").click(); // the turn and the river
    await page.getByTestId("start-practice").click();
    for (let i = 0; i < 3; i++) {
      await expect(page.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 25_000 });
      await page.waitForTimeout(500);
      expect(await page.locator(".felt").textContent(), `question ${i}`).toBe(await page.locator("html").getAttribute("data-asked"));
      await page.locator('[data-testid^="action-"]').first().click();
      await page.getByTestId("next-hand").click();
    }
  });

/**
 * `text-wrap: pretty` / `balance` on an element (globals.css) also sets it to wrap, over the `white-space: nowrap` of
 * these two: the long name took several lines, and on an iPhone a chip of a scrolling row got one letter per line.
 */
test("one-line texts keep to one line: a long saved name is cut, the chips of a scrolling row are not wrapped", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/builder/");
  await hydrated(page);
  await page.getByTestId("range-text").fill("AA,KK");
  await page.getByTestId("range-import").click();
  await page.getByLabel("名前").fill("UTGのオープンに対するBTNのコールレンジ（100bb・2026年12月の見直し）");
  await page.getByTestId("range-save").click();
  const name = page.getByTestId("saved-ranges").locator("p").first();
  await expect(name).toContainText("UTGのオープンに対する");
  expect(await lines(name)).toBe(1);
  expect(await name.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  // the question before it is deleted, on a narrow phone: no word is broken
  await page.setViewportSize({ width: 360, height: 668 });
  const row = page.getByTestId("saved-ranges").getByRole("listitem");
  await row.getByTestId("delete").click();
  for (const text of ["削除しますか？", "削除する", "やめる"]) expect(await lines(row.getByText(text, { exact: true })), text).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto("/study/");
  const chips = page.getByRole("button", { name: "ペア", exact: true }).locator("xpath=..").getByRole("button");
  await expect(chips.first()).toBeVisible();
  expect(await chips.count()).toBeGreaterThan(5);
  for (const chip of await chips.all()) expect(await lines(chip), (await chip.textContent()) ?? "").toBe(1);
});

/**
 * Post-flop Study, the suits of the chosen hand: `overflow-wrap: anywhere` (globals.css) let the columns shrink to one
 * letter, so that a phone showed "100" over "%" and エク / イ / ティ. Four actions are the most the shipped flops have
 * at a first decision.
 */
test("the table of a hand's suits: no number or heading is broken, and four actions fit on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await page.goto("/study/postflop/");
  await page.locator(".cell").filter({ hasText: /^T9o/ }).first().click();
  const table = page.getByTestId("pf-hand-panel").locator("table").first();
  await expect(table.locator("tbody tr").first()).toBeVisible();
  expect(await table.locator("thead th").count(), "combo, weight, four actions, equity").toBe(7);
  for (const width of [360, 375, 393]) {
    await page.setViewportSize({ width, height: 659 });
    const broken = await table.evaluate((t) => {
      const out: string[] = [];
      const walk = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
        if (n.parentElement!.closest("[popover]")) continue;
        // the words of a heading may be on lines of their own (ベット 127%), each of them in one piece
        for (const word of n.data.matchAll(/\S+/g)) {
          const r = document.createRange();
          r.setStart(n, word.index);
          r.setEnd(n, word.index + word[0].length);
          if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) out.push(word[0]);
        }
      }
      const box = t.parentElement!;
      if (box.scrollWidth > box.clientWidth) out.push(`the table is ${box.scrollWidth - box.clientWidth}px too wide`);
      return [...new Set(out)];
    });
    expect(broken, `at ${width}px`).toEqual([]);
  }
  // the ring around the chosen combo is not cut off by the box of the table
  const chosen = table.locator('button[aria-pressed="true"]');
  const [ring, box] = [await chosen.boundingBox(), await table.locator("xpath=..").boundingBox()];
  expect(ring!.x - 2).toBeGreaterThanOrEqual(box!.x);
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
