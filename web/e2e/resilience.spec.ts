import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { hydrated } from "./ready";

// Error boundaries, 404 and the offline notice: the app must never end on a blank screen.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    if (!localStorage.getItem("tessera.settings.v1")) localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true }));
  });
});

test("an exception inside a screen shows the error view inside the app, and retry recovers", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/#e2e-crash-page");
  const view = page.getByTestId("route-error");
  await expect(view).toBeVisible();
  await expect(view.getByRole("heading", { name: "問題が起きました" })).toBeVisible();
  // the navigation stays usable
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  await view.getByText("エラーの詳細（不具合の報告用）").click();
  await expect(view.getByText(/e2e crash probe \(page\)/)).toBeVisible();
  // remove the trigger, then retry renders the screen again
  await page.evaluate(() => history.replaceState(null, "", "/"));
  await view.getByRole("button", { name: "もう一度表示する" }).click();
  await expect(page.getByTestId("route-error")).toBeHidden();
  await expect(page.getByRole("link", { name: /練習/ }).first()).toBeVisible();
});

test("an exception in the app shell falls back to the global error page", async ({ page }) => {
  await page.goto("/");
  // wait for hydration: before it, the router's initial history.replaceState can drop a hash set from outside
  await expect(page.locator("main[data-ready=true]")).toBeVisible();
  await page.evaluate(() => (location.hash = "#e2e-crash-root"));
  await expect(page.getByRole("heading", { name: /問題が起きました/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /もう一度/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /ホーム/ })).toHaveAttribute("href", "/");
});

test("unknown addresses show a localized 404 with the navigation", async ({ page }) => {
  const res = await page.goto("/no-such-page/");
  expect(res?.status()).toBe(404);
  await expect(page.getByTestId("not-found")).toBeVisible();
  await expect(page.getByRole("heading", { name: "ページが見つかりません" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  await page.getByTestId("not-found").getByRole("link", { name: "練習" }).click();
  await expect(page).toHaveURL(/\/practice\/$/);
});

test("an offline notice appears and disappears with the connection", async ({ page, context }) => {
  await page.goto("/study/");
  await expect(page.locator(".cell")).toHaveCount(169);
  await expect(page.getByTestId("offline-banner")).toHaveCount(0);
  await context.setOffline(true);
  await expect(page.getByTestId("offline-banner")).toBeVisible();
  await expect(page.getByTestId("offline-banner")).toContainText("オフライン");
  await context.setOffline(false);
  await expect(page.getByTestId("offline-banner")).toHaveCount(0);
});

/**
 * The solution's last file reaches the app while the browser is telling it that something was typed: after the page's first
 * listener has heard of it, and before React's. On an iPhone's engine this happens by itself (3 of 150 times, when the text
 * was typed right after the page had opened).
 */
const solutionArrivesWithTheText = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { waiting?: boolean };
    const read = Response.prototype.arrayBuffer;
    let typed = () => {};
    const moment = new Promise<void>((resolve) => (typed = resolve));
    let unzipped = 0; // the manifest, then the first decisions
    Response.prototype.arrayBuffer = async function (this: Response) {
      const fromTheNetwork = this.url !== "";
      const bytes = await read.call(this);
      if (!fromTheNetwork && ++unzipped === 2) {
        w.waiting = true;
        await moment;
      }
      return bytes;
    };
    window.addEventListener("input", () => typed(), true);
  });

for (const [path, field, ranges] of [
  ["/builder/", "range-text", "AA,KK"],
  ["/solve/", "range-oop-text", "AA,KK"],
] as const)
  test(`what is typed at the very moment the solution arrives stays in the field: ${path}`, async ({ page }) => {
    await solutionArrivesWithTheText(page);
    await page.goto(path);
    await page.waitForFunction(() => (window as unknown as { waiting?: boolean }).waiting);
    await page.getByTestId(field).fill(ranges);
    await page.waitForTimeout(300); // the screen is drawn with the solution
    await expect(page.getByTestId(field)).toHaveValue(ranges);
  });

test("a database connection the browser has dropped is opened again: what is saved next is kept", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium lets a test drop it; the same code on every engine: src/lib/__tests__/idb.connection.test.ts");
  await page.goto("/builder/");
  await hydrated(page);
  await page.getByTestId("range-text").fill("AA,KK");
  await page.getByTestId("range-import").click();
  await page.getByTestId("range-save").click();
  await expect(page.getByTestId("saved-ranges").getByRole("listitem")).toHaveCount(1);
  // clearing the site's data closes the open connections, as iOS does with an app that was in the background
  const cdp = await context.newCDPSession(page);
  await cdp.send("Storage.clearDataForOrigin", { origin: new URL(page.url()).origin, storageTypes: "indexeddb" });
  await page.getByLabel("名前").fill("after the loss");
  await page.getByTestId("range-save").click();
  await expect(page.getByTestId("saved-ranges").getByText("after the loss")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("saved-ranges").getByText("after the loss")).toBeVisible();
});

