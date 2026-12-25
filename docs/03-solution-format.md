# 03. 解データの形式 (Solution format v1)

目的: 事前計算した解を **小さく・必要な分だけ・オフラインで** 読み込めること。

```
/solutions/
  index.json                    ← PWAがオフライン用に事前キャッシュするファイル一覧
  <id>/                         例: cash6max-100bb
    manifest.json.gz            ← 木の構造(全ノード)・メタ情報
    chunk-<n>.bin.gz            ← ノードごとの手札データ(チャンク単位で遅延読込)
```
`.gz` は **gzip**。ブラウザは `DecompressionStream("gzip")` で展開する。
ホスティング側が `.gz` を自動展開して配信する場合に備え、ローダーは先頭2バイト(`1f 8b`)を見て展開するかを決める。

### ビルド ID（`build`）

梱包した解には、中身から決まる ID を付ける（`web/scripts/build-id.mjs`。`npm run solutions:pack` が書く。梱包済みのデータに付け直すだけなら `npm run solutions:stamp`）。

- 値: 梱包後のファイル（gzip のバイト列）の SHA-256 の先頭 12 桁（16 進）。日時やファイルの列挙順には依存しない。
- プリフロップ: 1 つの解（`<id>/` の全ファイルをファイル名の昇順に連結）ごとに 1 つ。`/solutions/index.json` の `solutions[].build`。
- ポストフロップ: シナリオ × フロップのファイル 1 つごとに 1 つ。`/postflop/index.json` の `build["<scenario>/<flopIndex>"]`（`stats` と同じキー）。
- ローダーと Service Worker は、解のファイルを `?b=<build>` 付きの URL で取得・キャッシュする。キャッシュは URL 全体で照合されるので、別の世代のファイルが混ざらない。`index.json` 自体にはクエリを付けない。
- Service Worker（`web/public/sw.js`）は解データを版なしの `tessera-data` に入れ、アプリ本体（`tessera-core-<VERSION>-<BUILD>`、デプロイごとに替わる）とは分ける。`?b=` 付きの URL は中身が変わらないので cache-first、2 つの `index.json` は network-first。新しい SW の activate 時に、ネットワークから取った `index.json` に無い `build` のエントリだけを消す（取れなければ何も消さない）。アプリを更新しても、開いたフロップはオフラインで開ける（`e2e/offline.spec.ts`）。
- アプリ本体（全ページと、その JS・CSS）は、**全部そろったときだけ**新しい版に替わる（2026-12-24）。途中で電波が切れたら、今の版とそのキャッシュが残り、ブラウザが次に調べたときにやり直す。前は、足りないファイルがあっても替わり、電波の無いところで開けないページができた。
- 2 つの `index.json` はアプリのビルドに取り込まれる（`lib/solution/catalog.ts` の `SOLUTIONS`、`lib/postflop/loader.ts` の `PF_INDEX`）。`data.validate.test.ts` が「`build` が実ファイルのハッシュと一致する」を検査する。

## manifest.json

```jsonc
{
  "format": 1,
  "id": "cash6max-100bb",
  "players": ["UTG","HJ","CO","BTN","SB","BB"],
  "stack": 100, "blinds": [0.5, 1],
  "info": { "solver": "tessera-cfr+", "iterations": 2000, "polish": 32000, "brGainMax": 0.00001, "real": {…} },
  "chunks": ["root","sb-limp","sb-open","btn-open","co-open","hj-open","utg-open"],
  "nodes": [
    // [actor, reach, chunkIndex, [[kind, to, child, term], ...]]
    [0, 1.0, 0, [[0,0,1,-1],[2,2.5,158,-1]]]
  ]
}
```

| フィールド | 意味 |
|-----------|------|
| `actor` | 判断する席 0..5（UTG,HJ,CO,BTN,SB,BB） |
| `reach` | そのラインに到達する確率（全員のレンジを掛けたもの）。出題の重み付けに使う |
| `kind` | 0 fold / 1 call(check, limp) / 2 raise / 3 all-in |
| `to` | レイズ後の総額(bb)。コールは合わせる額。フォールドは0 |
| `child` | 次のノードID。`-1`=終端、`-2`=ほぼ選ばれず枝刈り |
| `term` | 終端の種類: 0 全員フォールド / 1 ヘッズアップでフロップ / 2 オールイン / 3 3人でフロップ / `-1` 非終端 |
| `rake` | （REFACTOR_PLAN 3-2 で追加。レーキありの解だけ）解を求めたときのレーキ `{"pct":5,"cap":3}`。`pct` はポットの %、`cap` は上限（bb、`null` は上限なし）。**項目が無ければレーキなし**（3-2 より前に作った解はすべてこれ。`blinds` の直後に書く） |
| `game` / `ante` | （REFACTOR_PLAN 5-13 で追加。トーナメントの解だけ）`"game":"mtt"` と、全員分を合わせたアンティ（bb、`"ante":1`）。アンティは最初からポットにあり、だれの投資にも損にも数えない（だから EV の合計は 0 でなくアンティになる）。`stack` はアンティを払った後の残り。値はチップの損得で、ICM は入らない。**項目が無ければキャッシュ** |

