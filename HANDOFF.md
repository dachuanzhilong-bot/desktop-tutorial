# HANDOFF

別のセッション（Claude・人）に作業を渡すときの入口。**今の状態と進め方の正本は `REFACTOR_PLAN.md`**（ここは要約と、計画に書く場所のないメモだけ）。2026-11 までの長い記録は `docs/archive/handoff-2026-11.md`（古い）。

## 今の状態（2026-12-24）

- `main` は GitHub Pages に自動で公開される（`.github/workflows/pages.yml`）。公開 URL: https://dachuanzhilong-bot.github.io/desktop-tutorial/
- 作業は REFACTOR_PLAN のステップ順。フェーズ 0〜2（後回しの 0-2・1-5 を除く）、3-0〜3-5、4-1〜4-5 は済み。4-6（GPU）は手順 2 で止めた。
- **3-4（ベットサイズを増やす）と 3-5（シナリオを足す）は出荷済み**（PR #95・#96、2026-12-14 にマージ。今の Release は、フロップのエクイティだけを正確な値に直した `data-postflop-v3-20261224`。REFACTOR_PLAN 6-2）。12 シナリオ × 21 フロップ = 252 フロップ、すべて G1 ≤ 0.3%（最大 0.2994%）。G2' は 3-4 が 0.175% / 0.472% / 0.225%、3-5 が 0.215% / 0.187% / 0.217%（目標 1.0% 以下。`docs/QUALITY.md` §8）。PC の仕事（`pc-queue.txt`）は、5-14 の 3 つのほかはすべて済み。
- **3-6（HU・9 席）は出荷済み**: 9 席 100bb と卓を選ぶ画面（PR #99）、ヘッズアップ 100bb（PR #101。EQR を実解の測定に当てはめた係数、SB のオープン 2.5bb）。ヘッズアップの 20・40・60・200bb と、ハンド履歴の分析を卓ごとに採点する変更（PR #102。REFACTOR_PLAN 3-6「3-6 の続き」）。9 席の 20・40・60・200bb（PR #110。「3-6 の続き 2」）。
  - 9 席の解の計算は 1 コアで約 6 時間。コンテナが再起動すると止まるが、`gen_preflop --checkpoint <file>` を同じ引数でもう一度流すと続きから再開する（500 反復ごとに保存）。
  - **クラウドのコンテナは、セッションが何もしていない間に数分で止まる**。`setsid nohup … &` で流した計算も一緒に止まる。長い計算は Bash の `run_in_background`（上限 2 時間）で流すと、その間はコンテナが止まらなかった。上限で止まったら、保存したところからもう一度流す。
  - 残りは `REFACTOR_PLAN` 3-6 の「残り」（ヘッズアップのフロップを解いて測るなど。PC の計算か、6 席の数字が変わる判断が要る）。
