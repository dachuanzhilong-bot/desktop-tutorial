import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { H_BAD_3BET, H_CO_OPEN } from "../src/lib/__tests__/fixtures/hands";
import { brokenTexts, numbersOutside, tablesOutside, tooWide } from "./layout";

// One-handed phone use: tap targets, practice within two taps, nothing hidden under the tab bar.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    if (!localStorage.getItem("tessera.settings.v1")) localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true }));
  });
});

const ROUTES = ["/", "/practice/", "/study/", "/study/postflop/", "/study/report/", "/study/saved/", "/learn/", "/analyze/", "/solve/", "/icm/", "/equity/", "/odds/", "/builder/", "/stats/", "/settings/", "/glossary/", "/roadmap/"];

/**
 * Every control is at least 44 x 44 CSS px, except (WCAG 2.5.8 allows these, all >= 24px):
 *  - the 169 cells of a 13x13 chart and the 52-card picker (they have to fit a phone screen; arrow keys / drag work too)
 *  - words inside a sentence (glossary terms, inline links)
 */
async function smallTargets(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    const els = document.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea, summary, [role="button"], [role="switch"], [role="tab"]');
    for (const el of els) {
      if (el.closest("[inert], [hidden], dialog:not([open])")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (el.matches(".cell") || el.closest(".grid13, [data-card-picker]")) continue;
      // visually hidden until focused (skip link) / the real target is the surrounding label (file input)
      if (el.matches(".sr-only") && (el.tagName === "A" || el.closest("label"))) continue;
      // a glossary word inside running text
      if (el.matches("button.cursor-help")) continue;
      if (el.tagName === "A" && el.closest("p, li, dd") && style.display === "inline") continue;
      if (el.matches("input[type=checkbox], input[type=radio]") && el.closest("label")) {
        const l = el.closest("label")!.getBoundingClientRect();
        if (l.height >= 43.5) continue;
      }
      // a switch may draw small but must have a 44px hit area (::after) – measure that instead
      if (el.getAttribute("role") === "switch") {
        const a = getComputedStyle(el, "::after");
        if (a.content !== "none" && a.position === "absolute") continue;
      }
      if (r.height < 43.5 || r.width < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  });
}

test("every control on every screen is at least 44px (documented exceptions aside)", async ({ page }) => {
  test.setTimeout(90_000);
  const all: string[] = [];
  for (const r of ROUTES) {
    await page.goto(r);
    await expect(page.locator("main[data-ready=true]")).toBeVisible();
    await page.waitForLoadState("networkidle");
    all.push(...(await smallTargets(page)).map((s) => `${r}: ${s}`));
  }
  expect(all).toEqual([]);
});

test("practice starts in two taps from anywhere, without scrolling", async ({ page, isMobile }) => {
  for (const from of ["/study/", "/settings/"]) {
    await page.goto(from);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "練習" }).click(); // tap 1
    const start = page.getByTestId("start-practice");
    await expect(start).toBeInViewport({ ratio: 1 });
    if (isMobile) {
      // not covered by the tab bar
      const nav = await page.getByRole("navigation", { name: "Primary" }).boundingBox();
      const b = await start.boundingBox();
      expect(b!.y + b!.height).toBeLessThanOrEqual(nav!.y + 1);
    }
  }
  await page.getByTestId("start-practice").click(); // tap 2
  await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 20_000 });
});

test("a tab tapped while a screen is still loading its data is not lost", async ({ page }) => {
  // regression: the deep-link hash written after the data arrived used to cancel the pending navigation
  for (const from of ["/study/", "/study/postflop/"]) {
    for (let i = 0; i < 3; i++) {
      await page.goto(from);
      await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "練習" }).click();
      await expect(page).toHaveURL(/\/practice\/$/);
    }
  }
});

