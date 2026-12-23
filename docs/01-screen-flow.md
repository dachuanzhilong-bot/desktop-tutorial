# 01. 画面遷移図

## 全体

```mermaid
flowchart TD
  Splash([起動 / PWA]) -->|初回のみ| Tour[オンボーディング 3分ツアー]
  Splash --> Home
  Tour --> Home
  Tour -->|練習をはじめる| PracticeSetup

  Home[ホーム: 今日の目標・連続日数・苦手] --> Study
  Home --> PracticeSetup
  Home --> Stats
  Home -->|苦手スポット| PracticeSetup

  subgraph Tabs[下部タブ]
    Home
    Study[Study: 解の閲覧]
    PracticeSetup[Practice: 条件設定]
    Stats[成績ダッシュボード]
    Settings[設定]
  end

  PracticeSetup --> Session[練習セッション]
  Session --> Summary[セッション結果]
  Summary --> Stats
  Summary --> PracticeSetup
  Stats -->|苦手スポットで練習| PracticeSetup
  Settings --> Glossary[用語集]
  Settings --> Roadmap[ロードマップ]
  Settings --> Tour

  %% Phase 3+
  Study --> Post[ポストフロップ Study]
  Study --> Report[集計レポート]
  Report -->|フロップを開く| Post
  Post -->|フロップ・ターン・リバー| Post
  Study -.->|Phase4| Solve[Solve: カスタム計算]
  Solve -.-> Study
  Home -.->|Phase4| Builder[Range Builder]
  Home -.->|Phase5| Analyze[Analyze: ハンド履歴]
  Analyze -.->|練習セット| PracticeSetup
  Analyze -->|リプレイ| Replay[ハンドのリプレイ]
  Settings -.->|Phase5| Login[ログイン/同期]
```
実線＝Phase 2で実装済み、点線＝予定。

## Practice セッションの状態遷移

```mermaid
stateDiagram-v2
  [*] --> loading: 開始 / 次のハンド
  loading --> animating: 局面と手札を決定
  loading --> empty: 条件に合う局面なし
  animating --> animating: 相手のアクションを1手ずつ再生
  animating --> asking: 自分の番
  animating --> handEnd: (通しプレイ) 決着
  asking --> answered: 選択 / 時間切れ(自動フォールド)
  answered --> animating: (通しプレイ) 続きの局面
  answered --> loading: 次のハンド
  handEnd --> loading: 次のハンド
  answered --> summary: 終了
  asking --> summary: 終了
  summary --> loading: もう一度
  summary --> [*]
```

- **スポット練習**: 毎回ランダムな局面で1手だけ判断。
- **通しプレイ**: 手札が配られ、相手は解の頻度に従って自動で動き、自分の番ごとに採点。決着まで続く。
- **ポストフロップ練習**: スポット(ストリート指定)と通しプレイ(フロップ〜リバー、相手は解どおり)。プリフロップの通しプレイがヘッズアップのフロップに着くと「フロップへ進む」で続きから。
- **RNGモード**: 頻度と乱数(1–100)を表示し、乱数が指すアクションを選ぶ練習。乱数に従わなかった場合は判定が「不正確」以下に制限される。
- **サイズをまとめて答える**（REFACTOR_PLAN 5-2、[17](17-feature-gaps.md) G1）: ベット・レイズ（オールインを含む）が 2 つ以上ある局面で、それを 1 つの答え「ベット」「レイズ」にする（サイズは選ばない）。頻度はサイズの合計、EV はいちばん良いサイズの値で採点する。ハンドはそのサイズで続く。キーは R（A も同じ答え）、数字は答えの番号。RNG モードでは乱数が指すサイズを含む答えが正解。作りは `web/src/lib/practice/sizeGroups.ts`。
- **ボードの種類**（REFACTOR_PLAN 5-7、[17](17-feature-gaps.md) G10）: ポストフロップ練習の条件で、フロップを種類（高いカード・スート・つながり・ペア。分け方は集計レポートと同じ `lib/postflop/report.ts`）で絞る。選択肢には種類ごとのフロップの数を出す。フロップを 1 つ決めて来たとき（「このフロップを練習」）はそちらが優先（`lib/postflop/boardFilter.ts`）。
- **条件の保存**（REFACTOR_PLAN 5-7、[17](17-feature-gaps.md) G2）: 練習の条件（モード・深度・席・スポット・ハンドの範囲・ボードの種類・RNG・タイマー・サイズをまとめて答えるか）に名前をつけて保存し、練習の画面の上の「保存した条件」から 1 タップで始める。名前の初期値はモードと選んだもの（例「スポット練習 · 40bb · BTN」）。プリフロップは保存したときの解（卓・深度・レーキ）に切り替えてから始め、名前を問題の上に出す。その解が無くなっていれば、いまの解で始める。ポストフロップで 1 つに決めたフロップは番号ではなくボード（「Qs Jd 6s」）で覚える（番号は解データを作り直すと変わりうる）。シナリオかフロップがいまのデータに無い条件は、一覧に残したまま「この条件のデータがありません」と出し、始められなくする。保存先は端末の `meta` の `practice.presets`（[02](02-data-model.md)）。バックアップに入り、同期はしない。