ポット・各人の投入額・フォールド状況は、ルートからアクションを再生して**クライアントで計算**する（`web/src/lib/solution/tree.ts`）。マニフェストが小さく保てる。

### 解の ID とレーキ（REFACTOR_PLAN 3-2）

- 解の ID は `cash<席の数>max-<stack>bb`（6 席は `cash6max-…`、9 席は `cash9max-…`、2 席は `cash2max-…`。REFACTOR_PLAN 3-6）に、レーキありのときだけ `-r<pct>` と、上限があれば `c<cap>` を続ける（`solver/src/rake.rs` の `id_suffix`。数は小数 2 桁まで、末尾の 0 は書かない）。例: `cash6max-100bb-r5c3`（ポットの 5%、上限 3bb）、`cash6max-100bb-r5`（5%、上限なし）、`cash6max-100bb-r4.5c0.6`。
- トーナメントの解の ID は `mtt<席の数>max-<stack>bb`（アンティが全員分で 1bb のとき。ほかのアンティは後ろに `-a<bb>`。REFACTOR_PLAN 5-13、`solver/src/preflop.rs` の `Config::solution_id`）。
- **レーキなしの ID は今までどおり**（`cash6max-100bb`）。記録の `solution` に入っている旧 ID の意味は変わらない。
- レーキの取り方（ソルバーの終端利得）: プリフロップで全員フォールドして終わる手は 0（no flop, no drop）。フロップへ進む終端（EQR で評価するもの・オールイン）は、その終端のポット（降りた人の投入額を含む）の `pct`%、上限 `cap`。ポストフロップの解は全終端がフロップを見ているので、勝った人が受け取るポット（フロップ前のポット + 2 人がそろえた額。誰もコールしなかったベットは戻るので含めない）の `pct`%、上限 `cap`。2 人の受け取りの合計 = ポット − レーキ。
- アプリはこの ID を組み立てない。どの深度・レーキの解があるかは `index.json` のカタログ（下）から引く。

席の数は `players` の長さ n で決まる（REFACTOR_PLAN 2-5、`web/src/lib/solution/seats.ts`）。席番号はプリフロップの手番順で、後ろ 2 席がブラインド（SB = n-2、BB = n-1）、BTN は SB の 1 つ前（2 人のときは SB が BTN）。フロップ以降は SB から（2 人のときは BB から）。出荷データは 6 席・2 席の 5 深度と、9 席の 100bb（REFACTOR_PLAN 3-6）。記録の席番号の意味は、その記録の解の卓で決まる（6 席: 0 = UTG … 5 = BB、9 席: 0 = UTG … 8 = BB、2 席: 0 = SB、1 = BB）。6 席の記録の意味は変わらない。プリフロップソルバー（`solver/src/preflop.rs`）は 2〜9 席を解ける（`gen_preflop --seats`）。

## chunk-N.bin （リトルエンディアン）

```
"TSR1" | u32 nodeCount | record × nodeCount

record:
  u32  nodeId
  u8   nActions
  u8   flags            bit0 = EQRあり
  u8   weight[169]      このハンドクラスが自分のレンジとしてここに来る確率 ×255
  u8   equity[169]      対 相手(直前にレイズした人)レンジの生エクイティ ×255。レイズ前なら対ランダム
  u8   freq[nA][169]    アクション頻度 ×255（ハンドごとの合計が255になるよう量子化）
  i16  ev[nA][169]      そのアクションのEV(bb) ×256。「その手の配布からの最終損益」
  u8   eqr[169]         (flagsありの時) コール時のEQR ×100
```
- ハンドクラス番号 = `row*13 + col`（A=0 … 2=12）。対角=ペア、上三角=スーテッド、下三角=オフスート。
- **EVの定義**: そのハンドを配られてからの最終損益(bb)で、すでに投入した額を含む。したがって「UTGでフォールド」は0、「SBでフォールド」は−0.5、「BBでフォールド」は−1。2つのアクションのEV差がそのまま**EV損失**になる。
- 量子化誤差: 頻度 ≤0.4%、EV ≤0.004bb。
- 実測サイズ: 6-max 100bb 全体で約 0.17 MB(gzip後)。ほぼ全部をオフラインに事前キャッシュできる。

