# HANDOFF

別のセッション（Claude・人）に作業を渡すときの入口。**今の状態と進め方の正本は `REFACTOR_PLAN.md`**（ここは要約と、計画に書く場所のないメモだけ）。2026-11 までの長い記録は `docs/archive/handoff-2026-11.md`（古い）。

## 今の状態（2026-12-07）

- `main` は GitHub Pages に自動で公開される（`.github/workflows/pages.yml`）。公開 URL: https://dachuanzhilong-bot.github.io/desktop-tutorial/
- 作業は REFACTOR_PLAN のステップ順。フェーズ 0〜2（後回しの 0-2・1-5 を除く）、3-0〜3-3、4-1〜4-5 は済み。4-6（GPU）は手順 2 で止めた。**いまは 3-4（ベットサイズを増やす）の (4) 量産**で、持ち主の PC の計算待ち（`solver/scripts/pc-queue.txt` の `3-4-*`。測定は済み、量産 約 40 時間 → Release → G2'。2026-12-05 に流し始めた。1 回目は 2026-12-06 に、PC のメモリの誤りとみられる異常で最初のフロップで止まった。壊れた数を見つけたら止まるように直した。REFACTOR_PLAN 3-4 (4)）。**量産は済み（63 / 63 が G1 ≤ 0.3%、最大 0.2949%）。2026-12-13 に差し替えの PR（Release `data-postflop-v3-20261213`、既定のサイズを `plan` に）を作った。G2'（`3-4-regen-g2`）の結果が `pc/results` に届いたら、`docs/QUALITY.md` §8 に書いてマージする。**
- **3-5 のデータも届いた（252 / 252 が G1 ≤ 0.3%）。2026-12-14 に差し替えの PR（Release `data-postflop-v3-20261214`、12 シナリオを `SCENARIOS` に）を 3-4 の PR の上に作った。3-4・3-5 の G2' が `pc/results` に届いたら、`docs/QUALITY.md` §8 に書いて、3-4 → 3-5 の順にマージする。**
- 3-5（シナリオを足す）は、2026-12-05 に持ち主が案を選んだ（100bb に 7・40bb に SRP 2・フロップは 21 のまま、PC 約 79 時間）。PC の仕事（`3-5-regen` → `3-5-regen-publish` → `3-5-regen-g2`）は `pc-queue.txt` にあり、3-4 の Release が済んだ後の `pc.sh` の 1 回で流れる（`docs/14` §23-6）。シナリオは、3-5 のデータが届くまで `SCENARIOS` に足さない（`CANDIDATES` に置く）。12 シナリオの画面は試しのデータで下見済み（`docs/14` §23-7。`lib/` の直しは要らず、テストの期待値の変え方も書いた）。シナリオの並べ方の案は持ち主の確認待ち。
- フェーズ 5（主要な学習アプリとの差を埋める、2026-12-06 の持ち主の依頼）: 5-1〜5-10（G1〜G13）は済み（PR #82〜#92、2026-12-07 にマージ）。残りの G14〜G21 は PC の計算や大きな設計が要るので、持ち主と相談してから（`docs/17`）。
- 3-6（HU・9 席）は、出荷データを変えない準備まで済み（`docs/07` §1「席の数」）。出すかは 3-5 の後に持ち主と決める。
- 重い計算は持ち主の PC で行う。頼み方は `.claude/skills/pc-job`、届いた結果の読み方は `pc-results`、解データの差し替えは `data-publish`、変更の確かめ方は `tessera-checks`。
- 持ち主は作業を Claude に任せている（「全てClaudeに任せます」）。返事はやさしい日本語で。決まりは `CLAUDE.md`（画面の文言の変更・利用者データの形式・外に出る操作は持ち主の確認が要る）。

## 未確認のこと

- 実 Supabase（`supabase/schema.sql` は未適用）でのログイン・同期。偽サーバーと E2E でだけ確かめている（`ARCHITECTURE.md` §5）。
- スマホの実機・スクリーンリーダー（VoiceOver / TalkBack）。画面は Playwright の 390px 幅で見ている。
- `word-break: auto-phrase`（日本語を文節で改行する。`docs/12`）は Chromium だけ。iPhone の Safari では今までどおり 1 文字ごとに改行する。
- `e2e/depth.spec.ts` の mobile がまれに落ちた件（2026-11-14 に 1 回、Analyze →「Studyで見る」が 100bb のまま）。2026-12-04 にローカルで 66 回（CPU を 8 倍遅くしたものを含む）流して再現せず、CI の直近 100 回にもない。再び出たら、`app/study/page.tsx` のマウント時に URL のハッシュがまだ無い場合を疑う。
