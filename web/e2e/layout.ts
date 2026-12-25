import type { Page } from "@playwright/test";

/**
 * How many pixels the page is wider than the screen: it can then be pushed sideways. Not compared with
 * `window.innerWidth`: on a phone (`isMobile`) that one grows with a page that is too wide, and the check never fails.
 */
export const tooWide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/**
 * The numbers on the screen, and the words of its labels (buttons, tabs, links, heads of tables), that take two lines
 * ("10" over "0", スキッ over プ). docs/12: these are never broken; running text may be, between any two Japanese letters.
 */
export const brokenTexts = (page: Page) =>
  page.evaluate(() => {
    const out = new Set<string>();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
      const e = n.parentElement!;
      if (e.closest("script, style, textarea, select, pre") || !e.checkVisibility()) continue;
      const label = n.data.length <= 12 && e.closest("button, a, th, summary, [role=tab]");
      // (a number with its sign and its unit; the "-" of "T9s-32s" is no sign; a bracket with what follows it)
      const words = label ? /(?<![\w-])[+−-]?\d[\d.,]*(?:%|bb)?|[A-Za-z]{2,}|[ァ-ヶー]{2,}|[（(]\S/g : /(?<![\w-])[+−-]?\d[\d.,]*(?:%|bb)?/g;
      for (const w of n.data.matchAll(words)) {
        const r = document.createRange();
        r.setStart(n, w.index);
        r.setEnd(n, w.index + w[0].length);
        const y = [...r.getClientRects()].map((x) => x.bottom);
        // (one line: the letters of a word have the same size)
        if (Math.max(...y) - Math.min(...y) > 4) out.add(`${w[0]} in "${e.textContent!.trim().slice(0, 40)}"`);
      }
    }
    return [...out];
  });

/** The tables that stick out of their box: one that is too wide for it is in a box that scrolls (components/TableBox.tsx) */
export const tablesOutside = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("table")].flatMap((e) => {
      const box = e.parentElement!;
      const px = Math.round(e.getBoundingClientRect().right - box.getBoundingClientRect().left - box.clientLeft - box.clientWidth);
      return e.checkVisibility() && px > 1 && getComputedStyle(box).overflowX === "visible" ? [`the table "${e.textContent!.trim().slice(0, 20)}" sticks out of its box by ${px}px`] : [];
    }),
  );

/** The large numbers that are wider than their box (globals.css `fit-number`: they get smaller to stay inside it) */
export const numbersOutside = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".fit-number")].flatMap((e) => {
      const r = document.createRange();
      r.selectNodeContents(e);
      const px = Math.ceil(r.getBoundingClientRect().width - e.getBoundingClientRect().width);
      return e.checkVisibility() && px > 1 ? [`"${e.textContent}" sticks out of its box by ${px}px`] : [];
    }),
  );
