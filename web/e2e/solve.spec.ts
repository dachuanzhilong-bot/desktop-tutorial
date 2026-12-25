import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { exceptionsOf, failNextWorker } from "./network";
import { hydrated } from "./ready";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true }));
  });
});

/** the first visit fills both ranges from the preflop solution; wait for that before typing over them */
async function presetsLoaded(page: Page) {
  await expect(page.getByTestId("range-oop-size")).not.toContainText("0コンボ", { timeout: 15_000 });
  await expect(page.getByTestId("range-ip-size")).not.toContainText("0コンボ");
}

/** in a list of saved things: "delete" asks first, "no" keeps it, "yes" deletes it */
async function deletesAfterAsking(page: Page, list: Locator) {
  const items = list.getByRole("listitem");
  await expect(items).toHaveCount(1);
  await items.getByTestId("delete").dblclick(); // the second tap takes the question back
  await expect(items.getByText("削除しますか？")).toHaveCount(0);
  await items.getByTestId("delete").click();
  await expect(items.getByText("削除しますか？")).toBeVisible();
  await items.getByRole("button", { name: "やめる" }).click();
  await expect(items.getByText("削除しますか？")).toHaveCount(0);
  await expect(items.getByTestId("delete")).toBeFocused();
  await items.getByTestId("delete").click();
  await items.getByTestId("delete-yes").click();
  await expect(items).toHaveCount(0);
  await page.reload();
  await expect(items).toHaveCount(0);
}