## チャンク分割
最初に非フォールドの行動をした人で分ける: `root`（全員フォールドの先頭ライン）、`utg-open`、…、`sb-limp`。
例: UTGオープンへのHJの判断を見るには `utg-open` だけで足りる。

### 解の一覧（カタログ。`/solutions/index.json`）

`solutions[]` の各項目（REFACTOR_PLAN 2-4。`npm run solutions:pack` がマニフェストから書く）:

| 項目 | 中身 |
|------|------|
| `id` | 解のディレクトリ名。記録の `solution` にもこの値が入る（意味を変えない） |
| `files` | 梱包したファイル（Service Worker の事前キャッシュ用） |
| `game` | `"cash"`（プリフロップソルバーはキャッシュゲームだけを作る。マニフェストには項目が無い） |
| `players` | 席の数（`manifest.players` の長さ） |
| `stack` | 有効スタック（bb、`manifest.stack`） |
| `rake` | （REFACTOR_PLAN 3-2 で追加）`manifest.rake` の写し。**レーキありの解だけ**に付く。無ければレーキなし（今の出荷データはすべて無し） |
| `ante` | （REFACTOR_PLAN 5-13 で追加）`manifest.ante` の写し。**トーナメントの解（`game` が `mtt`）だけ**に付く |
| `build` | ビルド ID（上記。各項目の最後に書く） |

アプリの深度の一覧（`DEPTHS`）・解の ID（`solutionId`）・深度（`depthOf`）・「プリフロップの解か」は、すべて `lib/solution/catalog.ts` がこの一覧から作る。解の ID の文字列をほかで組み立てたり、正規表現で深度を取り出したりしない。今は 1 つの卓・深度に 1 つの解（`data` のテストが検査する）。

卓（REFACTOR_PLAN 3-6）: 解は「卓の席の数 + 深度 + レーキ」で選ぶ（`solutionIdWithRake(depth, rakeKey, players)`。`players` を省くと 6 席）。卓の一覧は `TABLES`、卓の深度は `depthsFor(players)`（`DEPTHS` は 6 席の深度のまま）、解の卓は `playersOf(id)`（出荷していない ID・ポストフロップの ID は 6 席）。設定（`Settings.players`）は席の数を持つ。項目の無い設定と、出荷していない数は 6 席として読む（版は上げない）。画面の卓の選択（`TablePicker`。「2人 / 6人 / 9人」、英語は Heads-up / 6-max / 9-max）。ほかの画面での卓の名前は `lib/i18n/tables.ts`（2 人は「ヘッズアップ」、ほかは「{n}-max」）は、卓が 2 つ以上あるときだけ深度の選択の上に出る。
- 6 席だけのもの: 成績の席 × 局面の表（`hasSeatCell`。9 席の記録はほかのすべての集計に入る）、ホーム・成績の苦手な局面と練習のリンク `#seat=`（`t=` が無ければ 6 席の席番号）、レンジの見本（Builder・計算画面。見本の局面キーは 6 席の線なので、6 席の解から作る）、ポストフロップの解（9 席・2 席の解のフロップはどのシナリオにもつながらない）。手の取り込み（Analyze）は、ハンドの人数の卓の解で採点する（2 人はヘッズアップ、3〜6 人は 6 席、7〜9 人は 9 席。`docs/10`「席の割り当て」）。

ゲーム（REFACTOR_PLAN 5-13）: 卓・深度・レーキは 1 つのゲーム（`cash` / `mtt`）の中で選ぶ。どの関数もゲームを最後の引数に取り、省くとキャッシュ（`depthsFor(9, "mtt")` など）。ゲームの一覧は `GAMES`、ゲームの卓は `tablesFor(game)`。設定は `Settings.game`（無ければキャッシュ）。

レーキ（REFACTOR_PLAN 3-2）: 解は「深度 + レーキ」で選ぶ（`solutionIdWithRake(depth, rakeKey)`。そのレーキの解がその深度に無ければレーキなしの解）。設定（`Settings.rake`）はレーキの短い名前（`rakeKey`: レーキなし `"0"`、`"5/3"` = 5%・上限 3bb、`"5/-"` = 上限なし）を持つ。画面のレーキの選択（`RakePicker`）は、**同じ深度・同じ卓（`game`・`players`）に 2 種類以上のレーキの解があるときだけ**出る（`rakeChoices`）。今の出荷データはレーキなしだけなので出ない。`data` のテストが「カタログの `rake` = マニフェストの `rake`」と「卓・深度・レーキの組が重複しない」を検査する。

## ポストフロップ: `TSP1` v2（1フロップ=1ファイル）

