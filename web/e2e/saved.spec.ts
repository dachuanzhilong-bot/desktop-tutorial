import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    const key = "tessera.settings.v1";
    const current = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...current, onboarded: true }));
  });
});

test.describe("saved positions", () => {
  test("search controls have English accessible names", async ({ page }) => {
    await page.goto("/study/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("save-position").click();
    await expect(page.getByTestId("save-position")).toHaveAttribute("aria-pressed", "true");
    await page.goto("/study/saved/");
    await expect(page.getByTestId("saved-item")).toBeVisible();
    await page.evaluate(() => {
      const key = "tessera.settings.v1";
      const current = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...current, lang: "en" }));
    });
    await page.reload();

    await expect(page.getByRole("searchbox", { name: "Search titles and notes" })).toBeVisible();
    const sort = page.getByRole("combobox", { name: "Sort by saved date" });
    await expect(sort).toHaveValue("newest");
    await expect(sort.locator("option")).toHaveText(["Newest first", "Oldest first"]);
  });

  test("searches titles and notes, then sorts by the original saved date", async ({ page }) => {
    await page.goto("/study/saved/");
    await expect(page.getByTestId("saved-empty")).toBeVisible();
    await page.evaluate(
      (bookmarks) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("tessera");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("meta", "readwrite");
            tx.objectStore("meta").put(bookmarks, "study.bookmarks");
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
      [
        { id: "old", created: 100, ts: 100, title: "BTN 100bb", note: "Remember the turn bluff catch", href: "/study/#d=100&p=F" },
        { id: "middle", created: 200, ts: 200, title: "CO 60bb", note: "Open tighter", href: "/study/#d=60&p=F-F" },
        { id: "new", created: 300, ts: 300, title: "HJ open", note: "100bb review", href: "/study/#d=100&p=F-F-F" },
      ],
    );
    await page.reload();

    const items = page.getByTestId("saved-item");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0).getByTestId("saved-title")).toHaveText("HJ open");
    const search = page.getByTestId("saved-search");
    await search.fill("btn");
    await expect(items).toHaveCount(1);
    await expect(items.first().getByTestId("saved-title")).toHaveText("BTN 100bb");
    await search.fill("turn bluff");
    await expect(items).toHaveCount(1);
    await expect(items.first().getByTestId("saved-title")).toHaveText("BTN 100bb");
    await search.fill("１００ｂｂ");
    await expect(items).toHaveCount(2);

    await page.getByTestId("saved-sort").selectOption("oldest");
    await expect(items.nth(0).getByTestId("saved-title")).toHaveText("BTN 100bb");
    await expect(items.nth(1).getByTestId("saved-title")).toHaveText("HJ open");
    await expect(page.getByTestId("saved-count")).toContainText("2件");

    await search.fill("nothing matches");
    await expect(items).toHaveCount(0);
    await expect(page.getByTestId("saved-no-results")).toBeVisible();
  });

  test("save a position with a note, find it again, open it, and remove it", async ({ page }) => {
    await page.goto("/study/saved/");
    await expect(page.getByTestId("saved-empty")).toBeVisible();

    // pre-flop: pick a hand, go one step down the line, and save
    await page.goto("/study/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("next-0").click(); // fold: the next seat is up (and no hand is picked any more)
    await page.locator('[data-cls="14"]').click(); // the cell at row 1, column 1 (KK)
    const save = page.getByTestId("save-position");
    await expect(save).toHaveAttribute("aria-pressed", "false");
    await save.click();
    await expect(save).toHaveAttribute("aria-pressed", "true");
    await expect(save).toContainText("保存済み");

    // post-flop: the flop being looked at
    await page.goto("/study/postflop/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("flop-3").click();
    await page.getByTestId("save-position").click();
    await expect(page.getByTestId("save-position")).toHaveAttribute("aria-pressed", "true");

    // the list, newest first, with a note kept when the field is left
    await page.getByRole("navigation", { name: "Study" }).getByRole("link", { name: "保存" }).click();
    await expect(page.getByTestId("saved-count")).toContainText("2件");
    const items = page.getByTestId("saved-item");
    await expect(items.nth(0).getByTestId("saved-title")).toContainText("BTN open");
    await expect(items.nth(1).getByTestId("saved-title")).toContainText("100bb");
    await items.nth(1).getByTestId("saved-note").fill("UTGのオープンに降りる側を覚える");
    await items.nth(1).getByTestId("saved-note").blur();
    await expect(items.nth(1).getByRole("status")).toContainText("メモを保存しました");
    await page.reload();
    await expect(page.getByTestId("saved-item").nth(1).getByTestId("saved-note")).toHaveValue("UTGのオープンに降りる側を覚える");

    // open the pre-flop one: same depth, node and hand
    // the saved address holds the position key (UTG folded: "F"), which Study looks up in the solution it loads
    await expect(page.getByTestId("saved-item").nth(1).getByTestId("saved-open")).toHaveAttribute("href", /\/study\/#d=100&p=F&h=14$/);
    await page.getByTestId("saved-item").nth(1).getByTestId("saved-open").click();
    await expect(page).toHaveURL(/\/study\/#d=100&p=F&h=14$/);
    await expect(page.getByTestId("study-pot")).toContainText("HJ");
    await expect(page.getByTestId("hand-panel")).toContainText("KK");
    await expect(page.getByTestId("save-position")).toHaveAttribute("aria-pressed", "true");

    // taking it out from the star, and from the list (with a question first)
    await page.getByTestId("save-position").click();
    await expect(page.getByTestId("save-position")).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("navigation", { name: "Study" }).getByRole("link", { name: "保存" }).click();
    await expect(page.getByTestId("saved-count")).toContainText("1件");
    await page.getByTestId("saved-delete").click();
    await expect(page.getByText("削除しますか？")).toBeVisible();
    await page.getByRole("button", { name: "やめる" }).click();
    await expect(page.getByTestId("saved-item")).toHaveCount(1);
    await page.getByTestId("saved-delete").click();
    await page.getByTestId("saved-delete-yes").click();
    await expect(page.getByTestId("saved-empty")).toBeVisible();
  });

  // a note is reported as saved only after its write has finished; the two tests below make that independent of timing
  async function openSavedWithOnePosition(page: Page) {
    await page.goto("/study/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("save-position").click();
    await expect(page.getByTestId("save-position")).toHaveAttribute("aria-pressed", "true");
    await page.goto("/study/saved/");
    await expect(page.getByTestId("saved-item")).toBeVisible();
  }

  test("a note is reported as saved only once its write has finished", async ({ page }) => {
    await openSavedWithOnePosition(page);
    const note = page.getByTestId("saved-note");
    const status = page.getByTestId("saved-item").getByRole("status");

    // another connection keeps the meta store open for writing, so the app's save has to wait behind it
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("tessera");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const store = db.transaction("meta", "readwrite").objectStore("meta");
            let held = true;
            (window as unknown as { releaseMeta: () => void }).releaseMeta = () => {
              held = false;
            };
            // a transaction ends when it has no request left, so it is kept going with one request after another
            const keepOpen = () => {
              if (!held) return db.close();
              store.get("hold").onsuccess = keepOpen;
            };
            keepOpen();
            resolve();
          };
        }),
    );

    await note.fill("まだ書き込み中");
    await note.blur();
    await page.waitForTimeout(400); // long enough for a premature message to be drawn
    await expect(status).toHaveText("");

    await page.evaluate(() => (window as unknown as { releaseMeta: () => void }).releaseMeta());
    await expect(status).toContainText("メモを保存しました");
    await page.reload();
    await expect(page.getByTestId("saved-note")).toHaveValue("まだ書き込み中");
  });

  test("a note that could not be written says so, and saves on the next try", async ({ page }) => {
    await openSavedWithOnePosition(page);
    const note = page.getByTestId("saved-note");
    const status = page.getByTestId("saved-item").getByRole("status");

    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      (window as unknown as { restorePut: () => void }).restorePut = () => {
        IDBObjectStore.prototype.put = put;
      };
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (key === "study.bookmarks") throw new DOMException("simulated write failure", "DataError");
        return put.call(this, value, key);
      };
    });
    await note.fill("書けなかったメモ");
    await note.blur();
    await expect(status).toContainText("メモを保存できませんでした");
    await expect(status).not.toContainText("メモを保存しました");
    // (by its text: Next's route announcer is a role=alert element too)
    const failedAlert = page.getByText("保存できませんでした。もう一度お試しください。", { exact: true });
    await expect(failedAlert).toBeVisible();

    // the field still holds the text, so leaving it again tries again
    await page.evaluate(() => (window as unknown as { restorePut: () => void }).restorePut());
    await note.focus();
    await note.blur();
    await expect(status).toContainText("メモを保存しました");
    await expect(failedAlert).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("saved-note")).toHaveValue("書けなかったメモ");
  });

  test("the saved positions are in the backup file and come back from it", async ({ page }) => {
    await page.goto("/study/");
    await expect(page.locator(".cell")).toHaveCount(169);
    await page.getByTestId("save-position").click();
    await expect(page.getByTestId("save-position")).toHaveAttribute("aria-pressed", "true");
    await page.goto("/stats/");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /書き出し/ }).click()]);
    const text = await (await import("node:fs/promises")).readFile((await download.path())!, "utf8");
    const blob = JSON.parse(text);
    expect(blob.meta["study.bookmarks"]).toHaveLength(1);
    expect(blob.meta["study.bookmarks"][0].href).toBe("/study/#d=100&p=root"); // the position key, no node number
  });
});
