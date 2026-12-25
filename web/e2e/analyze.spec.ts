import { expect, test } from "@playwright/test";
import { H_BAD_3BET, H_CO_OPEN, H_HEADS_UP, H_NINE, H_TOURNAMENT, SESSION_STARS } from "../src/lib/__tests__/fixtures/hands";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("tessera.settings.v1", JSON.stringify({ onboarded: true })));
});

const FILE = { name: "hands.txt", mimeType: "text/plain", buffer: Buffer.from([H_CO_OPEN, H_BAD_3BET, H_TOURNAMENT].join("\n\n\n")) };

test.describe("analyze", () => {
  test("imports hand histories, ranks the mistakes, builds a practice set and opens the flop in Solve", async ({ page }) => {
    await page.goto("/analyze/");
    await expect(page.getByTestId("hh-file")).toBeAttached();
    await page.getByTestId("hh-file").setInputFiles(FILE);

    const report = page.getByTestId("hh-report");
    await expect(report).toContainText("新規 2");
    await expect(report).toContainText("対象外 1");
    await expect(page.getByTestId("hh-summary")).toContainText("2");
    await expect(page.getByTestId("hh-weak")).toContainText("オープンへの対応");

    // the 72o 3-bet is a blunder and sits at the top of the list
    const first = page.getByTestId("hh-hand").first();
    await expect(first).toContainText("大ミス");
    await expect(first).toContainText("BTN");

    // importing the same file again adds nothing (a browser tells of the same file only when the field is empty again: a
    // file that has grown while playing was not read a second time)
    await expect(page.getByTestId("hh-file")).toHaveValue("");
    await page.getByTestId("hh-file").setInputFiles(FILE);
    await expect(page.getByTestId("hh-report")).toContainText("新規 0");
    await expect(page.getByTestId("hh-report")).toContainText("取り込み済み 2");

    // all hands (not only the ones with mistakes): the CO open has a heads-up flop that can be solved
    await page.getByRole("button", { name: "ミスのあるハンド" }).click();
    await expect(page.getByTestId("hh-hand")).toHaveCount(2);
    await page.locator('[data-testid="hh-solve"][title*="ポット 5.5bb"]').click();
    await expect(page).toHaveURL(/\/solve\/?$/);
    await expect(page.getByTestId("pot-input")).toHaveValue("5.5");
    await expect(page.getByTestId("range-oop-size")).not.toContainText("0コンボ");
    await expect(page.getByTestId("board-count")).toContainText("3/5");

    // the practice set: the mistake comes back as a question
    await page.goto("/analyze/");
    await page.getByTestId("hh-make-set").click();
    await expect(page).toHaveURL(/practice\/#set=/);
    await expect(page.getByTestId("session-title")).toContainText("ハンド履歴");
    await expect(page.locator('[data-testid^="action-"]').first()).toBeVisible({ timeout: 20_000 });
  });

  test("heads-up and nine-player hands are graded on their own tables and named by them (REFACTOR_PLAN 3-6)", async ({ page }) => {
    await page.goto("/analyze/");
    await expect(page.getByTestId("hh-file")).toBeAttached();
    await page.getByTestId("hh-file").setInputFiles({ name: "tables.txt", mimeType: "text/plain", buffer: Buffer.from([H_CO_OPEN, H_HEADS_UP, H_NINE].join("\n\n\n")) });
    await expect(page.getByTestId("hh-report")).toContainText("新規 3");
    await expect(page.getByTestId("hh-report")).toContainText("対象外 0");
    // every hand, not only the ones with mistakes
    await page.getByRole("button", { name: "ミスのあるハンド" }).click();
    const hands = page.getByTestId("hh-hand");
    await expect(hands).toHaveCount(3);
    // each hand names its seat on its table, and every one has a graded decision
    await expect(hands.filter({ hasText: "ヘッズアップ SB" })).toHaveCount(1);
    await expect(hands.filter({ hasText: "9-max UTG+1" })).toHaveCount(1);
    await expect(page.getByTestId("hh-summary")).toContainText("3");

    // the position filter lists the seats of each table the hands are on
    await page.getByTestId("hh-f-seat").selectOption({ label: "ヘッズアップ SB" });
    await expect(hands).toHaveCount(1);
    await expect(hands.first()).toContainText("ヘッズアップ SB");
    await page.getByTestId("hh-f-seat").selectOption({ label: "9-max UTG+1" });
    await expect(hands).toHaveCount(1);
    await expect(hands.first()).toContainText("9-max UTG+1");

    // the replay of the nine-player hand is on a 9-seat table
    await hands.first().getByTestId("hh-replay").click();
    await expect(page.getByTestId("replay")).toBeVisible();
    await expect(page.getByTestId("replay")).toContainText("UTG+1");
    await expect(page.getByTestId("replay").getByText("UTG+2", { exact: true })).toBeVisible();
  });

  test("an import the device cannot save (full disk) ends with a message, not an endless progress bar", async ({ page }) => {
    await page.addInitScript(() => {
      // as with a full disk: the request succeeds, then the transaction is aborted instead of committed
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
        const req = put.apply(this, args);
        if (this.name === "hands") req.addEventListener("success", () => this.transaction.abort());
        return req;
      };
    });
    await page.goto("/analyze/");
    await page.getByTestId("hh-file").setInputFiles({ name: "one.txt", mimeType: "text/plain", buffer: Buffer.from(H_CO_OPEN) });
    await expect(page.getByRole("alert").filter({ hasText: "取り込み" })).toBeVisible();
    await expect(page.getByTestId("hh-busy")).toHaveCount(0);
    await expect(page.getByTestId("hh-hand")).toHaveCount(0);
  });

  test("a hand stored without a time is imported again only when the file gives its time", async ({ page }) => {
    const file = (when: string) => ({ name: "one.txt", mimeType: "text/plain", buffer: Buffer.from(H_CO_OPEN.replace(" - 2024/03/02 20:15:01 ET", when)) });
    const report = page.getByTestId("hh-report");
    await page.goto("/analyze/");
    // stored with ts 0, as the hands before 10:00 were until 2026-12-21
    await page.getByTestId("hh-file").setInputFiles(file(""));
    await expect(report).toContainText("新規 1");
    // still no time in the file: nothing to gain, so it is not counted as new every time
    await page.getByTestId("hh-file").setInputFiles(file(""));
    await expect(report).toContainText("新規 0");
    await expect(report).toContainText("取り込み済み 1");
    // the same hand with its time replaces the stored one
    await page.getByTestId("hh-file").setInputFiles(file(" - 2024/03/02 5:31:21 ET"));
    await expect(report).toContainText("新規 1");
    await page.getByRole("button", { name: "ミスのあるハンド" }).click();
    await expect(page.getByTestId("hh-hand")).toHaveCount(1);
    await expect(page.getByTestId("hh-hand")).toContainText("2024");
    await page.getByTestId("hh-file").setInputFiles(file(" - 2024/03/02 5:31:21 ET"));
    await expect(report).toContainText("新規 0");
    await expect(report).toContainText("取り込み済み 1");
  });

  test("a text that is not a PokerStars history is reported, not crashed on", async ({ page }) => {
    await page.goto("/analyze/");
    await page.getByText("テキストを貼り付ける").click();
    await page.getByTestId("hh-paste").fill("hello world");
    await page.getByTestId("hh-run").click();
    await expect(page.getByTestId("hh-report")).toContainText("見つかりませんでした");
  });

  test("files without hands and unsupported hands are reported with the reason, in Japanese", async ({ page }) => {
    await page.goto("/analyze/");
    await page.getByTestId("hh-file").setInputFiles([
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("just some notes\nnothing to see") },
      { name: "photo.txt", mimeType: "text/plain", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]) },
      { name: "session.txt", mimeType: "text/plain", buffer: Buffer.from([SESSION_STARS, H_TOURNAMENT].join("\n\n\n")) },
    ]);
    const report = page.getByTestId("hh-report");
    await expect(report).toContainText("新規 2");
    await expect(report).toContainText("ハンドが見つからなかったファイル: notes.txt, photo.txt");
    await report.getByText("対象外の理由").click();
    await expect(report).toContainText("トーナメントのハンドには対応していません × 1");
  });

  test("a large import shows progress, keeps the page responsive and can be stopped", async ({ page }) => {
    // 20,000 distinct hands (ids changed, about 24 MB) – long enough to sample and stop it on any machine
    const many = Array.from({ length: 20000 }, (_, i) => H_CO_OPEN.replace("230000000001", String(400000000000 + i))).join("\n\n\n");
    await page.goto("/analyze/");
    await page.getByTestId("hh-file").setInputFiles({ name: "big.txt", mimeType: "text/plain", buffer: Buffer.from(many) });
    const busy = page.getByTestId("hh-busy");
    await expect(busy).toBeVisible();
    // reading, then grading: wait for the second stage so some hands are already saved when we stop
    await expect(busy).toContainText("分析中", { timeout: 30_000 });
    // the main thread is not blocked: timers keep firing on time while the import runs (5 samples)
    const lags = await page.evaluate(async () => {
      const out: number[] = [];
      for (let i = 0; i < 5; i++)
        out.push(
          await new Promise<number>((r) => {
            const t0 = performance.now();
            setTimeout(() => r(performance.now() - t0 - 50), 50);
          }),
        );
      return out;
    });
    expect(Math.max(...lags), `timer delays ${lags.map((x) => Math.round(x)).join(", ")} ms`).toBeLessThan(300);
    await expect(busy).toBeVisible(); // still importing: the samples were taken during the work
    await page.getByTestId("hh-cancel").click();
    await expect(busy).toBeHidden();
    await expect(page.getByTestId("hh-report")).toContainText("途中で中止しました");
    // what was analysed before stopping is kept
    await expect(page.getByTestId("hh-summary")).toBeVisible();
  });
});