```
/postflop/
  index.json                         フロップ一覧・シナリオ・集計統計（プレーンJSON、数KB）
  <scenario>/<flopIndex>.bin.gz      例: srp-btn-bb/3.bin.gz  （gzip、1つ約0.15〜0.3MB）
```
バイナリ（リトルエンディアン）:
```
"TSP1" | u8 version=2 | u8 nBoard(3) | u8 board[nBoard] | f32 pot | f32 stack | u16 nNodes
node × nNodes (DFS順):
  u8 street(0 flop,1 turn,2 river) | f32 inv0 | f32 inv1      ← ポストフロップで各自が入れた額
  u8 kind(0 decision,1 chance) | u8 actor(0 OOP,1 IP | 255) | f32 reach | u8 nEdges
  edge × nEdges:  u8 kind | f32 amount | i32 code
        decision: kind 0 fold / 1 check・call / 2 bet・raise / 3 all-in、amount=そのストリートの自分の総投入額
        chance  : kind=カード(rank*4+suit, suit 0..3=c,d,h,s)
        code    : >=0 子ノード / -1 フォールドで終了 / -2 書き出し対象外(稀なライン) / -3 ショーダウン / -4 オールインのランアウト
  decision のみ続けて:
    u8 bitmap[166]            このノードのレンジにいるコンボ(1326bit)
    u8 weight[n]  u8 eq[n]    レンジ重み×255 / 対 相手レンジの生エクイティ×255
    u8 freq[nA][n]            頻度×255（ハンドごとに合計255）
    i16 best[n]               最善アクションのEV(bb)×64
    u8 loss[nA][n]            最善との差: 1/64bb刻み(〜3.1bb)、それ以上は1bb刻み(〜58bb)
```
- コンボ番号は `a<b` の順に 0..1325（`a=rank*4+suit`）。ボードと重なるコンボはレンジに入らない。
- EV(action) = `best − loss`。ハンド単位で「その手でこのノードに来た条件付き」の期待値（初期ポットの取り分を含む）。
- Study の分布（REFACTOR_PLAN 5-10、`web/src/lib/postflop/distribution.ts`）: エクイティの帯（0〜25・25〜50・50〜75・75〜100%）は `eq` で分け、ハンド種類・ブロッカーの絞り込みと重ねられる。コンボの EV は解の戦略どおりに打ったときの値 `Σ freq × EV(action)`。EV の図は、レンジのコンボを EV の低い順に並べ、重みの 0%, 5%, …, 100% にあたる EV の 21 点を結んだ曲線にした（等幅の棒では、少数の強い手の EV が大きくて残りが 1 本の棒にまとまるため）。縦軸の上は 4 等分の切りのよい刻み、下は 20 等分の刻みで丸める。
- 1フロップ(全ライン)で約0.15〜0.3MB(gzip)、3シナリオ×21フロップで計14.3MB（3-3-7 より前の出荷データ。いまの出荷データは下の v3 で、1 フロップ 0.7〜4.6MB、計 113MB）。PWAでは `index.json` のみ事前キャッシュし、各フロップは開いたときにキャッシュする。

## ポストフロップ: `TSP1` v3（リバーは端末で解く。REFACTOR_PLAN 3-3-5）

3-3 の B 案（[14](14-postflop-all-cards.md)）のための形式。全ターン 49 枚 × 全リバー 48 枚で解いた解のうち、**フロップ・ターンの決定ノードだけ**を書き、リバーのノードは書かない。代わりに、各ラインの「リバー開始点」（ターンが終わってリバーのカードを配るチャンスノード）に**両者の到達レンジ**を書く。利用者がリバーのカードを選ぶと、端末はそのカードを含むコンボを 0 にしたレンジでリバー単独の木を WASM で解く（3-3-6）。出荷データ（`web/public/postflop`）は、3-3-7 で `gen_postflop --all-cards` が書いた v3（63 フロップ、gzip で計 113MB）に差し替えた。**`.bin.gz` は git に入れず、GitHub の Release に置く**（REFACTOR_PLAN 4-5）。`web/data.lock.json` が Release と tar の SHA-256 を名指しし、`npm run data:fetch`（`test`・`validate:data`・`build` の前に自動）が取ってきて、各ファイルを `index.json` の `build` と照らす。`index.json` は git に入れる。v2 は読めるまま（Solve 画面の保存データ・テストの固定ファイル）。

```
"TSP1" | u8 version=3 | u8 nBoard(3) | u8 board[nBoard] | f32 pot | f32 stack | u16 nNodes      ← v2 と同じ
node × nNodes (DFS順):
  u8 street | f32 inv0 | f32 inv1 | u8 kind | u8 actor | f32 reach | u8 nEdges | edge × nEdges   ← v2 と同じ
  kind 0 (decision): v2 と同じ（bitmap・weight・eq・freq・best・loss）
  kind 1 (chance)  : v2 と同じ（フロップの終わりでターンを配るノード。edge.kind = ターンのカード）
  kind 2 (リバー開始点): street=1、actor=255、nEdges=0（リバーのカードは書かない）。続けて OOP、IP の順に:
    f32 scale                 このレンジの最大値
    u8 bitmap[166]            量子化した値が 0 でないコンボ(1326bit。v2 の bitmap と同じ並び)
    u16 q[n]                  bitmap のコンボごとの値。到達 = q / 65535 × scale
```