async function centre(page: Page, cls: number) {
  const box = await page.locator(`[data-cls="${cls}"]`).first().boundingBox();
  if (!box) throw new Error("cell not visible");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe("range builder", () => {
  test("drag-paints cells, edits the text, compares with GTO and saves", async ({ page }) => {
    await page.goto("/builder/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await expect(page.getByTestId("builder-stats")).toContainText("0コンボ");

    // drag over AA ... ATs
    await page.locator('[data-cls="0"]').scrollIntoViewIfNeeded();
    const a = await centre(page, 0);
    const b = await centre(page, 4);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId("builder-stats")).toContainText("22コンボ");
    await expect(page.getByTestId("range-text")).toHaveValue("AA,ATs+");

    // the 50% brush paints a mixed cell
    await page.getByTestId("brush-50").click();
    const k = await centre(page, 14); // KK
    await page.mouse.click(k.x, k.y);
    await expect(page.getByTestId("range-text")).toHaveValue("AA,ATs+,KK:0.5");
    await expect(page.getByTestId("builder-stats")).toContainText("25コンボ");

    // tapping a painted cell with the same brush erases it again
    await page.mouse.click(k.x, k.y);
    await expect(page.getByTestId("range-text")).toHaveValue("AA,ATs+");

    // text import
    await page.getByTestId("range-text").fill("KK+,AKs");
    await page.getByTestId("range-import").click();
    await expect(page.getByTestId("builder-stats")).toContainText("16コンボ");
    await page.getByTestId("range-text").fill("QQ+,zzz");
    await page.getByTestId("range-import").click();
    await expect(page.getByRole("alert").filter({ hasText: "zzz" })).toBeVisible();

    // compare with the BTN open range
    await page.getByTestId("builder-clear").click();
    await page.getByTestId("range-text").fill("22+,A2s+,K9s+,QTs+,JTs,ATo+,KJo+");
    await page.getByTestId("range-import").click();
    await page.getByTestId("ref-select").selectOption("btn-open");
    await expect(page.getByTestId("compare")).toBeVisible();
    await expect(page.getByTestId("compare")).toContainText("一致度");

    // save and list
    await page.getByLabel("名前").fill("my range");
    await page.getByTestId("range-save").click();
    await expect(page.getByTestId("saved-ranges")).toContainText("my range");
  });

  test("a saved range is deleted only after a question", async ({ page }) => {
    await page.goto("/builder/");
    await hydrated(page.getByTestId("range-text"));
    await page.getByTestId("range-text").fill("QQ+");
    await page.getByTestId("range-import").click();
    await page.getByTestId("range-save").click();
    await deletesAfterAsking(page, page.getByTestId("saved-ranges"));
  });

  test("undo / redo: buttons and keyboard, one drag = one step", async ({ page }) => {
    await page.goto("/builder/");
    await expect(page.locator(".cell")).toHaveCount(169);
    const undo = page.getByTestId("builder-undo");
    const redo = page.getByTestId("builder-redo");
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();

    await page.locator('[data-cls="0"]').scrollIntoViewIfNeeded();
    const a = await centre(page, 0);
    const b = await centre(page, 4);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    await page.getByTestId("builder-clear").click();
    await expect(page.getByTestId("builder-stats")).toContainText("0コンボ");

    await undo.click();
    await expect(page.getByTestId("range-text")).toHaveValue("AA,ATs+");
    await undo.click();
    await expect(page.getByTestId("range-text")).toHaveValue("");
    await expect(undo).toBeDisabled();
    await redo.click();
    await expect(page.getByTestId("range-text")).toHaveValue("AA,ATs+");

    // keyboard (outside text fields): Ctrl+Z / Ctrl+Shift+Z
    await page.locator("h1").click();
    await page.keyboard.press("Control+Z");
    await expect(page.getByTestId("range-text")).toHaveValue("");
    await page.keyboard.press("Control+Shift+Z");
    await expect(page.getByTestId("range-text")).toHaveValue("AA,ATs+");
    await page.keyboard.press("Control+Shift+Z");
    await expect(page.getByTestId("builder-stats")).toContainText("0コンボ");
  });

  test("sends the range to the Solve screen", async ({ page }) => {
    await page.goto("/builder/");
    await hydrated(page.getByTestId("range-text"));
    await page.getByTestId("range-text").fill("AA,KK");
    await page.getByTestId("range-import").click();
    await page.getByTestId("use-oop").click();
    await expect(page).toHaveURL(/\/solve\/?$/);
    await expect(page.getByTestId("range-oop-text")).toHaveValue("KK+");
  });
});

test.describe("solve", () => {
  test("solves a river spot in the browser, locks a node, saves and opens it in Study", async ({ page }) => {
    await page.goto("/solve/");
    await expect(page.getByTestId("solve-run")).toBeVisible();
    await presetsLoaded(page);

    // board: K 7 2 9 3 (river)
    await page.getByRole("button", { name: "クリア" }).click();
    for (const c of ["Ks", "7d", "2c", "9h", "3s"]) await page.getByTestId(`pick-${c}`).click();
    await expect(page.getByTestId("board-count")).toContainText("5/5");

    await page.getByTestId("range-oop-text").fill("QQ,JJ,TT,AQs,AJs,KQs,KJs,QJs,JTs");
    await page.getByTestId("range-ip-text").fill("AA,KK,77,22,A5s,A4s,A3s,98s,87s,76s,65s");
    await page.getByTestId("pot-input").fill("10");
    await page.getByTestId("stack-input").fill("30");
    await page.getByTestId("acc-draft").click();

    await page.getByTestId("solve-run").click();
    await expect(page.getByTestId("solve-result")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("solve-exploit")).toContainText("Exploitability");
    await expect(page.getByTestId("solve-result").locator(".cell")).toHaveCount(169);
    await expect(page.getByTestId("approx-note")).toHaveCount(0); // five cards are known: no card was sampled

    // node lock: force the first player to check with the whole range
    await expect(page.getByTestId("lock-panel")).toBeVisible();
    await page.getByTestId("lock-slider-0").focus();
    await page.getByTestId("lock-slider-0").press("End");
    await page.getByTestId("lock-apply").click();
    await expect(page.getByTestId("lock-badge")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("lock-list")).toBeVisible();
    // unlock again
    await page.getByTestId("lock-unlock").click();
    await expect(page.getByTestId("lock-badge")).toHaveCount(0, { timeout: 60_000 });

    // save + open in Study
    await page.getByLabel("名前").fill("river test");
    await page.getByTestId("solve-open-study").click();
    await expect(page).toHaveURL(/study\/postflop\/#solve=/);
    await expect(page.getByTestId("saved-title")).toContainText("river test");
    await expect(page.locator(".cell")).toHaveCount(169);

    // it also shows up in the list on the Solve screen
    await page.goto("/solve/");
    await expect(page.getByTestId("saved-solves")).toContainText("river test");
  });

  // The record was made of the fields as they were when "save" was tapped: the solution of one board under the name, pot
  // and ranges of the next one.
  test("a result is saved with the inputs it was solved from, whatever the fields say by then", async ({ page }) => {
    await page.goto("/solve/");
    await presetsLoaded(page);
    const board = async (cards: string[]) => {
      await page.getByRole("button", { name: "クリア" }).click();
      for (const c of cards) await page.getByTestId(`pick-${c}`).click();
    };
    await board(["Ks", "7d", "2c", "9h", "3s"]);
    await page.getByTestId("range-oop-text").fill("QQ,JJ,TT");
    await page.getByTestId("range-ip-text").fill("AA,KK,A5s");
    await page.getByTestId("pot-input").fill("10");
    await page.getByTestId("stack-input").fill("30");
    await page.getByTestId("acc-draft").click();
    await page.getByTestId("solve-run").click();
    await expect(page.getByTestId("solve-result")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("result-of-before")).toHaveCount(0);

    // the next one is being prepared: the screen says that the result is of the inputs before
    await board(["Ah", "Kd", "5c", "4h", "2s"]);
    await page.getByTestId("range-oop-text").fill("AA");
    await page.getByTestId("pot-input").fill("40");
    await expect(page.getByTestId("result-of-before")).toContainText("変える前");
    await page.getByTestId("solve-save").click();
    const saved = page.getByTestId("saved-solves");
    await expect(saved).toContainText("Ks 7d 2c 9h 3s · BB vs BTN");
    await expect(saved).not.toContainText("Ah Kd 5c");
    // opened again, it is what was solved
    await saved.getByRole("button", { name: "設定を読み込む" }).click();
    await expect(page.getByTestId("pot-input")).toHaveValue("10");
    await expect(page.getByTestId("range-oop-text")).toHaveValue("QQ,JJ,TT");
    // it took a calculation: it is deleted only after a question
    await deletesAfterAsking(page, saved);
  });

  test.describe("a worker whose script did not arrive", () => {
    test.use({ serviceWorkers: "block" });

    test("says so, and the next try solves", async ({ page }) => {
      await page.goto("/solve/");
      await presetsLoaded(page);
      await page.getByRole("button", { name: "クリア" }).click();
      for (const c of ["Ks", "7d", "2c", "9h", "3s"]) await page.getByTestId(`pick-${c}`).click();
      await page.getByTestId("range-oop-text").fill("QQ,JJ,TT");
      await page.getByTestId("range-ip-text").fill("AA,KK,A5s");
      await page.getByTestId("acc-draft").click();
      await failNextWorker(page);
      await page.getByTestId("solve-run").click();
      await expect(page.getByRole("alert").filter({ hasText: "計算に失敗しました" })).toBeVisible();
      await page.getByTestId("solve-run").click();
      await expect(page.getByTestId("solve-result")).toBeVisible({ timeout: 60_000 });
    });
  });

  test("practises a saved solve; a mistake there opens the solve at its position (REFACTOR_PLAN 5-10)", async ({ page }) => {
    await page.goto("/solve/");
    await expect(page.getByTestId("solve-run")).toBeVisible();
    await presetsLoaded(page);
    await page.getByRole("button", { name: "クリア" }).click();
    for (const c of ["Ks", "7d", "2c", "9h", "3s"]) await page.getByTestId(`pick-${c}`).click();
    await page.getByTestId("range-oop-text").fill("QQ,JJ,TT,AQs,AJs,KQs,KJs,QJs,JTs");
    await page.getByTestId("range-ip-text").fill("AA,KK,77,22,A5s,A4s,A3s,98s,87s,76s,65s");
    await page.getByTestId("pot-input").fill("10");
    await page.getByTestId("stack-input").fill("30");
    await page.getByTestId("acc-draft").click();
    await page.getByTestId("solve-run").click();
    await expect(page.getByTestId("solve-result")).toBeVisible({ timeout: 60_000 });
    await page.getByLabel("名前").fill("river drill");
    await page.getByTestId("solve-save").click();

    // the saved list: practise it
    const practise = page.locator('[data-testid^="solve-practice-"]');
    await expect(practise).toHaveCount(1);
    await practise.click();
    await expect(page).toHaveURL(/\/practice\/#solve=/);
    await expect(page.getByTestId("practice-solve")).toContainText("river drill");
    await expect(page.getByTestId("mode-postSpot")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/Solveで保存した解から出題します/)).toBeVisible();
    // a river solve has river decisions only: no choice of streets
    await expect(page.getByTestId("street-0")).toHaveCount(0);
    // one flop: no kind of board (5-7); a setup is saved for the shipped scenarios only (5-7)
    await expect(page.getByTestId("practice-board")).toHaveCount(0);
    await expect(page.getByTestId("preset-save")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.getByTestId("start-practice").click();
    await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("post-table")).toBeVisible();
    await page.locator('[data-testid^="action-"]').first().click();
    await expect(page.getByTestId("result")).toBeVisible();

    // the record: post:solve:<id>, at a position of the solve (the board, then the line)
    const read = () =>
      page.evaluate(
        () =>
          new Promise<{ solution: string; pos: string }[]>((resolve, reject) => {
            const open = indexedDB.open("tessera");
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const req = open.result.transaction("attempts").objectStore("attempts").getAll();
              req.onsuccess = () => {
                open.result.close();
                resolve(req.result);
              };
            };
          }),
      );
    await expect.poll(async () => (await read()).length).toBe(1);
    const [rec] = await read();
    expect(rec.solution).toMatch(/^post:solve:[\w-]+$/);
    expect(rec.pos.startsWith("Ks9h7d3s2c@")).toBe(true);
    const id = rec.solution.slice("post:solve:".length);

    // a big mistake there (IP after OOP checks) is in the notebook and opens that solve at that position
    await page.goto("/stats/");
    await expect(page.getByRole("heading", { name: "成績" })).toBeVisible();
    await page.evaluate(
      (r) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("tessera");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction("attempts", "readwrite");
            tx.objectStore("attempts").add(r);
            tx.oncomplete = () => {
              open.result.close();
              resolve();
            };
          };
        }),
      { ts: Date.now(), sessionId: "t", mode: "postSpot", solution: rec.solution, nodeId: 1, pos: "Ks9h7d3s2c@X", hand: 0, seat: 5, spot: "postRiver", chosen: 1, best: 0, grade: "blunder", evLoss: 2, score: 0, ms: 900, rng: false, timeout: false, hint: false },
    );
    await page.reload();
    const row = page.getByTestId("notebook").getByRole("listitem").first();
    await expect(row).toContainText("大ミス");
    await row.getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/study/postflop/#solve=${id}&p=Ks9h7d3s2c@X$`));
    await expect(page.getByTestId("saved-title")).toContainText("river drill");
    await expect(page.getByTestId("pf-actor")).toContainText("BTN");

    // and from the solve in Study, back to practising it; the ✕ goes back to the shipped scenarios
    await page.getByTestId("saved-practice").click();
    await expect(page).toHaveURL(new RegExp(`/practice/#solve=${id}$`));
    await expect(page.getByTestId("practice-solve")).toBeVisible();
    await page.getByTestId("practice-solve-clear").click();
    await expect(page.getByTestId("practice-solve")).toHaveCount(0);
    await expect(page.locator('[data-testid^="group-pscenario-"]').first()).toBeVisible();
    await expect(page.getByTestId("street-0")).toBeVisible();
    await expect(page.getByTestId("practice-board")).toBeVisible();
    await expect(page.getByTestId("preset-save")).toBeVisible();
  });

  test("keeps the inputs when leaving the page and coming back", async ({ page }) => {
    await page.goto("/solve/");
    await presetsLoaded(page);
    await page.getByTestId("pot-input").fill("12");
    await page.getByTestId("range-oop-text").fill("AA");
    await page.goto("/builder/");
    await page.goto("/solve/");
    await expect(page.getByTestId("pot-input")).toHaveValue("12");
    await expect(page.getByTestId("range-oop-text")).toHaveValue("AA");
  });

  test("the quick setup fills ranges from the preflop solution", async ({ page }) => {
    await page.goto("/solve/");
    await page.getByTestId("quick-3bp").click();
    await expect(page.getByTestId("range-oop-size")).not.toContainText("0コンボ", { timeout: 15_000 });
    await expect(page.getByTestId("range-ip-size")).not.toContainText("0コンボ");
    // the pot / stack of the 3-bet pot arrive once the postflop index has loaded
    await expect.poll(async () => Number(await page.getByTestId("pot-input").inputValue())).toBeGreaterThan(10);
  });
});

test.describe("when the preset ranges do not load", () => {
  // without the worker, so that the failing answers reach the page
  test.use({ serviceWorkers: "block" });

  test("the field stays empty, without an error, and choosing the range again loads it", async ({ page }) => {
    const errors = exceptionsOf(page);
    let cut = true;
    await page.route(/\/solutions\/.*\/chunk-/, (r) => (cut ? r.abort() : r.continue()));
    await page.goto("/solve/");
    const preset = page.getByTestId("range-oop-preset");
    const size = page.getByTestId("range-oop-size");
    await expect(page.locator("main[data-ready=true]")).toBeVisible();
    await page.waitForLoadState("networkidle"); // the two ranges of a first visit have been asked for
    await expect(size).toContainText("0コンボ");
    await preset.selectOption("preset:bb-call-btn");
    await expect(preset).toHaveValue(""); // nothing was loaded: not shown as chosen
    await expect(size).toContainText("0コンボ");
    expect(errors).toEqual([]);

    cut = false;
    await preset.selectOption("preset:bb-call-btn");
    await expect(size).not.toContainText("0コンボ");
    await expect(preset).toHaveValue("preset:bb-call-btn");
    expect(errors).toEqual([]);
  });
});
