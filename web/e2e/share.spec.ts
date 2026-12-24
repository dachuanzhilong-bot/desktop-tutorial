/** the share button of Study (REFACTOR_PLAN 5-7, docs/17 G8); the choice between the share sheet and copying is checked in share.test.ts */
import { expect, test } from "@playwright/test";
import type { BrowserContext } from "@playwright/test";

/** (writing after a tap needs no permission on WebKit, and it does not know one) */
const allowClipboard = (context: BrowserContext, origin?: string) =>
  context.grantPermissions(context.browser()?.browserType().name() === "webkit" ? ["clipboard-read"] : ["clipboard-read", "clipboard-write"], { origin });

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

test.describe("share a position", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("copies the link of the position with its hand; the link opens the same position", async ({ page, context, baseURL }) => {
    // no share sheet here: the link is copied
    await context.addInitScript(() => Object.defineProperty(navigator, "share", { value: undefined }));
    await allowClipboard(context, baseURL);
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await expect(page.locator(".cell")).toHaveCount(169);
    // T9s (class 57)
    await page.locator('[data-cls="57"]').click();
    await page.getByTestId("share-position").click();
    await expect(page.getByTestId("share-status")).toHaveText("リンクをコピーしました");
    const url = await page.evaluate(() => navigator.clipboard.readText());
    expect(url).toBe(`${baseURL}/study/#d=100&p=F-F-F-R2.5-F&h=57`);
    const sub = await page.getByTestId("study-sub").textContent();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // the link, opened afresh, shows the same position and hand
    const other = await context.newPage();
    await other.goto(url);
    await expect(other.locator(".cell")).toHaveCount(169);
    await expect(other.getByTestId("study-sub")).toHaveText(sub ?? "");
    await expect(other.locator('[data-cls="57"]')).toHaveAttribute("data-selected", "true");
  });

  test("when copying fails, the link is shown to copy by hand", async ({ page, context }) => {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "share", { value: undefined });
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) } });
    });
    await page.goto("/study/postflop/#s=srp-btn-bb&f=2&n=0");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("share-position").click();
    await expect(page.getByTestId("share-status")).toContainText("コピーできませんでした");
    const link = page.getByTestId("share-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveValue(/\/study\/postflop\/#s=srp-btn-bb&p=/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("works in English", async ({ page, context, baseURL }) => {
    await context.addInitScript(() => Object.defineProperty(navigator, "share", { value: undefined }));
    await allowClipboard(context, baseURL);
    await page.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await page.goto("/study/#d=100&p=F-F-F-R2.5-F");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("share-position").click();
    await expect(page.getByTestId("share-status")).toHaveText("Link copied");
  });
});