- **v2 との違いは 3 点だけ**: version が 3、ノードの種類 2（リバー開始点）がある、street 2（リバー）のノードが無い。決定ノードとターンのチャンスノードのバイト列は、同じ解から書いた v2 と同じ（子の番号を除く。テスト `v3_round_trip`）。ターンのチャンスノードは 49 枚すべての辺を持つ（低い到達で書かないターンは code -2）。決定ノードの辺がリバー開始点を指すときは、その番号（≥0）。書かないリバー開始点は v2 と同じく -2。ノード数は u16 のまま（SRP の As7d2c で 838。`min_reach` 0 で全部書いても決定 約 2,700 + リバー開始点 1,323 で 65,535 に遠い）。
- **到達レンジの定義**: そのリバー開始点に来たときの各プレイヤーの到達。開始時のレンジ（ボードと重なるコンボは 0）× そのラインでの自分の戦略（フロップ・ターンの平均戦略）の積で、ターンのカードを含むコンボは 0。**リバーのカードはまだ配っていない**ので、カード r のリバーを解くときは r を含むコンボを 0 にする（リバーのカードで変わるのはこのブロックだけなので、リバー開始点ごとに 1 組で足りる）。ソルバーの walk が運ぶ値とビット単位で同じ計算（`postflop.rs` の `river_starts`、`allcards.rs` の `upstream_river_starts`。テスト `upstream_ranges_are_the_ranges_of_the_resolve` が、`resolve_river` の解き直しで各リバーに入るレンジと全カードでビット一致することを確かめる）。相手の信念の更新は、相手の到達レンジそのものに含まれている（端末はこの 2 本から、リバーの開始時のポット・スタックで解く）。
- **eq**: ターンのノードは残りの全リバー、フロップのノードは全ランアウト（1,176 通り）で数えた、手ごとの正確なエクイティ（REFACTOR_PLAN 6-1・6-2、[14](14-postflop-all-cards.md) §27-7）。2026-12-24 より前に書いたファイルのフロップのノードは 80 通りの標本の値（標準で 3.4 ポイントずれる）なので、梱包の前に `flop_equity` が直す。表示用の数字で、解いた戦略と EV には使わない。
- **量子化**: プレイヤーごとに最大値 `scale` で割って 0..65535 に丸める（線形、`round(r / scale × 65535)`）。0 に丸まったコンボは bitmap に入れない。誤差はコンボごとに `scale / 131070` 以下。既存の `weight`（u8、0.01 未満を捨てる）は低い到達のラインで粗すぎるので使わない（[14](14-postflop-all-cards.md) §3）。1,326 幅の u16 を密に書く案とサイズを比べ、bitmap + u16 にした（[14](14-postflop-all-cards.md) §10）。
- **reach**: 決定ノードとリバー開始点は v2 と同じ定義（両者のレンジとカードの確率を含む、そのラインが起きる確率）。v2 のチャンスノードは常に 1.0。**アプリが使うのは、配ったカードの確率を除いた値** `lineReach`（`web/src/lib/postflop/replay.ts`。「このボードでこのラインになる割合」）: スポット練習の出題（1% 以上のライン。ラインは割合の平方根で、カードは均等に選ぶ）と、Study の「この展開になる確率」。reach のままだと、全カードの解ではターンが 1/49、リバーが 1/2352 になる（そのため 3-3-7 から 2026-12-24 まで、スポット練習で「リバー」は 1 問も出ず、「ターン」が出るのも 252 フロップ中 22 だけだった）。
- **書き出す範囲（`min_reach`）**: v3 では「**配ったカードを条件にした到達**」（`reach / そこまでのカードの確率`。ターンのノードならそのターンのカードが出たときにそのラインに来る確率）で判定する（既定 0.4%）。v2 の判定（カード込みの到達）のままだと、ターンが 49 枚になると 1 枚あたりの到達が 1/49 になり、ほぼ全部落ちる（テスト `v3_min_reach_is_conditional_on_the_cards`）。リバー開始点も同じ条件つきの到達で判定する。
- **読み込み**: Rust は `measure.rs` の `parse_tsp1`（v2・v3 両方。`FileNode::ranges`、`QRange::dense`）、web は `lib/postflop/decode.ts` の `decodeFlop`（v2・v3 両方。`PfFlop.version`、リバー開始点は `type: "chance"`・辺なし・`riverStart`）。`decodeFlop` は木（ノードと辺）だけをその場で読み、決定ノードの数字（`data`）とリバー開始点のレンジは、画面が最初に見たときに元のバイト列から読んで取っておく（1 フロップのメモリが平均 13.5 → 5.7 MB、読む時間が 73 → 2.4 ms。REFACTOR_PLAN 6-3）。`riverStartRanges(flop, nodeId, riverCard)` が、選んだリバーのカードのコンボを 0 にした両者のレンジ（1,326 幅）を返す（ボード上のカードや、リバー開始点でないノードは `null`）。固定データ: `web/src/lib/__tests__/fixtures/tsp1-v3.bin`（Rust のテスト `v3_fixture_for_the_web_tests` が書き、一致を検査する）。
- **互換**: v2 のファイルはそのまま読める。v2 の読み手（3-3-5 より前のアプリ）は version 3 を拒否する。`index.json` の形は変えない（`turnCards` 49・`riverCards` 48 で全カードの解と分かる）。`gen_postflop --all-cards` はフロップごとに `<n>.bin` と `<n>.stats.json` をすぐ書き、`index.json` を書き直す（中断しても済んだフロップは失わず、再実行で飛ばす）。

