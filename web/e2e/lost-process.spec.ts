import { execFileSync } from "node:child_process";
import { devices, expect, test, webkit } from "@playwright/test";
import type { BrowserServer, Page } from "@playwright/test";

// iOS ends the browser's network process while the app is in the background; the page itself lives on. WebKit then drops
// what went through that process: the open database, and the message channels made before (WebKit bug 327470), one of
// which is React's way to its next piece of work. Here the process is really ended, in a browser of the test's own.
// Only WebKit works like this, so the tests run in its project only.

/** ends the network process of `server`'s browser; false when there is none to be found (a system without `ps`) */
function endNetworkProcess(server: BrowserServer): boolean {
  const rows = execFileSync("ps", ["-eo", "pid=,ppid=,comm="], { encoding: "utf8" })
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m !== null)
    .map(([, pid, parent, name]) => ({ pid: Number(pid), parent: Number(parent), name }));
  const family = new Set([server.process().pid!]);
  for (let before = 0; before !== family.size; ) {
    before = family.size;
    for (const r of rows) if (family.has(r.parent)) family.add(r.pid);
  }
  const found = rows.filter((r) => family.has(r.pid) && /network/i.test(r.name));
  for (const r of found) process.kill(r.pid, "SIGKILL");
  return found.length > 0;
}

/** a page of the app, with everything on it loaded, whose browser then loses its network process */
async function afterTheLoss(server: BrowserServer, baseURL: string, path: string): Promise<Page> {
  const browser = await webkit.connect(server.wsEndpoint());
  const context = await browser.newContext({ ...devices["iPhone 15"], baseURL, serviceWorkers: "block" });
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.locator("main[data-ready=true]")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(endNetworkProcess(server)).toBe(true);
  return page;
}

test.describe("the network process of the browser was ended while the app was in the background", () => {
  test.skip(({ browserName }) => browserName !== "webkit", "only WebKit keeps the database and the channels in that process");
  let server: BrowserServer;
  test.beforeEach(async () => {
    server = await webkit.launchServer();
  });
  test.afterEach(() => server.close());

  test("what is saved next is kept, and shown without another tap", async ({ baseURL }) => {
    const page = await afterTheLoss(server, baseURL!, "/builder/");
    await page.getByTestId("range-text").fill("AA,KK");
    await page.getByTestId("range-import").click();
    await page.getByLabel("名前").fill("after the loss");
    await page.getByTestId("range-save").click();
    await expect(page.getByTestId("saved-ranges").getByText("after the loss")).toBeVisible();
  });

  test("the app moves on: a link opens its page, a practice round goes from hand to hand", async ({ baseURL }) => {
    const page = await afterTheLoss(server, baseURL!, "/");
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "練習" }).click();
    await page.getByTestId("start-practice").click();
    for (let i = 0; i < 3; i++) {
      await page.locator('[data-testid^="action-"]').first().click();
      await page.getByTestId("next-hand").click();
    }
    await expect(page.getByTestId("hands-count")).toContainText("3");
  });
});