## Study の操作

```mermaid
flowchart LR
  Line[アクションライン\nパンくずチップ] -->|タップで巻き戻し| Node
  Node[ノード: 判断するプレイヤーの戦略] -->|次のアクションボタン| Node
  Node --> Grid[13×13 レンジ表]
  Grid -->|タップ| Hand[ハンド詳細: 頻度・EV・エクイティ・EQR]
  Grid -->|長押し| Peek[頻度のポップアップ]
  Node --> Modes{表示切替}
  Modes --> S[戦略] & E[EV] & Q[エクイティ] & W[レンジの濃さ]
  Node --> Filters[ハンド種別 / ブロッカー]
  Node --> Kinds[ハンドの種類ごとの打ち方]
  Node --> Cmp[レンジ比較 / エクイティ分布]
```
URLの `#d=<深度>&p=<局面キー>`（6 席でない卓は `&t=<席の数>` が付く。ポストフロップは `#s=<シナリオ>&p=<フロップ>@<ライン>`）で局面を共有できる（[03](03-solution-format.md)「Study のリンク」）。ノード番号の `#n=` は読み取りだけ残してある。

**ボードの種類で絞る**（REFACTOR_PLAN 5-14）: ポストフロップのフロップの列の上に「ボードの種類」のメニューがある。ハイカード・スート・つながり・ペアの 1 つを選ぶと、列にはその種類のフロップだけが並ぶ（練習の条件と同じ部品 `BoardKindSelect`、同じ分け方 `lib/postflop/boardFilter.ts`）。見ているフロップがその種類なら、局面もそのまま。違うときは、その種類の最初のフロップを最初の局面で開く（見ているフロップが列に無い、という状態を作らない）。絞り込みは保存せず、リンクにも入れない。

**共有ボタン**（REFACTOR_PLAN 5-7、[17](17-feature-gaps.md) G8）: Study（プリフロップ・ポストフロップ）の「この局面を保存」の横。スマホ（指で触る画面）で共有の画面がある端末では共有の画面を開き、それ以外ではリンク（選んでいるハンドも入る。ベースパスつきの完全な URL）をコピーする。結果は「リンクをコピーしました」と、ボタンの外の読み上げ領域に出す。コピーできなかったときは、そのリンクを入力欄に出して手でコピーできるようにする。アプリが外に何かを送ることはない（`lib/util/share.ts`、`share.test.ts`・`e2e/share.spec.ts`）。

**ハンドの種類ごとの打ち方**（REFACTOR_PLAN 5-3、[17](17-feature-gaps.md) G3）: アクション内訳の下に、レンジを重ならない種類に分けて、種類ごとにレンジの中の割合と、打ち方の帯グラフを出す。割合の合計は 100%、種類ごとの打ち方を割合で重ねるとアクション内訳と一致する（`breakdown.test.ts` が解データで確かめる）。

- プリフロップ: ハイペア（TT+）・ローペア・スーテッドA・スーテッドブロードウェイ（KQs-JTs）・スーテッドコネクター（T9s-32s）・スーテッドギャッパー（J9s-42s）・その他のスーテッド・オフスートブロードウェイ（AKo-JTo）・その他のオフスートの 9 つ。重みはコンボ数 × その局面に来る割合（`lib/study/breakdown.ts`）。
- ポストフロップ: ペア以上のハンドは役で（セット/ストレート以上・ツーペア・オーバーペア・トップペア・ミドル/ボトムペア）、ペアの無いハンドはドローで（コンボドロー・フラッシュドロー・ストレートドロー・ノーペア）分ける。ハンド種別のフィルター（ドロー付きのペアが両方に入る）と違い、1 つのコンボは 1 つの種類だけに入る。役の種類と「ノーペア」は、同じ名前のフィルターで見える数字と一致する（`lib/postflop/breakdown.ts`）。

**アクションごとのEV**（REFACTOR_PLAN 5-4、[17](17-feature-gaps.md) G5）: ハンドの詳細に、アクションを EV の高い順に並べ、EV（bb）・最善との差・練習での判定を出す。判定は練習の採点（`lib/practice/grading.ts`）を同じ数字で行ったもので、Study で見た判定と、練習でそのアクションを選んだときの判定は一致する（`evCompare.test.ts`）。プリフロップはハンドクラスの数字。ポストフロップは練習がコンボごとに採点するので、コンボの表で押したコンボ（初めはレンジにある最初のコンボ）の数字を出す（`comboStats`、`lib/postflop/practice.ts`）。

**ターン別レポート**（REFACTOR_PLAN 5-5、[17](17-feature-gaps.md) G4）: ポストフロップでターンが配られる局面に、ターンそれぞれ（解データにあるもの。ほぼ来ないラインで書いていないターンは除く。49 枚のうち数枚が無いことがある）の、最初に動く人の戦略（アクションの割合）と、そのレンジのエクイティを一覧にする。カード順・ベットが多い順・エクイティが高い順に並べ替えられ、押すとそのターンを開く。値は Study でそのターンを開いたときのアクション内訳・平均エクイティと同じ計算（`mixOf`・`rangeEquity`、`lib/postflop/turnReport.ts`。`turnReport.test.ts` が 2 フロップで確かめる）。