### ベットのサイズ（`scenarios[].bets`）

各シナリオは、解いたときのベットのサイズを `bets` に持つ（REFACTOR_PLAN 3-4。`gen_postflop --sizes` が書く）。フロップ・ターン・リバーの順に、ポットに対する割合の一覧（例: 今のサイズは `[[0.33,0.75],[0.66],[0.5,1]]`）。端末のリバーの解き直しは、このリバーのサイズで木を作る（`lib/postflop/river.ts` の `riverBets`）。`measure_exploit` も、このサイズで木を作り直して測る。**`bets` の無い `index.json`（3-4 より前に書いたもの）は今のサイズ**として読む（`RIVER_SETTINGS`・`Config::default()`）。項目を足しただけで、ほかの項目の意味は変えていない。リバーの解き直しのキャッシュのキーは、リバーのサイズが今のサイズと違うときだけ、その一覧を含む（今のデータで解いたリバーのキーは変わらない）。

### シナリオの接続条件（`scenarios[].pre`）

各シナリオは、どのプリフロップのラインの続きかを `pre` に持つ（REFACTOR_PLAN 2-4）。シナリオのラインは `solver/src/scenarios.rs` の `SCENARIOS` に局面キーで書いてあり、`gen_postflop` はそれをプリフロップ解でたどって（無ければ止まる）、アプリと同じ書き方に直して書く。レンジも同じラインの最後のアクションから切り出す。3 ベットが 2 サイズになってから（REFACTOR_PLAN 3-4）は、キーがサイズを名指しするので、`3bp-btn-bb` は 11bb の 3 ベットの続き（9bb の 3 ベットのポットはまだ解いていない）。

```json
"pre": { "stack": 100, "oopSeat": "BB", "ipSeat": "BTN", "oopPath": "F-F-F-R2.5-F-C", "ipPath": "F-F-F-R2.5" }
```

- `stack`: 続き元のプリフロップ解の深度（bb）。この深度の解でだけ接続する（同じ 2.5bb オープンでも 40bb の解からは、100bb 前提のこのシナリオには入らない）。
- `oopSeat` / `ipSeat`: 席の名前（マニフェストの `players`）。
- `oopPath` / `ipPath`: そのプレイヤーの**最後のプリフロップのアクションまで**のライン。書式は下の「局面キー」と同じトークン列（`F`・`X`・`C`・`R<to>`・`A<to>` を `-` でつなぐ）。片方がもう片方の頭の部分になる（後に動いた人のラインが全体）。
- 通しプレイ（`lib/postflop/link.ts`）は、プリフロップのハンドがヘッズアップのフロップで終わったとき、残った 2 人の席と、各自の「最後のアクションまでのライン」がこの 2 本と一致するシナリオへ続ける。投入額は直書きしない。プリフロップのサイズを変えたら、`pre` を作り直せば接続も追従する（作り直さなければ接続が切れるだけで、誤ったシナリオには入らない）。

## 局面キー（ノード番号に依存しない局面の名前）

ノード番号・チャンク番号・フロップの添字（`<flopIndex>`）は、解を作り直すと変わりうる。記録やリンクに使う安定した名前として、**アクション列とボードだけで決まる文字列**を使う（`web/src/lib/solution/positionKey.ts`、`web/src/lib/postflop/positionKey.ts`）。バイナリ形式には含まれず、木から計算する。

