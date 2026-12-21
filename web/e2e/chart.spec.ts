import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// docs/17 G20: the preflop chart of Study as a picture – saved (downloaded, or the share sheet on a phone) and printed.
// The pure parts (the model, the wrapping, the layout) are checked in chartImage.test.ts.

const SPOT = "/study/#d=100&p=F-F-F-R2.5-F"; // BB facing a BTN open: fold, call, 3-bet to 9, 3-bet to 11

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    if (!localStorage.getItem("tessera.settings.v1")) localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true }));
  });
});

/** size of a PNG and how many of its pixels have exactly each of the given colours */
async function inspect(page: Page, png: Buffer, colors: Record<string, string>) {
  return page.evaluate(
    async ({ b64, colors }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const hex = (i: number) => "#" + [d[i], d[i + 1], d[i + 2]].map((v) => v.toString(16).padStart(2, "0")).join("");
      const counts: Record<string, number> = {};
      const want = new Map(Object.entries(colors).map(([k, v]) => [v.toLowerCase(), k]));
      for (const k of Object.keys(colors)) counts[k] = 0;
      for (let i = 0; i < d.length; i += 4) {
        const k = want.get(hex(i));
        if (k) counts[k]++;
      }
      return { width: c.width, height: c.height, corner: hex(0), counts };
    },
    { b64: png.toString("base64"), colors },
  );
}

async function tokens(page: Page) {
  return page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    // as #rrggbb (the built CSS may shorten #ffffff to #fff)
    const ctx = document.createElement("canvas").getContext("2d")!;
    const v = (n: string) => {
      ctx.fillStyle = css.getPropertyValue(n).trim();
      return String(ctx.fillStyle);
    };
    return { paper: v("--paper"), fold: v("--fold"), call: v("--call"), raise1: v("--raise-1"), raise2: v("--raise-2") };
  });
}

test.describe("the chart as a picture", () => {
  test("Save as image downloads a PNG of the chart on white paper, in the dark theme too", async ({ page, context }) => {
    // no share sheet: the picture is downloaded
    await context.addInitScript(() => Object.defineProperty(navigator, "share", { value: undefined }));
    await page.goto(SPOT);
    await page.waitForSelector(".cell");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const button = page.getByTestId("chart-image");
    await expect(button).toHaveText(/画像で保存/);
    const [dl] = await Promise.all([page.waitForEvent("download"), button.click()]);
    expect(dl.suggestedFilename()).toBe("tessera-6max-100bb-F-F-F-R2.5-F.png");
    const png = readFileSync((await dl.path())!);
    // a PNG file
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const t = await tokens(page);
    const p = await inspect(page, png, { fold: t.fold, call: t.call, raise1: t.raise1, raise2: t.raise2 });
    expect(p.width).toBe(1080);
    expect(p.height).toBeGreaterThan(1080);
    expect(p.height).toBeLessThan(1600);
    // white paper whatever the theme
    expect(p.corner).toBe(t.paper.toLowerCase());
    // every action has its swatch in the legend; fold, call and the larger 3-bet fill many cells (the 3-bet to 9 is
    // about 0% here). A cell is 73 x 73 px; raise and call carry the pattern, so not every pixel is the plain colour.
    for (const k of ["fold", "call", "raise1", "raise2"] as const) expect(p.counts[k], k).toBeGreaterThan(200);
    for (const k of ["fold", "call", "raise2"] as const) expect(p.counts[k], k).toBeGreaterThan(5000);
  });

  test("on a touch screen that can share files, the picture goes to the share sheet", async ({ page, context, isMobile }) => {
    test.skip(!isMobile, "the share sheet is for touch screens");
    await context.addInitScript(() => {
      const w = window as unknown as { __shared: { name: string; type: string; size: number; title?: string }[] };
      w.__shared = [];
      Object.defineProperty(navigator, "canShare", { value: (d: ShareData) => !!d.files?.length });
      Object.defineProperty(navigator, "share", {
        value: async (d: ShareData) => {
          for (const f of d.files ?? []) w.__shared.push({ name: f.name, type: f.type, size: f.size, title: d.title });
        },
      });
    });
    await page.goto(SPOT);
    await page.waitForSelector(".cell");
    let downloads = 0;
    page.on("download", () => downloads++);
    await page.getByTestId("chart-image").click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared.length)).toBe(1);
    const shared = await page.evaluate(() => (window as unknown as { __shared: { name: string; type: string; size: number; title?: string }[] }).__shared[0]);
    expect(shared.name).toBe("tessera-6max-100bb-F-F-F-R2.5-F.png");
    expect(shared.type).toBe("image/png");
    expect(shared.size).toBeGreaterThan(20_000);
    expect(shared.title).toBe("BB · オープンへの対応");
    expect(downloads).toBe(0);
  });

  test("Print prints only the picture, then takes it away", async ({ page, context }) => {
    await context.addInitScript(() => {
      const w = window as unknown as { __printed: number };
      w.__printed = 0;
      window.print = () => {
        w.__printed++;
      };
    });
    await page.goto(SPOT);
    await page.waitForSelector(".cell");
    await page.getByTestId("chart-print").click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
    await expect(page.locator("html")).toHaveAttribute("data-print", "chart");
    const sheet = page.getByTestId("print-chart");
    // on screen nothing changes; on paper the picture is the only thing
    await expect(sheet).toBeHidden();
    await expect(page.locator("main")).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(sheet).toBeVisible();
    await expect(page.locator("main")).toBeHidden();
    const img = sheet.locator("img");
    expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1080);
    await expect(img).toHaveAttribute("alt", "BB · オープンへの対応");
    // after printing
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await expect(sheet).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-print", "chart");
    await page.emulateMedia({ media: "screen" });
    await expect(page.locator("main")).toBeVisible();
  });

  test("in English the two buttons are in English", async ({ page, context }) => {
    await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true, lang: "en" })));
    await context.addInitScript(() => Object.defineProperty(navigator, "share", { value: undefined }));
    await page.goto(SPOT);
    await page.waitForSelector(".cell");
    await expect(page.getByTestId("chart-image")).toHaveText(/Save as image/);
    await expect(page.getByTestId("chart-print")).toHaveText(/Print/);
  });
});
