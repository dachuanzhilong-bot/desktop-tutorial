import { expect, test } from "@playwright/test";

// docs/17 G19: practising at several tables at once. Each table asks its own questions; the keyboard answers the first
// table that is waiting; the count and the summary add up all tables. lib/practice/multi.ts is checked in multi.test.ts.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

test("two tables: each asks, the keyboard goes to the waiting table, the answers add up", async ({ page, isMobile }) => {
  // the big blind facing an open: every question can be folded (F)
  await page.goto("/practice/#seat=5&spot=vsOpen");
  await page.getByTestId("tables-2").click();
  await expect(page.getByTestId("tables-2")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("start-practice").click();

  const multi = page.getByTestId("multi-session");
  await expect(multi).toBeVisible();
  const t1 = page.getByTestId("table-1");
  const t2 = page.getByTestId("table-2");
  await expect(page.getByTestId("session")).toHaveCount(2);
  await expect(t1.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
  await expect(t2.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
  await expect(t1).toHaveAttribute("data-keyboard", "true");
  await expect(t2).toHaveAttribute("data-keyboard", "false");

  // side by side on a wide screen, one above the other on a phone
  const b1 = (await t1.boundingBox())!;
  const b2 = (await t2.boundingBox())!;
  if (isMobile) expect(b2.y).toBeGreaterThan(b1.y + b1.height - 1);
  else expect(Math.abs(b2.y - b1.y)).toBeLessThan(2);

  // F folds at table 1 only; the keyboard moves on to table 2, which is still waiting
  await page.keyboard.press("f");
  await expect(t1.getByTestId("session")).toHaveAttribute("data-phase", "answered");
  await expect(t2.getByTestId("session")).toHaveAttribute("data-phase", "asking");
  await expect(t2).toHaveAttribute("data-keyboard", "true");
  await expect(page.getByTestId("hands-count")).toContainText("1");

  // the next button of table 1 does not take the focus away (Enter belongs to the table with the keyboard)
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null)).not.toBe("next-hand");

  // a tap answers at the table tapped
  await t2.getByTestId("action-0").click();
  await expect(t2.getByTestId("session")).toHaveAttribute("data-phase", "answered");
  await expect(page.getByTestId("hands-count")).toContainText("2");

  // nothing is waiting now: Enter goes on at the first table showing a result
  await expect(t1).toHaveAttribute("data-keyboard", "true");
  await page.keyboard.press("Enter");
  await expect(t1.getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
  await expect(t2.getByTestId("session")).toHaveAttribute("data-phase", "answered");

  // finishing shows one summary of both tables
  await page.getByTestId("finish").click();
  await expect(page.getByTestId("summary")).toBeVisible();
  await expect(page.getByTestId("summary")).toContainText("2");
  await expect(page.getByTestId("multi-session")).toHaveCount(0);
});

test("four tables, and one table is the usual screen", async ({ page }) => {
  await page.goto("/practice/#seat=5&spot=vsOpen");
  await page.getByTestId("tables-4").click();
  await page.getByTestId("start-practice").click();
  await expect(page.getByTestId("session")).toHaveCount(4);
  for (let i = 1; i <= 4; i++) await expect(page.getByTestId(`table-${i}`).getByTestId("session")).toHaveAttribute("data-phase", "asking", { timeout: 20_000 });
  // finishing before any answer goes back to the setup
  await page.getByTestId("finish").click();
  await expect(page.getByTestId("start-practice")).toBeVisible();
  // the choice is not kept: the setup starts at one table, which is the screen as before
  await expect(page.getByTestId("tables-1")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("start-practice").click();
  await expect(page.getByTestId("session")).toHaveCount(1);
  await expect(page.getByTestId("multi-session")).toHaveCount(0);
});