/** the disk can be filled: a request then succeeds, and the browser aborts the transaction when it is to be written out */
const diskCanBeFull = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { diskFull?: boolean };
    for (const name of ["add", "put"] as const) {
      const real = IDBObjectStore.prototype[name];
      IDBObjectStore.prototype[name] = function (this: IDBObjectStore, ...args: Parameters<typeof real>) {
        const request = real.apply(this, args);
        if (w.diskFull) request.addEventListener("success", () => this.transaction.abort());
        return request;
      };
    }
  });
const fillDisk = (page: Page, full: boolean) => page.evaluate((full) => void ((window as unknown as { diskFull?: boolean }).diskFull = full), full);

test("a save that fails is told on the screen, until one succeeds", async ({ page }) => {
  await diskCanBeFull(page);
  await page.goto("/builder/");
  await hydrated(page);
  await page.getByTestId("range-text").fill("AA,KK");
  await page.getByTestId("range-import").click();
  const banner = page.getByTestId("save-banner");
  await fillDisk(page, true);
  await page.getByTestId("range-save").click();
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("保存できませんでした");
  await expect(page.getByTestId("saved-ranges").getByRole("listitem")).toHaveCount(0);
  await fillDisk(page, false);
  await page.getByTestId("range-save").click();
  await expect(page.getByTestId("saved-ranges").getByRole("listitem")).toHaveCount(1);
  await expect(banner).toHaveCount(0);
});

test("the notice for a failed save stays in view where the page is scrolled: after an answer, and further down", async ({ page }) => {
  await diskCanBeFull(page);
  await page.setViewportSize({ width: 375, height: 553 });
  await page.goto("/practice/");
  await page.getByTestId("start-practice").click();
  await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
  await fillDisk(page, true);
  await page.locator('[data-testid^="action-"]').first().click();
  const banner = page.getByTestId("save-banner");
  await expect(banner).toBeVisible();
  const readable = () =>
    banner.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const inside = r.top >= 0 && r.bottom <= window.innerHeight;
      return inside && [0.1, 0.5, 0.9].every((x) => e.contains(document.elementFromPoint(r.left + r.width * x, (r.top + r.bottom) / 2)));
    });
  await expect.poll(readable, { message: "after the answer" }).toBe(true);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
  await expect.poll(readable, { message: "at the end of the page" }).toBe(true);
});

const ROUTES = ["/", "/practice/", "/study/", "/study/postflop/", "/study/report/", "/analyze/", "/solve/", "/icm/", "/builder/", "/stats/", "/settings/", "/glossary/", "/roadmap/"];

test("every screen renders without console errors (hydration, nesting, runtime)", async ({ page }) => {
  test.setTimeout(90_000);
  const problems: string[] = [];
  let at = "";
  page.on("pageerror", (e) => problems.push(`${at} pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`${at} console: ${m.text()}`);
  });
  for (const r of ROUTES) {
    at = r;
    await page.goto(r);
    await expect(page.locator("main[data-ready=true]")).toBeVisible();
    await page.waitForLoadState("networkidle");
  }
  expect(problems).toEqual([]);
});