test("no screen is wider than the device (no sideways page scroll)", async ({ page }) => {
  test.setTimeout(90_000);
  const wide: string[] = [];
  for (const r of ROUTES) {
    await page.goto(r);
    await expect(page.locator("main[data-ready=true]")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const px = await tooWide(page);
    if (px > 1) wide.push(`${r}: ${px}px wider than the screen`);
  }
  expect(wide).toEqual([]);
});

/**
 * `overflow-wrap: anywhere` (globals.css, until 2026-12-25) let everything in a row shrink to the width of one letter: on a
 * phone of 360px "100" stood as "10" over "0", and スキップ, クリア, フォールド took two or three lines. Looked at on two
 * phones, in the normal and the two larger text sizes of the settings (A+, A++).
 */
async function faultsOnNarrowPhones(page: Page, where: string) {
  const all: string[] = [];
  for (const width of [393, 360]) {
    await page.setViewportSize({ width, height: 668 });
    for (const scale of [1.3, 1.15, 1]) {
      const tabs = await page.evaluate(async (x) => {
        document.documentElement.style.setProperty("--text-scale", String(x));
        await new Promise(requestAnimationFrame);
        // (the bar with the tabs is fixed: Chromium does not count it into the width of the page)
        const ends = [...document.querySelectorAll('nav[aria-label="Primary"] a, nav[aria-label="Primary"] a *')].map((e) => e.getBoundingClientRect().right);
        return Math.round(Math.max(0, ...ends) - document.documentElement.clientWidth);
      }, scale);
      const wide = Math.max(tabs, await tooWide(page));
      const faults = [...(wide > 1 ? [`${wide}px wider than the screen`] : []), ...(await brokenTexts(page)), ...(await numbersOutside(page)), ...(await tablesOutside(page))];
      all.push(...faults.map((x) => `${where}, ${width}px, text x${scale}: ${x}`));
    }
  }
  return all;
}

test("on a narrow phone nothing is broken or too wide, in large text too: every screen", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const all: string[] = [];
  await page.setViewportSize({ width: 360, height: 668 });
  for (const r of ROUTES) {
    await page.goto(r);
    await expect(page.locator("main[data-ready=true]")).toBeVisible();
    await page.waitForLoadState("networkidle");
    all.push(...(await faultsOnNarrowPhones(page, r)));
  }
  // the first visit
  const first = await browser.newPage({ viewport: { width: 360, height: 668 }, locale: "ja-JP" });
  await first.goto("/");
  await expect(first.getByTestId("onboarding")).toBeVisible();
  all.push(...(await faultsOnNarrowPhones(first, "the first visit")));
  await first.close();
  expect(all).toEqual([]);
});

test("on a narrow phone nothing is broken or too wide, in large text too: what opens on a screen", async ({ page }) => {
  test.setTimeout(120_000);
  const all: string[] = [];
  const look = async (where: string) => void all.push(...(await faultsOnNarrowPhones(page, where)));
  await page.setViewportSize({ width: 360, height: 668 });
  // a hand of the chart: its numbers, and what each action wins
  await page.goto("/study/#p=R2.5");
  await page.locator(".cell").filter({ hasText: /^T9s/ }).first().click();
  await expect(page.getByTestId("ev-compare")).toBeVisible();
  await look("a hand of the chart");
  // three hands and a board: the buttons that take a hand or the board away
  await page.goto("/equity/");
  await page.getByTestId("equity-add").click();
  await page.getByTestId("pick-Kd").click();
  await look("the equity of three hands on a board");
  // two tables, a random number to follow
  await page.goto("/practice/#seat=5&spot=vsOpen");
  await page.getByTestId("toggle-rng").click();
  await page.getByTestId("tables-2").click();
  await page.getByTestId("start-practice").click();
  await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 20_000 });
  await look("two tables with random numbers");
  await page.locator('[data-testid^="action-"]').first().click();
  await expect(page.getByTestId("grade").first()).toBeVisible();
  await look("an answer");
  await page.getByTestId("finish").click();
  await expect(page.getByTestId("summary")).toBeVisible();
  await look("the summary");
  await page.goto("/stats/");
  await expect(page.getByTestId("heatmap")).toBeVisible();
  await look("the statistics of an answer");
  // a hand played, with what each action would have won
  await page.goto("/analyze/");
  await page.getByTestId("hh-file").setInputFiles({ name: "h.txt", mimeType: "text/plain", buffer: Buffer.from([H_CO_OPEN, H_BAD_3BET].join("\n\n\n")) });
  const played = page.getByTestId("hh-hand").first();
  await played.locator("summary").first().click();
  await expect(played.locator("table").first()).toBeVisible();
  await look("a hand played");
  await page.goto("/icm/");
  await page.getByTestId("icm-acc-fast").click();
  await page.getByTestId("icm-run").click();
  await expect(page.getByTestId("icm-equity")).toBeVisible({ timeout: 60_000 });
  await look("the result of an ICM solve");
  expect(all).toEqual([]);
});
