# Tessera — ポーカー GTO 学習アプリ

テキサスホールデムの GTO を「調べる（Study）・練習する（Practice）・自分のハンドを直す（Analyze）」ためのアプリ。
サーバーなしの静的 PWA。解データは自作ソルバーで事前計算した静的ファイル。

## 最初に読むもの

1. [REFACTOR_PLAN.md](REFACTOR_PLAN.md) — いま進めている作業と順番。**ここに無い作業は始めない。**
2. [ARCHITECTURE.md](ARCHITECTURE.md) — 全体のつながりと既知の弱点。
3. `docs/` — 機能ごとの仕様（`docs/README.md` が目次）。データ形式は `docs/03`、モデルの限界は `docs/07`・`docs/08`。
4. `web/AGENTS.md` — この Next.js は学習データと API が違う。書く前に `web/node_modules/next/dist/docs/` を確認する。

## 構成

| 場所 | 中身 |
|------|------|
| `solver/` | Rust。外部 crate なし（方針。`docs/04`）。CFR+ ソルバー、事前計算ツール（`src/bin/gen_*`）、WASM 用の C ABI（`src/ffi.rs`） |
| `web/src/lib/` | React に依存しないロジック。**`components/` や `app/` を import しない** |
| `web/src/components/`, `web/src/app/` | 画面。1 ルート = `app/<name>/page.tsx` |
| `web/public/solutions`, `postflop`, `wasm`, `data` | 生成物。手で編集しない（`npm run solutions:pack` / `npm run wasm` で作る）。ポストフロップの `.bin.gz` は git に入れず Release に置く（`web/data.lock.json`、`npm run data:fetch`） |
| `supabase/schema.sql` | 同期用テーブルの正本。冪等に書く |

## 参考リポジトリ（読む・比べるだけ。コードは持ち込まない）

ソルバーやゲーム進行の正しさを確かめるときの比較対象。持ち主の PC では `C:\Users\os060\dev\poker-references` にある（中身と注意は同じフォルダの `README.md`）。クラウドのセッションでは、要るときに `git clone --depth 1 https://github.com/<名前>` で取る。

| リポジトリ | 使いどころ | ライセンス |
|------------|-----------|-----------|
| `bupticybee/TexasSolver` | 同じスポットを解き、自作ソルバーの戦略・EV・exploitability と突き合わせる | AGPL-3.0 |
| `b-inary/postflop-solver` | CFR の実装・木の作り方・メモリ圧縮の参考（2023-10 で開発停止） | AGPL-3.0 |
| `b-inary/wasm-postflop` | ソルバーを WASM にしてブラウザで動かす作りの参考 | AGPL-3.0 |
| `HenryRLee/PokerHandEvaluator` | 役判定の参考。`test_data/` の正解データで自作の役判定を検査できる | Apache-2.0 |
| `uoftcprg/pokerkit` | ベット処理・ゲーム進行が正しいかを確かめる基準 | MIT |

- AGPL の 3 つはコードを写さない（配るアプリに入れるとソース公開の義務が出る）。アルゴリズムを読む・結果を比べるだけにする。
- `solver/` は外部 crate なしの方針（`docs/04`）なので、どれも依存関係に入れない。
- 比べた結果を解データとして使わない（大原則）。検査と `docs/QUALITY.md` の数字にだけ使う。

## コマンド

```bash
cd web
npm run typecheck && npm run lint && npm test   # 毎回
npm run data:fetch                               # ポストフロップの解データを Release から取る（test・build の前に自動）
npm run validate:data                            # 解データを触ったら
npm run e2e                                      # 画面の動きを変えたら（ビルド込みで数分）
npm run e2e:subpath                              # ルーティングや sw.js を触ったら

cd solver
cargo clippy --release --all-targets -- -D warnings
cargo test --release                             # 約 2〜3 分
```

## 作業のルール

