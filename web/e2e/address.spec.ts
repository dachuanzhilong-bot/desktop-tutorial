import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { hydrated } from "./ready";

// The address of a Study screen holds the position that is shown, that of the lessons the lesson (REFACTOR_PLAN 6-9): it
// opens it, it follows it, and writing it gets in nobody's way.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

const chosen = (page: Page, flop: number) => expect(page.getByTestId(`flop-${flop}`)).toHaveAttribute("aria-selected", "true");
const toAct = (page: Page, name: string) => expect(page.getByTestId("pf-actor")).toContainText(name, { timeout: 20_000 });

test("post-flop, an address followed while the screen is open is opened: a pasted link, a bookmark, the back button", async ({ page }) => {
  await page.goto("/study/postflop/#s=srp-btn-bb&p=As7d2c@root");
  await toAct(page, "BB");
  // another line of the same flop
  await page.goto("/study/postflop/#s=srp-btn-bb&p=As7d2c@X");
  await toAct(page, "BTN");
  await chosen(page, 0);
  // another scenario, and a flop that is not among the kind of boards that is shown
  await page.getByTestId("study-board").selectOption({ label: "Aハイ（4種）" });
  await expect(page.getByTestId("flop-2")).toHaveCount(0);
  await page.goto("/study/postflop/#s=3bp-btn-bb&p=QsJd6s@X");
  await chosen(page, 2);
  await toAct(page, "BTN");
  await expect(page.getByTestId("scenario-3bp-btn-bb")).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/#s=3bp-btn-bb&p=QsJd6s@X$/);
  // back to it from another screen: Next has to know the entry of the history that the followed address made
  await page.locator("main").getByRole("link", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/study\/saved\/$/);
  await expect(page.getByTestId("flop-2")).toHaveCount(0);
  await page.goBack();
  await chosen(page, 2);
  await toAct(page, "BTN");
  // the screen moves on (BTN bets), then goes back to the address before
  await page.getByTestId("pf-next-2").first().click();
  await toAct(page, "BB");
  await expect(page).toHaveURL(/#s=3bp-btn-bb&p=QsJd6s@X-B[\d.]+$/);
  await page.goBack();
  await chosen(page, 0);
  await toAct(page, "BTN");
  await expect(page).toHaveURL(/#s=srp-btn-bb&p=As7d2c@X$/);
});

// Next did not know the entry of the history that a followed address makes: the back button changed the address, and the
// other screen stayed where it was.
test("lessons, the back button leads from another screen to the lesson of a followed address", async ({ page }) => {
  await page.goto("/learn/#potodds");
  await expect(page.getByTestId("lesson")).toContainText("25%");
  await page.goto("/learn/#positions");
  await expect(page.getByTestId("lesson")).toContainText("UTG → HJ → CO → BTN → SB → BB");
  await page.getByTestId("lesson-try").first().click();
  await expect(page.getByTestId("lesson")).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId("lesson")).toContainText("UTG → HJ → CO → BTN → SB → BB");
});

// The tab of the open screen leads to the screen itself. Next put that address there and told nobody: the lesson, or the
// solve of one's own, stayed open.
test("a tap on the open screen's own tab closes a lesson, and a solve of one's own", async ({ page }) => {
  const tab = (name: string) => page.locator("main").getByRole("link", { name, exact: true });
  await page.goto("/learn/#potodds");
  await expect(page.getByTestId("lesson")).toContainText("25%");
  await tab("レッスン").click();
  await expect(page.getByTestId("lesson-list")).toBeVisible();
  await expect(page).toHaveURL(/\/learn\/$/);
  await page.goBack();
  await expect(page.getByTestId("lesson")).toContainText("25%");
  // (a solve that is not on this device: its message stands where the solve would be)
  await page.goto("/study/postflop/#solve=none");
  const solve = page.getByRole("main").getByRole("alert");
  await expect(solve).toContainText("データがありません");
  await tab("ポストフロップ").click();
  await toAct(page, "BB");
  await expect(solve).toHaveCount(0);
  await expect(page).toHaveURL(/\/study\/postflop\/$/);
});

// The link for the keyboard went to "#main": the open lesson closed, the replayer no longer found its hand.
test("the link to the content leaves the address and the screen as they are", async ({ page }) => {
  await page.goto("/learn/#potodds");
  const lesson = page.getByTestId("lesson");
  await expect(lesson).toContainText("25%");
  const skip = page.getByRole("link", { name: "本文へ移動" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(skip).not.toBeFocused();
  await page.waitForTimeout(300);
  await expect(lesson).toContainText("25%");
  await expect(page).toHaveURL(/\/learn\/#potodds$/);
  // the next stop of the Tab key is in the content
  await page.keyboard.press("Tab");
  await expect(page.getByRole("main").locator(":focus")).toHaveCount(1);
});

const SCREENS = [
  { name: "pre-flop", path: "/study/", at: "#d=40&p=F", tab: "プリフロップ", next: "next-0", then: "#d=40&p=F-F", data: "**/solutions/cash6max-40bb/**", shown: (page: Page) => expect(page.getByTestId("study-sub")).toContainText("40bb") },
  { name: "post-flop", path: "/study/postflop/", at: "#s=srp-btn-bb&p=QsJd6s@X", tab: "ポストフロップ", next: "pf-next-1", then: "#s=srp-btn-bb&p=QsJd6s@X-X", data: "**/postflop/srp-btn-bb/**", shown: (page: Page) => toAct(page, "BTN") },
];

for (const { name, path, at, tab, next, then, data, shown } of SCREENS) {
  // The tab leads to the screen itself, without a position. Study was not told, took the address for one that was still to
  // be opened, and never wrote its position again.
  test(`${name}, after a tap on the open screen's own tab the address follows the position again`, async ({ page }) => {
    await page.goto(path + at);
    await shown(page);
    await page.locator("main").getByRole("link", { name: tab, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await page.getByTestId(next).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(then);
  });

  test.describe("on a slow line", () => {
    test.use({ serviceWorkers: "block" }); // (its requests cannot be held back on WebKit)

    // Next took a write to the address for a navigation of its own, and dropped the one that was under way.
    test(`${name}, a tap on another screen is not lost when the linked position arrives after it`, async ({ page }) => {
      const gate = () => {
        let open = () => {};
        const opened = new Promise<void>((ok) => (open = ok));
        return { open, opened };
      };
      const [position, screen] = [gate(), gate()];
      await page.route(data, async (route) => { await position.opened; await route.continue(); });
      await page.route(/\/study\/saved\/.+/, async (route) => { await screen.opened; await route.continue(); });
      await page.goto(path + at, { waitUntil: "commit" });
      await hydrated(page);
      // until the position is here the address keeps it, for a reload
      await page.waitForTimeout(300);
      expect(new URL(page.url()).hash).toBe(at);
      await page.locator("main").getByRole("link", { name: "保存", exact: true }).click();
      position.open();
      await shown(page);
      await page.waitForTimeout(300);
      screen.open();
      await expect(page).toHaveURL(/\/study\/saved\/$/);
    });
  });
}
