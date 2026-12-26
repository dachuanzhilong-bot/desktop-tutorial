---
name: tessera-checks
description: Tessera（このリポジトリ）で変更を確かめてから PR にし、マージして公開を確かめるまでの手順。solver/（Rust）や web/（Next.js）を変えたとき、コミット・push・PR・マージの前、「テストを流して」「CI が赤い」「WASM を作り直す」「固定ファイル（fixture）が合わない」「e2e」「Pages のデプロイ」と言われたときは、必ずこのスキルを使う。どの変更にどの確認が要るか、worktree での落とし穴、期待値を変えるときの決まりが書いてある。
---

# Tessera の変更を確かめて出す

CLAUDE.md の「コマンド」「作業のルール」の実務版。確かめた結果（件数・時間）は、PR の本文の「確かめたこと」にそのまま書く。終わったと言う前に、出力を自分の目で見る（`superpowers:verification-before-completion` があれば使う）。

## 何を変えたら、何を流すか

| 変えたもの | 流すもの（目安の時間、4 コアのコンテナ） |
|---|---|
| `web/` 全般（毎回） | `cd web && npm run typecheck && npm run lint && npm test`（1 分。lint は警告 0、`any` 0） |
| 解データ・データの読み方 | `npm run validate:data` |
| 画面の動き | `npm run e2e`（ビルド込み 約 12 分。2026-12-25 で約 540 通過・17 スキップ。失敗 0） |
| 文字の大きさ・折れ方・並べ方 | 上に加えて、CI と同じ幅の広いフォントでも: `FONTCONFIG_FILE=$PWD/e2e/ci-fonts.conf npx playwright test e2e/ergonomics.spec.ts e2e/fit.spec.ts`（2 分） |
| 画面の動き・見た目（iPhone） | `npm run e2e:webkit`（同じ e2e を iPhone のブラウザのエンジンで。CI では必ず流れる。手元では WebKit が要る。`HANDOFF.md` の「WebKit の e2e の落とし穴」） |
| 画面の状態の持ち方（何を選んでいて、何が届いたか）、局面のアドレス、読み込み | `npm run build` の後に `npm run monkey -- 180 1` と `-- 180 2 10`（通信の 10% を失敗させる）。3 分ずつ。種（2 つ目の数）は毎回変える。失敗 0。見つけた物は、手順から普通の試験を 1 つ書いて、落ちるのを見てから直す |
| ルーティング・`sw.js` | `npm run e2e:subpath` |
| `solver/`（毎回） | `cargo clippy --release --all-targets -- -D warnings` と `cargo test --release`（4〜6 分）。CI の Rust は最新の stable なので、手元で通っても新しい lint で赤くなることがある（CI と同じ版を `rustup toolchain install` で入れて、同じ失敗を出してから直す） |
| 端末で動くソルバー（`ffi.rs`・`postflop.rs`・`river.rs` など） | 上に加えて `cd web && npm run wasm`（SIMD つき）で `web/public/wasm/tessera_solver.wasm` を作り直してコミットし、`npm test` |
| フロップのファイルの詰め方（`packed.rs`・`symbols.rs`・`unpacker.rs`） | **前に詰めたファイルが開けなくなる**（`docs/03` の `TSPK`）。版の番号を上げて前の版も読めるようにし、`cd solver && TESSERA_WRITE_FIXTURES=1 cargo test --release the_apps_fixture`、`cd web && npm run wasm`（開く側は `src/lib/postflop/unpacker.wasm.json`。`public/wasm/tessera_solver.wasm` も書き直されるので、計算を変えていなければ `git checkout` で戻す）、`npm test` |
| 端末のリバーの計算そのもの | 固定ファイルを作り直す: `cd solver && TESSERA_WRITE_FIXTURES=1 cargo test --release v3_e2e_fixture`。WebAssembly の解とバイト一致するかは `postflop.river.test.ts` が見る |
| 端末の速さ | `node web/scripts/bench-river-wasm.mjs --ranges <SRP のレンジ> --iters 1000 --update alt-dcfr`（レンジは `measure_exploit --bench-river ... --ranges-out` で作る） |

長いもの（`cargo test`、`npm run e2e`）は `run_in_background` で流し、待つ間に文書を書く。同時に流すと CPU を取り合って e2e の時間の検査（「CPU 4 倍遅くして 5 秒」）が揺れるので、e2e は単独で流す。

## worktree での落とし穴

- `web/node_modules` は**本物を入れる**（`npm ci --no-audit --no-fund`、20 秒）。親のチェックアウトへのシンボリックリンクだと、`next build`（Turbopack）が「workspace root の外」と言って失敗する。vitest だけならリンクでも動く。
- ポストフロップの解データ（`web/public/postflop/*/*.bin.gz`）は git に無い。`node web/scripts/fetch-data.mjs` で Release から取る（`npm test`・`build` の前に自動で走る）。
- `web/node_modules` は `.git/info/exclude` で無視している。コミットに入れない（`git status` を見てから `git add`）。

## 変えてはいけないもの・決まり

- 既存のテストを弱めない・消さない。期待値を変えるときは、理由をコミット本文に書く（例: 「端末の解き方を変えたため、restartAt 500 → 0」）。
- ソルバーの計算を速くする変更は、古いやり方と regret・strategy sum がビット一致するテストを足す（`assert_river_walk_matches` などの形）。
- `web/public/solutions`・`postflop`・`wasm`・`data` は生成物。手で編集しない。
- 画面の文言は `ja.ts`・`en.ts` の両方に。文言を変えるのは持ち主の確認の後。
- 押せる要素は 44px 以上、色や大きさは `globals.css` のトークン。

## PR からマージ、公開まで

1. ブランチは `claude/...`。コミットの末尾に、会話の指示にある Co-Authored-By と Claude-Session の 2 行。
2. `git push -u origin <branch>` → 下書きの PR（PR テンプレートは無い）→ `subscribe_pr_activity`。
3. CI（`.github/workflows/ci.yml`）は `*.md` だけの変更では走らない（paths-ignore）。走らないときは、そのままマージしてよい。
4. CI が緑（`gh api $R/commits/<SHA>/check-runs`。`R=repos/<owner>/<repo>`）で、持ち主の OK をもらったら、下書きを解除し（`gh api -X POST $R/pulls/<n>/ccr/ready_for_review`）、squash でマージする（`gh api -X PUT $R/pulls/<n>/merge -f merge_method=squash -f sha=<CI が緑だった 40 桁の SHA>`。その後に push されていれば止まる）。**重ねた PR**（後の PR が前の PR のコミットを全部含む）は、いちばん上の PR だけを `merge_method=merge` で入れる。CI で検査した形がそのまま main になり、下の PR も自動でマージ済みになる（1 つずつ squash すると、残りのブランチが毎回ぶつかる）。
5. main への push で Pages（`.github/workflows/pages.yml`、build → deploy の 2 ジョブ）が走る。数分後に `gh api "$R/actions/workflows/pages.yml/runs?per_page=1"` で `success` を確かめる。失敗したらログを読む（`gh api $R/actions/jobs/<id>/logs`）。