- **REFACTOR_PLAN のステップを順に進める。** 1 ステップごとにコミットする。完了条件を満たし、持ち主の判断が要らなければ、止まらずに次のステップへ進んでよい（2026-11-21、持ち主の決定）。止まるのは、持ち主の判断が要るとき（計画に無い設計・画面の文言・利用者データの形式・外に出る操作）と、ステップの「止まる条件」に当たったとき。
- 計画と違うやり方が必要だと思ったら、実装せずに理由を書いて止まる。
- 既存のテストを弱めない・消さない。期待値を変えるときは理由をコミット本文に書く。
- lint は警告 0、`any` 0、`eslint-disable` を増やさない（増やすなら理由を同じ行に書く。既存の書き方に合わせる）。
- 利用者のデータ（IndexedDB・localStorage・Supabase）の形式を変えるときは、古い形式を読むテストを足す。項目は足すだけにし、既存のキーや意味を変えない。
- 解データは REFACTOR_PLAN の量産のステップでだけ作り直す。`web/public/solutions`・`postflop` は手で編集しない。
- 画面の文言は `web/src/lib/i18n/ja.ts` と `en.ts` の両方に足す（`i18n.test.ts` がキーの一致と表記を検査する）。
- 押せる要素は 44px 以上（`min-h-tap`）。色や大きさは `globals.css` のトークンを使い、数値を直書きしない（`docs/12`）。
- 他社のツール名・UI・解データを使わない。近似であることは画面と文書に明記する（`docs/README.md` の大原則）。
- 目標は「測れる数字で最高品質」。解の精度に関わる変更は、`docs/QUALITY.md`（REFACTOR_PLAN ステップ 3-0 で作る）の数字で前後を比べる。
- 自分用 + 知り合いに配る程度のアプリ。クラウド同期の作り込みは後回し（REFACTOR_PLAN「後回しにしたもの」）。
- push は作業ブランチだけ。`main` へのマージは、CI が緑で完了条件を確かめた PR に限って行ってよい（持ち主の委任。画面の文言を変える PR は、持ち主の確認の後）。公開の設定とリポジトリの設定は持ち主が行う。
- 文書には、決めたこと・数字・理由を書く。実験の経過は短くまとめ、長い記録は `docs/archive/` に置く（毎回読む量を増やさない）。

## スキル（作業ごとに使うもの）

このリポジトリの手順は `.claude/skills/` にある。該当する作業の前に読む。

| 作業 | スキル |
|------|--------|
| 変更を確かめる・PR・マージ・公開の確認 | `tessera-checks` |
| 持ち主の PC で重い計算を流す（`pc-queue.txt`） | `pc-job` |
| PC から届いた結果（`pc/results`）を読んで記録する | `pc-results` |
| 作り直した解データを Release から差し替える | `data-publish` |

このアカウントで有効な汎用のスキルのうち、ここで役に立つもの（無い環境では飛ばす）:

| 場面 | スキル |
|------|--------|
| 計画に無い機能・設計を考える | `superpowers:brainstorming`、設計判断の記録は `engineering:architecture` |
| 複数の手順がある実装の前 | `superpowers:writing-plans` |
| 実装 | `superpowers:test-driven-development`、`karpathy-guidelines`（変更を小さく、確かめられる完了条件） |
| テストの失敗・不具合 | `superpowers:systematic-debugging`（直す前に原因を確かめる） |
| 「できた」と言う前 | `superpowers:verification-before-completion` |
| PR の前の見直し | `/code-review`、`/simplify`、同期・ログインを変えたら `/security-review` |
| 画面（HTML/CSS/クライアント JS） | `modern-web-guidance:modern-web-guidance`、見た目の確認は `run` |
| 画面の使いやすさ・文言・a11y | `design:accessibility-review`（44px・コントラスト）、`design:ux-copy`（文言。変えるのは持ち主の確認の後） |
| 成績画面などのグラフ | `dataviz` |
| テストの組み立て | `engineering:testing-strategy` |
| 別のセッションに引き継ぐ | `handoff` |

## モデルの使い分け

- 実装: Sonnet。REFACTOR_PLAN のステップを順に。
- 設計の見直し: 上位モデル。使うのは、フェーズの区切りのレビュー、計画に無い設計判断、同じ所で 2 回詰まったとき。

## 用語

| 語 | 意味 |
|----|------|
| ハンドクラス | 169 通り（`AKs` など）。番号は `row*13+col`、A=0 |
| コンボ | 1326 通りの具体的な 2 枚。ポストフロップはこちら |
| ノード | 解の木の 1 つの判断局面。番号は生成のたびに変わりうる（REFACTOR_PLAN フェーズ 1 で局面キーに移行中） |
| EV 損失 | 最善のアクションとの EV 差（bb）。採点の基準（`lib/practice/grading.ts`） |
| EQR | エクイティ実現率。プリフロップ解ではモデルの仮定値 |