| 記号 | 意味 | 金額 |
|------|------|------|
| `F` | フォールド | — |
| `X` | チェック（払う額が無いとき。プリフロップではリンプ後の BB） | — |
| `C` | コール（プリフロップのリンプを含む） | — |
| `B<額>` | ベット（ポストフロップのみ。相手のベットが無いとき） | 下記 |
| `R<額>` | レイズ | 下記 |
| `A<額>` | オールイン | 下記 |
| `Td` など | ターン / リバーのカード（ポストフロップのみ。ランク `2-9TJQKA` + スート `cdhs`） | — |

- 金額は **総額**（bb）。プリフロップは「そのアクション後の自分の投入総額（raise-to）」、ポストフロップは「そのストリートでの自分の投入総額」（`TSP1` の `amount` と同じ）。0.01bb に丸め、末尾の 0 を落とす（`2.5`、`11`、`13.25`）。
- 同じストリートのアクションは `-` でつなぐ。カードの前後は `/`。アクションが 1 つも無い局面（ルート）は `root`（キーが空文字になることはない）。
- プリフロップの例: `root`（UTG の判断）、`F-F-R2.5-F-F`（CO の 2.5bb オープンに BB が判断）、`F-F-F-F-C`（SB リンプに BB が判断）、`F-F-F-R2.5-F-R11-R25.5-A100`。プリフロップを終わらせるアクション（例 `F-F-R2.5-F-F-C`、リンプ後の BB のチェック）の先には判断が無いので、そのキーは `null` になる（今の出荷データでは `X` を含むキーは現れない）。
- ポストフロップの例: `X-B1.75-C`（フロップが終わり、ターンのカードを配る所）、`X-B1.75-C/Td`（ターン Td の最初の判断）、`X-B1.75-C/Td/X-X/2c/B4.25`。
- プリフロップのキーは 1 つの解（深度）の中で一意。深度は解の ID（`cash6max-100bb`）で別に持つ。ポストフロップのキーは 1 シナリオ × 1 フロップの中で一意。
- フロップは添字ではなくボード文字列で識別する: `flopKey(board)` = 3 枚を空白なしで、ランクの高い順、同じランクはスート `s > h > d > c` の順（カード番号 `rank*4+suit` の降順）。`"As 7d 2c"` → `As7d2c`、`"8c 8d 3s"` → `8d8c3s`。カードの並びが違っても同じ文字列になる。
- キーから番号を引く関数（`resolvePreflopKey` / `resolvePostflopKey`）は、その局面が木に無ければ `null` を返す（例外は投げない）。出荷データはターン / リバーのカードを一部だけ持ち、稀なラインを省くので、「そのカードやラインが木に無い」も `null`。表記が正規形でないもの（小文字、区切りの間違い、`2.50`）も `null`。

### 記録が持つ局面（`pos` / `solution` / `build`）

練習の記録（`Attempt`）、間隔反復の項目（`SrsItem`）、取り込んだハンドの判断（`DecisionInfo`）、練習セットの問題は、局面を次の 3 つで持つ（`web/src/lib/practice/position.ts`）。`solution` と `pos` は必須。ノード番号（`nodeId`）も書く記録があるが参考値で、読むときは必ず `pos` から現在の番号を引き直す（練習セットの問題は番号を持たない）。

| 項目 | プリフロップ | ポストフロップ |
|------|--------------|----------------|
| `solution` | `cash6max-<深度>bb` | `post:<シナリオ>`（フロップの添字を含めない） |
| `pos` | 上の局面キー（例 `F-F-R2.5-F-F`） | `<flopKey>@<局面キー>`（例 `As7d2c@X-B1.75-C/Td`、フロップの最初の判断は `As7d2c@root`） |
| `build` | その深度のビルド ID（`public/solutions/index.json`） | そのフロップのファイルのビルド ID（`public/postflop/index.json`） |

- 区切りの `@` は 1 つだけ。フロップの文字列にも局面キーにも現れない（使う文字は英数字と `.` `-` `/`）。
- ポストフロップの `pos` の解決: `@` の前を `index.json` の `flops`（ボード文字列の一覧）から `flopKey` で探して現在の添字を得る → そのフロップを読み込む → `@` の後ろを `resolvePostflopKey` にかける。どこかで見つからなければ「引けない」（`null`）。
- 引けない記録（今の解にその局面が無い）は、成績の集計には数えるが、Study へのリンクは出さず、復習や練習セットの問題にもしない。
- `build` は「どのデータで採点したか」の記録で、局面の解決には使わない。
- **Solve で保存した解で練習した記録**（REFACTOR_PLAN 5-10、docs/17 G12）: `solution` は `post:solve:<保存した解の id>`（`parseSolveSolution`。`parsePostSolution` は読まないので、出荷したシナリオと取り違えない）。`pos` は同じ形で、ボードはその解のボード（ターン・リバーから解いた解では 4・5 枚）。`build` は無い。局面は、その端末に解が残っていればその解の中で引き、ミスノートからは `/study/postflop/#solve=<id>&p=<pos>` で開く。解を消した端末や、同期で届いた別の端末では引けない（成績には数える）。席は Solve 画面で付けた名前（`BB`・`BTN` など）から引き、席の名前でなければ 0。
- 間隔反復の主キーは `k:<solution>:<pos>:<hand>`（番号を含まない）。キー文字列は分解せず、項目の `solution`・`pos`・`hand` を読む。
- **古い記録**（`pos` が無い。ポストフロップは `solution` が `post:<シナリオ>/<フロップの添字>`、間隔反復のキーは `<node>:<hand>` / `<solution>:<node>:<hand>` / `p:<シナリオ>/<添字>:<node>:<combo>`）は読まない。IndexedDB を v4 に上げるときに消し、バックアップと同期からも取り込まない（[02](02-data-model.md)「古い形式の記録」、`web/src/lib/storage/obsolete.ts`）。変換はしない。

