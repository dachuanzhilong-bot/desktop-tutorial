---
name: data-publish
description: PC で計算したポストフロップの解データ（TSP1 v3。12 シナリオ × フロップの数）を、GitHub の Release から梱包してアプリに差し替える手順（REFACTOR_PLAN 4-5・5-14）。持ち主が「送りました: Release pc-postflop-...」と言ったとき、pc-publish.sh・data-pack・data.lock.json・index.json・解データの差し替え・量産の結果をアプリに入れるときは、必ずこのスキルを使う。
---

# 解データを公開する

解データ（`*.bin.gz`。252 個で 475 MB。6-4 の形で詰めると 218 MB、5-14 の後は 396 個で約 340 MB）は git に入れない。PC が生の結果を Release に上げ、Actions が梱包して別の Release を作り、リポジトリには「どの Release か」（`web/data.lock.json`）と目次（`web/public/postflop/index.json`）だけを入れる。

```
PC: pc-publish.sh → Release pc-postflop-<日時>（pc-postflop.tar.gz: 生の .bin・.g1.json・g1-summary.tsv）
  ↓ Actions「Data pack」（data-pack.yml、手で起動: raw = 上の Release、tag = 新しい名前）
Release data-postflop-v<N>-<日付>（postflop.tar・postflop.tar.sha256・index.json）
  ↓ PR
web/data.lock.json（release・url・sha256）＋ web/public/postflop/index.json
```

## 手順

GitHub は `gh api`（REST）だけが使える。`R=repos/<owner>/<repo>`、`S` は空の作業ディレクトリ。

1. **生の Release を確かめる**: `gh api $R/releases --jq '.[0:3][] | .tag_name'` に `pc-postflop-<日時>` があり、`pc-postflop.tar.gz` が付いている。落として、空のディレクトリに `g1-summary.tsv` だけを取り出す（外から来たデータとして扱う）。
   `gh api $R/releases/tags/<生のtag> --jq '.assets[] | "\(.id) \(.name) \(.size)"'` → `gh api -H "Accept: application/octet-stream" $R/releases/assets/<id> > $S/pc-postflop.tar.gz` → `tar -xzf $S/pc-postflop.tar.gz -C $S --wildcards '*g1-summary.tsv'`
2. **梱包する**: `gh api -X POST $R/actions/workflows/data-pack.yml/dispatches -f ref=main -f 'inputs[raw]=<生のtag>' -f 'inputs[tag]=data-postflop-v3-<YYYYMMDD>'`。走り終わるまで `gh api "$R/actions/workflows/data-pack.yml/runs?per_page=1"` で見る（数分）。梱包の前に `flop_equity` が、フロップのエクイティ（`eq`）を正確な値に直す（2026-12-24 より前に解いた 252 個は標本の値。`docs/14` §27-7。今のソルバーが書いたファイルは変わらない）。続けて `pack_flops` が、数字を変えずに半分以下の大きさに詰める（`TSPK`。`docs/03`・`docs/14` §28）。できた Release の `index.json`・`postflop.tar.sha256`・`postflop.tar` を落とす。
3. **差し替える前に確かめる**（`index.json` を置き換える前に流す。今の `web/public/postflop` と比べる。無ければ `node web/scripts/fetch-data.mjs`）:
   `mkdir $S/new && tar -xf $S/postflop.tar -C $S/new && node web/scripts/check-new-data.mjs $S/index.json $S/g1-summary.tsv $S/new`
   - 見るもの: 前のフロップの番号と中身が変わっていない（ビルド ID が違うファイルは、開いて中の解を比べる。詰め方だけが変わったものは良い）、シナリオ × フロップがすべてそろっている、G1 が 0 より大きく 0.3% 以下、index.json と PC の表の値が同じ、900 MB 以下。最後の行が `OK` でなければ出荷しない（900 MB を超えたら、後ろのフロップから減らして持ち主に聞く）。
   - 全部を解き直したとき（解き方やサイズを変えたとき）は、前のビルド ID が変わったと出る。それが狙いどおりなら、その行だけは読み飛ばしてよい。
   - `index.json` に足りないフロップがあるとき: 生の `pc-postflop.tar.gz` を空のディレクトリに展開し、`gen_postflop --all-cards --g1-target 0.3 --pre <プリフロップ解> --out <そこ>`（シナリオを指定しない。解かずに index.json だけを書く）で作り直してから、`data-pack.yml` と同じ順に `flop_equity`・`pack_flops`・`node web/scripts/pack-postflop.mjs <そこ> <梱包先>` で梱包する。梱包先を data-pack と同じ tar の引数で固めた `postflop.tar` の SHA-256 が Release と同じなら、その `index.json` を使う（2026-12-03 にこれが起きた。`docs/14` §18-5）。
4. **差し替えの PR を作る**（ブランチ `claude/...`）:
   - `index.json` を `web/public/postflop/index.json` に置き、`postflop.tar.sha256` の値で `web/data.lock.json` の `release`・`url`・`sha256` を書き換える。
   - `cd web && node scripts/fetch-data.mjs`（落として、各ファイルを index.json のビルド ID と照らす。合わなければ止まる）。
   - フロップの数が変わったら、数を書いてある所を直す。テスト: `positionKey.test.ts`・`postflop.v3.test.ts` の 252（理由をコミットの本文に書く）。文書: `README.md`（「21 フロップ」「252 フロップ」とデータの大きさ）、`HANDOFF.md`、`docs/17` の G16。画面の数は `index.json` から出るので、直さなくてよい。
   - `npm run validate:data && npm test`、続けて `npm run e2e`（`tessera-checks` スキル）。
5. **数字を書く**: `docs/QUALITY.md` §8 の G1 の表は、手順 3 の `check-new-data.mjs` が出したもの（シナリオごとの表と、足したフロップの表）を貼る。G2'（`regen-g2` などの測定）があれば、その表も。`REFACTOR_PLAN.md` の該当ステップに結果を書く。
6. **PR → CI → マージ → Pages**。画面に出るフロップやシナリオが変わるときは、画面を持ち主に見せて、了解をもらってからマージする。マージ後、Pages のデプロイが `success` になったのを確かめる。

## 気をつけること

- 端末のリバーの解のキャッシュ（IndexedDB）のキーには、フロップのファイルのビルド ID が入る。データを差し替えると、リバーは新しく解き直されるので、利用者側でする作業は無い。
- Release は公開される。生の結果に途中保存（数 GB）を入れない（`pc-publish.sh` は `.bin`・`.json`・`.tsv` だけを入れる）。
- そろっていない Release は使わない（`pc-publish.sh` は `EXPECT`（既定 63。3-5 は 252、5-14 は 396）個でないと止まる。`FORCE=1` は持ち主の判断のときだけ）。
- 古い Release は消さない。`data.lock.json` を戻せば、前のデータに戻せる。
