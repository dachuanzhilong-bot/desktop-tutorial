import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { hydrated } from "./ready";

// The address of a Study screen holds the position that is shown, that of the lessons the lesson (REFACTOR_PLAN 6-9): it
// opens it, it follows it, and writing it gets in nobody's way.

test.use({ serviceWorkers: "block" }); // (its requests cannot be held back on WebKit)

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

const chosen = (page: Page, flop: number) => expect(page.getByTestId(`flop-${flop}`)).toHaveAttribute("aria-selected", "true");
const toAct = (page: Page, name: string) => expect(page.getByTestId("pf-actor")).toContainText(name, { timeout: 20_000 });
const tab = (page: Page, name: string) => page.locator("main").getByRole("link", { name, exact: true });
/** holds back what the page asks for, until the test opens the gate */
async function gate(page: Page, what: string | RegExp) {
  let open = () => {};
  const opened = new Promise<void>((ok) => (open = ok));
  await page.route(what, async (route) => {
    await opened;
    await route.continue();
  });
  return open;
}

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
  await tab(page, "保存").click();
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
  await page.goto("/learn/#potodds");
  await expect(page.getByTestId("lesson")).toContainText("25%");
  await tab(page, "レッスン").click();
  await expect(page.getByTestId("lesson-list")).toBeVisible();
  await expect(page).toHaveURL(/\/learn\/$/);
  await page.goBack();
  await expect(page.getByTestId("lesson")).toContainText("25%");
  // (a solve that is not on this device: its message stands where the solve would be)
  await page.goto("/study/postflop/#solve=none");
  const solve = page.getByRole("main").getByRole("alert");
  await expect(solve).toContainText("データがありません");
  await tab(page, "ポストフロップ").click();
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
  { name: "pre-flop", path: "/study/", at: "#d=40&p=F", own: "プリフロップ", next: "next-0", then: "#d=40&p=F-F", data: "**/solutions/cash6max-40bb/**", shown: (page: Page) => expect(page.getByTestId("study-sub")).toContainText("40bb") },
  { name: "post-flop", path: "/study/postflop/", at: "#s=srp-btn-bb&p=QsJd6s@X", own: "ポストフロップ", next: "pf-next-1", then: "#s=srp-btn-bb&p=QsJd6s@X-X", data: "**/postflop/srp-btn-bb/**", shown: (page: Page) => toAct(page, "BTN") },
];

for (const { name, path, at, own, next, then, data, shown } of SCREENS) {
  // The tab leads to the screen itself, without a position. Study was not told, took the address for one that was still to
  // be opened, and never wrote its position again.
  test(`${name}, after a tap on the open screen's own tab the address follows the position again`, async ({ page }) => {
    await page.goto(path + at);
    await shown(page);
    await tab(page, own).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await page.getByTestId(next).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(then);
  });

  // Next took a write to the address for a navigation of its own, and dropped the one that was under way.
  test(`${name}, a tap on another screen is not lost when the linked position arrives after it`, async ({ page }) => {
    const position = await gate(page, data);
    const screen = await gate(page, /\/study\/saved\/.+/);
    await page.goto(path + at, { waitUntil: "commit" });
    await hydrated(page);
    // until the position is here the address keeps it, for a reload
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash).toBe(at);
    await tab(page, "保存").click();
    position();
    await shown(page);
    await page.waitForTimeout(300);
    screen();
    await expect(page).toHaveURL(/\/study\/saved\/$/);
  });
}

// Study compared a link with the table and the depth that were chosen last, not with the ones on the screen: a position
// was not opened when another solution was still on its way.
test("pre-flop, the position asked for last is the one that is shown, whatever is still on its way", async ({ page }) => {
  const late = await gate(page, /\/solutions\/cash6max-(40|200)bb\//);
  const [sub, pot] = [page.getByTestId("study-sub"), page.getByTestId("study-pot")];
  await page.goto("/study/#d=100&p=F");
  await expect(pot).toContainText("HJ");
  // 40bb does not come; then a position of the solution that is on the screen
  await page.goto("/study/#d=40&p=F");
  await page.goto("/study/#d=100&p=F-F");
  await expect(pot).toContainText("CO");
  // 200bb does not come, and the user goes back to 100bb: the address is that of the screen again
  await page.goto("/study/#d=200&p=F");
  await page.getByTestId("depth-100").click();
  await expect.poll(() => new URL(page.url()).hash).toBe("#d=100&p=F-F");
  // 40bb is chosen and on its way; then a position in it
  await page.getByTestId("depth-40").click();
  await page.goto("/study/#d=40&p=F-F-F");
  late();
  await expect(sub).toContainText("40bb");
  await expect(pot).toContainText("BTN");
  await expect.poll(() => new URL(page.url()).hash).toBe("#d=40&p=F-F-F");
});

// The browser changes the address first, and the screen hears of it a moment later. If the screen moved in that moment it wrote its
// own position there: a page loaded again right then opened the old position (seen in CI).
test("an address that has just come in is not written over: a reload opens it", async ({ page }) => {
  await page.goto("/study/#d=100&p=root&h=0");
  await expect(page.getByTestId("hand-panel")).toContainText("AA");
  await page.evaluate(async () => {
    location.hash = "#d=100&p=root&h=168";
    document.querySelectorAll<HTMLElement>(".cell")[14].click(); // KK
    for (let i = 0; i < 10; i++) await null; // the screen has moved, and nobody has told it of the address yet
    location.reload();
  });
  await expect(page.getByTestId("hand-panel")).toContainText("22");
  await expect.poll(() => new URL(page.url()).hash).toBe("#d=100&p=root&h=168");
});

// The back button from another screen changed the address, and that screen stayed.
test("the back button leads to an address that was followed before the screen was ready", async ({ page }) => {
  const late = await gate(page, /\/solutions\//);
  await page.goto("/study/", { waitUntil: "commit" });
  await hydrated(page);
  await page.goto("/study/#d=100&p=F");
  await tab(page, "レッスン").click();
  await expect(page.getByTestId("lesson-list")).toBeVisible();
  late();
  await page.goBack();
  await expect(page.getByTestId("study-pot")).toContainText("HJ");
});

test("the history leads to an address that was left before the app had started", async ({ page }) => {
  const app = await gate(page, /\/_next\/static\/.+\.js/);
  const pot = page.getByTestId("study-pot");
  await page.goto("/study/#d=100&p=F", { waitUntil: "commit" });
  await page.goto("/study/#d=100&p=F-F", { waitUntil: "commit" });
  app();
  await expect(pot).toContainText("CO");
  await tab(page, "レッスン").click();
  await expect(page.getByTestId("lesson-list")).toBeVisible();
  await page.evaluate(() => window.history.go(-2));
  await expect(pot).toContainText("HJ");
});
