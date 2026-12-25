import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * Opened from the Home Screen of an iPhone, the page also lies under the status bar (clock, Dynamic Island, battery) and
 * under the home indicator: `statusBarStyle: "black-translucent"` with `viewport-fit=cover` (app/layout.tsx). The device
 * says how much with env(safe-area-inset-*). What is read or tapped has to keep clear of both (docs/12).
 */
test.skip(({ browserName }) => browserName !== "chromium", "only Chromium lets a test set the insets");

type Insets = { top: number; bottom: number; left: number; right: number };
const PORTRAIT = { width: 393, height: 852, insets: { top: 59, bottom: 34, left: 0, right: 0 } }; // an iPhone 15
const LANDSCAPE = { width: 852, height: 393, insets: { top: 0, bottom: 21, left: 59, right: 59 } };
const IPAD = { width: 1180, height: 820, insets: { top: 24, bottom: 20, left: 0, right: 0 } };

async function openedFromHomeScreen(page: Page, { width, height, insets }: { width: number; height: number; insets: Insets }, theme = "dark") {
  await page.setViewportSize({ width, height });
  await page.addInitScript((theme) => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, theme })), theme);
  const cdp = await page.context().newCDPSession(page);
  const { top, bottom, left, right } = insets;
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top, topMax: top, bottom, bottomMax: bottom, left, leftMax: left, right, rightMax: right } });
}

/** the texts and controls that reach into the edges of the screen that the device covers */
const covered = (page: Page, { top, bottom, left, right }: Insets) =>
  page.evaluate(
    ({ top, bottom, left, right }) => {
      const out: string[] = [];
      for (const e of document.querySelectorAll<HTMLElement>("main *, nav *")) {
        const text = [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
        if (!text && !e.matches("a[href], button, input, select, textarea, [role=img]")) continue;
        if (!e.checkVisibility({ visibilityProperty: true }) || e.closest(".sr-only, .sr-only-live")) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.top >= window.innerHeight || r.bottom <= 0) continue;
        const inNav = !!e.closest("nav[aria-label=Primary]");
        // (a row that scrolls sideways, like the tabs, runs on to the edge of the screen)
        let row = e.parentElement;
        while (row && !(row.scrollWidth > row.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(row).overflowX))) row = row.parentElement;
        const sides = [
          top > 0 && r.top < top && "the status bar",
          // (the page itself scrolls on under the home indicator: only what stays there counts)
          inNav && r.bottom > window.innerHeight - bottom && "the home indicator",
          !row && ((left > 0 && r.left < left) || (right > 0 && r.right > document.documentElement.clientWidth - right)) && "the side",
        ].filter(Boolean);
        for (const s of sides) out.push(`${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 24)} is under ${s}`);
      }
      return [...new Set(out)];
    },
    { top, bottom, left, right },
  );

const ROUTES = ["/", "/practice/", "/study/", "/study/postflop/", "/study/report/", "/study/saved/", "/learn/", "/analyze/", "/solve/", "/icm/", "/equity/", "/odds/", "/builder/", "/stats/", "/settings/", "/glossary/", "/roadmap/"];

for (const [name, device] of Object.entries({ "an iPhone": PORTRAIT, "an iPhone on its side": LANDSCAPE, "an iPad": IPAD })) {
  test(`opened from the Home Screen of ${name}, no screen starts under the edges the device covers`, async ({ page }) => {
    test.setTimeout(90_000);
    await openedFromHomeScreen(page, device);
    const faults: string[] = [];
    for (const r of ROUTES) {
      await page.goto(r);
      await expect(page.locator("main[data-ready=true]")).toBeVisible();
      await page.waitForLoadState("networkidle");
      faults.push(...(await covered(page, device.insets)).map((f) => `${r}: ${f}`));
    }
    expect(faults).toEqual([]);
  });
}

for (const [mode, hash] of [["pre-flop", ""], ["post-flop", "#mode=postSpot&scenario=srp-btn-bb&flop=0"]] as const) {
  test(`${mode} practice, opened from the Home Screen: all of a question lies between the status bar and the home indicator`, async ({ page }) => {
    await openedFromHomeScreen(page, PORTRAIT);
    await page.goto(`/practice/${hash}`);
    await page.getByTestId("start-practice").click();
    const answers = page.locator('[data-testid^="action-"]');
    await expect(answers.first()).toBeVisible({ timeout: 25_000 });
    const box = await page.getByTestId("session").boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(59);
    expect(box!.y + box!.height).toBeLessThanOrEqual(852 - 34);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
  });
}

for (const theme of ["dark", "light"]) {
  test(`${theme} colours: what scrolls under the status bar does not run through the clock, and its white letters stay readable`, async ({ page }) => {
    await openedFromHomeScreen(page, PORTRAIT, theme);
    await page.goto("/settings/");
    await expect(page.locator("main[data-ready=true]")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 400));
    expect(await page.evaluate(() => window.scrollY)).toBe(400);
    const bar = page.getByTestId("status-bar");
    const box = await bar.boundingBox();
    expect(box).toEqual({ x: 0, y: 0, width: 393, height: 59 });
    // on top of the page, opaque, and dark enough for white text in both themes
    const paint = await bar.evaluate((e) => {
      const { zIndex, backgroundColor, opacity } = getComputedStyle(e);
      const canvas = document.createElement("canvas").getContext("2d")!;
      canvas.fillStyle = backgroundColor;
      canvas.fillRect(0, 0, 1, 1);
      return { above: Number(zIndex) >= 40, opacity, rgba: [...canvas.getImageData(0, 0, 1, 1).data] };
    });
    expect(paint.above).toBe(true);
    expect([paint.opacity, paint.rgba[3]]).toEqual(["1", 255]);
    expect(Math.max(...paint.rgba.slice(0, 3))).toBeLessThan(80);
    // a tap there still reaches the page (the device itself scrolls to the top on it)
    expect(await page.evaluate(() => document.elementFromPoint(20, 30)?.getAttribute("data-testid"))).not.toBe("status-bar");
  });
}

test("in a browser tab, where the device covers nothing, the bar takes no room", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
  await page.goto("/settings/");
  await expect(page.locator("main[data-ready=true]")).toBeVisible();
  expect(await page.getByTestId("status-bar").evaluate((e) => e.getBoundingClientRect().height)).toBe(0);
});