### Study のリンク（`web/src/lib/study/links.ts`）

Study 画面のアドレスと保存局面の `href` も、番号ではなく局面キーで局面を持つ。

| 画面 | 形 | 例 |
|------|----|----|
| プリフロップ | `/study/#d=<深度>[&g=mtt][&t=<席の数>]&p=<局面キー>[&h=<ハンドクラス>]` | `/study/#d=100&p=F-F-R2.5-F-F&h=14`、`/study/#d=100&t=9&p=F`、`/study/#d=40&g=mtt&t=9&p=root`（`g=` が無ければキャッシュ） |
| ポストフロップ | `/study/postflop/#s=<シナリオ>&p=<flopKey>@<局面キー>` | `/study/postflop/#s=srp-btn-bb&p=QsJd6s@X-B1.75-C/Td` |

- `t=` は 6 席でない卓のときだけ書く（REFACTOR_PLAN 3-6）。`d=` があって `t=` の無いアドレスは 6 席（3-6 より前に書かれたアドレスはすべて 6 席）。出荷していない卓は今の卓、その卓に無い深度は今の深度（卓が替わるときは、その卓のいちばん近い深度）で `p=` を引く。
- Study 画面は `p=` を読み込んだ解で引き直す（`preflopTarget`、`postflopTargetFlop` → `postflopTarget`）。今の解に無い局面・フロップは、エラーにせずルート（フロップが無ければ最初のフロップ）を開く。
- 画面が書き出すアドレスと保存する `href` は `p=` だけ。`p=` の無い `href`、`n=`・`f=` を含む `href` は保存局面として受け付けない（`isPositionHref`）。
- 以前の形（`#d=40&n=12`、`#s=…&f=2&n=0`）は**読み取りだけ**続ける。手で書かれた・共有されたアドレスが残りうるため。番号なので、解を作り直した後は別の局面を開くことがある。ポストフロップは開いた後にアドレスを `p=` の形に書き直す。
- 読み書きは `lib/util/hooks.ts` の `useAddress`・`writeAddress` だけで行う。履歴の状態を付けずに書くと、Next が画面の移動として扱う（REFACTOR_PLAN 6-9）。

## 前方互換
- `format` を上げて互換を管理する。ローダーは未知の `format` を拒否する。
- ポストフロップは上記 `TSP1` で実装済み（Phase 3）。集計レポート用の要約は `index.json` の `stats` に入っている。
  - 集計レポートの指標（`lib/postflop/report.ts`、REFACTOR_PLAN 5-9・docs/17 G11）はこの `stats` だけから作る: OOP・IP の順に、チェック・ベット頻度（IP のベットは OOP のチェックの後）、**サイズごとのベット頻度**（`oopActs`・`ipActs` にあるサイズをそのまま並べる。名前は `oop@1.75`・`ip@4.25` のように bb の額、画面ではポットに対する % で出す。解き直したシナリオのサイズが変わっても、データにあるサイズが出る）、レンジ・エクイティ（`eqOop`・`eqIp`）。IP の大きいベット（ポットの 50% 以上）の頻度は、その大きさのサイズが 2 つ以上あるときだけ出す（1 つなら、そのサイズの頻度と同じ数字）。テクスチャ（ハイカード・スート・つながり・ペア）を組み合わせて絞り込める。
  - **EV と EQR は出していない。** `stats` に無く、フロップのファイル（1 つ 1〜4 MB、シナリオごとに 19〜47 MB）を全部読まないと作れないため。`stats` に足すのは解データを作り直す量産のステップ（`npm run solutions:pack` の `index.json`）で行う。
  - 同型(スート置換)で1,755種に縮約する案は、計算量の都合で未実装。
- Solve（Phase 4）の結果は同じ形式で書き出し、IndexedDB/Supabase Storage に保存して Study で開く。