- フェーズ 5（主要な学習アプリとの差を埋める、2026-12-06 の持ち主の依頼）: 5-1〜5-10（G1〜G13）は済み（PR #82〜#92、2026-12-07 にマージ）。5-11（G20、表の画像と印刷。PR #104）と 5-12（G19、何卓も同時に練習。PR #106）、5-13（G17 のうちアンティありのトーナメント、9 席 20〜100bb。PR #111。係数は目安に手で合わせた。`docs/07` §2）も済み。**5-14（G16、フロップを 21 → 33 種に）は PC の計算待ち**（`docs/14` §26。結果が Release `pc-postflop-…` と `pc/results` に届いたら、`data-publish` の手順で差し替える）。残りの G14・G15・G17 の ICM・G18・G21 は PC の計算や大きな設計が要るので、持ち主と相談してから（`docs/17`）。
- **フェーズ 6（今までの見直し、2026-12-24 の持ち主の依頼）**: 6-1（全カードの解と端末のリバーを速くする。`docs/14` §27）、6-2（出荷しているフロップのエクイティの表示を正確な値に）、6-3（ポストフロップの練習でターンとリバーが出ない不具合、アプリのメモリ、電波の無いときの練習）、6-5（iPhone のブラウザのエンジン WebKit でも e2e を流す）、6-6（でたらめに押し続けて壊れる所を探す `npm run monkey`。選んだものと見えている結果の食い違いを直した）。5-14 の PC の計算は、6-1 のソルバーで流す（約 8〜12 時間の見込み）。
- 重い計算は持ち主の PC で行う。頼み方は `.claude/skills/pc-job`、届いた結果の読み方は `pc-results`、解データの差し替えは `data-publish`、変更の確かめ方は `tessera-checks`。
- 単体テストの落とし穴: 全ファイル（252 フロップ）を同期で読むテストは、60 秒ごとにイベントループに返さないと Vitest が「Timeout calling onTaskUpdate」で落ちる（`setImmediate` を待つ。3-5 で直した）。
- e2e の落とし穴: 見出しやボタンは、アプリのスクリプトが動く前の HTML に入っている。テストからデータベース `tessera` に書く前に、`e2e/appDb.ts` の `appDbReady(page)` で待つ（PR #107）。文字を打つ前は、`e2e/ready.ts` の `hydrated(page)` で待つ。「今日の数」を見る前は `atNoon(page)`（日付の変わる時刻に落ちた）。ページが横にはみ出していないかは、`e2e/layout.ts` の `tooWide(page)` で見る（スマホの設定では `window.innerWidth` もページと一緒に広がる。これと比べる検査は、2026-12-25 まで一度も落ちることができなかった）。めったに出ない問題（大きい損失など）が要るテストは、くじ引きで待たずに `e2e/deals.ts` の `sameDeals(page)` で毎回同じ札にし、`reducedMotion: "reduce"` で答えの前の動きを飛ばす。
- WebKit の e2e の落とし穴: Playwright の WebKit は、service worker の通信を切ったり（`setOffline`）、代わりに答えたり（`route`）できない。電波の無い検査は `e2e/network.ts` の `setOffline(context, …)` を使い（テスト用のサーバーが接続を切る）、題に `{ tag: "@sw" }` を付ける。WebKit は、ページを離れて切れた通信も例外として報告する。例外を集めるときは `e2e/network.ts` の `exceptionsOf(page)` を使う。手元に WebKit が無いときは、Docker の `mcr.microsoft.com/playwright:v<版>-noble` の中で `npx playwright test -c playwright.webkit.config.ts` を流せる（プロキシの環境変数は消す）。Linux の WebKit は、通信を受け持つプロセスがときどき落ち、その試験の保存も消える（2026-12-24 に 3,022 ページで 7 回）。だから WebKit だけ、落ちた試験を 2 回までやり直す（結果に「flaky」と出る）。iPhone が同じプロセスを終わらせたときのアプリの動きは、わざと終わらせて確かめている（`e2e/lost-process.spec.ts`）。
- **iPhone の画面が固まる不具合の回避**（`lib/util/nextTask.ts`、`src/instrumentation-client.ts`）: iOS がアプリの裏で通信のプロセスを終わらせると、React が次の処理を頼む `MessageChannel` が二度と届かなくなり、戻ってきたアプリは押しても動かなかった（WebKit の不具合。2026-10-31 に WebKit 側で直ったが、どの iOS から入るかは不明）。React は `setImmediate` があればそちらを使うので、`window.postMessage` で作ったものを、React より先に入れている。消すのは、直った iOS が行き渡ってから。
- **ファイルを読んだ後の処理は、それだけの番（タスク）で始める**（`gunzip` の最後の `yieldToMain`）: ブラウザは、読み込みを待っていた処理を、「文字が入った」と知らせている途中でも動かす。React はその場で、文字が入る前の内容で画面を描き直し、打った文字が消えた（iPhone のエンジンで、開いてすぐ打つと約 100 回に 1 回）。新しい読み込みも `gunzip` を通すか、最後に `yieldToMain` を待つ。
- 持ち主は作業を Claude に任せている（「全てClaudeに任せます」）。返事はやさしい日本語で。決まりは `CLAUDE.md`（画面の文言の変更・利用者データの形式・外に出る操作は持ち主の確認が要る）。

## 未確認のこと

- 実 Supabase（`supabase/schema.sql` は未適用）でのログイン・同期。偽サーバーと E2E でだけ確かめている（`ARCHITECTURE.md` §5）。
- スマホの実機・スクリーンリーダー（VoiceOver / TalkBack）。画面は Playwright のスマホの幅で、Chromium と、iPhone のブラウザのエンジンの WebKit（2026-12-24 から。CI の `webkit` のジョブ、`npm run e2e:webkit`）の両方で見ている。ホーム画面から開いた iPhone で、時計やホームバーをよける所（`docs/12`「画面の端」）は、よける幅を与えた Chromium でだけ見た。実機で確かめたい。
- `word-break: auto-phrase`（日本語を文節で改行する。`docs/12`）は Chromium だけ。iPhone の Safari では 1 文字ごとに改行する（ボタンの名前は 2 行の長さをそろえ、見出しは空白の所でだけ改行する）。
- `e2e/depth.spec.ts` の mobile がまれに落ちた件（2026-11-14 に 1 回、Analyze →「Studyで見る」が 100bb のまま）。2026-12-04 にローカルで 66 回（CPU を 8 倍遅くしたものを含む）流して再現せず、CI の直近 100 回にもない。再び出たら、`app/study/page.tsx` のマウント時に URL のハッシュがまだ無い場合を疑う。2026-12-23 に、Next が古い住所を少し後に書き直して移動を消す不具合を Study で見つけて直した（PR #111。`e2e/tables.spec.ts`）。同じ原因だったかは、わかっていない。
