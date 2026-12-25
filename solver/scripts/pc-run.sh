#!/usr/bin/env bash
# REFACTOR_PLAN 3-3-7: 量産の測定と本番を、この PC で回す（Linux / macOS / Windows は WSL2 の中で）。
#
#   bash solver/scripts/pc-run.sh measure   # As7d2c の 1 フロップだけ。秒/反復・反復数・G1 の推移を測る
#   bash solver/scripts/pc-run.sh all       # 3 シナリオ × 全フロップ（SCENARIOS で変えられる）。止まったら同じコマンドで続きから
#
# 環境変数（どれも省略できる）:
#   SOLVE_THREADS  1 フロップを解くスレッド数（既定: nproc）。12 コア 24 スレッドの CPU なら 12 と 24 を比べるとよい
#   FLOPS_AT_ONCE  同時に解くフロップ数（既定: 1。メモリは 1 フロップ最大約 14 GB。フロップの 3 枚のマークがばらばらなら約 20 GB。docs/14 §27）
#   OUT_DIR        出力先（既定: out）
#   POSTFLOP_DIR   結果を書くディレクトリの名前（OUT_DIR の下。既定: postflop-plan）
#   G1_TARGET      G1 の目標（% of pot、既定: 0.3）。解き方は gen_postflop --all-cards の既定（alt-dcfr-b05。REFACTOR_PLAN 6-1）
#   EXTRA_ARGS     gen_postflop にそのまま渡す引数（既定: "--half"。サイズは gen_postflop の既定の plan。前のサイズなら
#                  "--sizes current"。REFACTOR_PLAN 3-4 (4)、2026-12-13 に既定を出荷データに合わせた）
#   CHECKPOINT_MINUTES  途中保存の間隔（分、既定 10）。精度を測る直前にだけ保存する。1 つ最大約 10 GB
#   SCENARIOS      all で解くシナリオ（空白区切り。既定: 出荷中の 3 つ）。3-5 の候補（scenarios::CANDIDATES）も名前で解ける
#   INDEX_SCENARIOS  最後に書く index.json に載せるシナリオ（カンマ区切り。既定: 出荷中の 3 つ）。候補を足した量産では、
#                  出荷中の分と合わせて全部を書く（書いていないシナリオは載らない）
#
# 終わっても、Ctrl-C で止めても、$OUT_DIR/pc-report.txt（機械の情報・秒/反復・G1 の推移）を書く。それを貼ってください。
# 長く回すときは tmux の中か nohup で（例: nohup bash solver/scripts/pc-run.sh all > run.log 2>&1 &）。電源に繋ぎ、スリープしない設定に。
set -u
cd "$(dirname "$0")/.." || exit 1   # solver/
mode=${1:-measure}
threads=${SOLVE_THREADS:-$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)}
at_once=${FLOPS_AT_ONCE:-1}
out_dir=${OUT_DIR:-out}
pre="$out_dir/pre/cash6max-100bb"
out="$out_dir/${POSTFLOP_DIR:-postflop-plan}"
g1_target=${G1_TARGET:-0.3}
report="$out_dir/pc-report.txt"
extra=${EXTRA_ARGS-"--half"}
ck_minutes=${CHECKPOINT_MINUTES:-10}
# この PC の CPU の命令で作る（答えは同じビットで、リバーの計算が速い。REFACTOR_PLAN 6-1）
export RUSTFLAGS="${RUSTFLAGS--C target-cpu=native}"

command -v cargo >/dev/null || { echo "Rust が見つかりません。次を実行してから、ターミナルを開き直してください:"; echo "  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"; exit 1; }
case "$mode" in measure | all) ;; *) echo "使い方: bash solver/scripts/pc-run.sh measure|all"; exit 1 ;; esac
mkdir -p "$out_dir" "$pre" "$out" "$out_dir/ck"

mem_gb=""
[ -r /proc/meminfo ] && mem_gb=$(awk '/MemAvailable/ { printf "%d", $2 / 1048576 }' /proc/meminfo)
disk_gb=$(df -Pk . | awk 'NR == 2 { printf "%d", $4 / 1048576 }')
echo "空きメモリ ${mem_gb:-?} GB（1 フロップあたり最大約 14 GB、マークがばらばらのフロップは約 20 GB）、空きディスク ${disk_gb:-?} GB（途中保存に最大約 30 GB）、スレッド $threads、同時フロップ $at_once"
[ -n "$mem_gb" ] && [ "$mem_gb" -lt $((14 * at_once + 2)) ] && echo "警告: メモリが足りないかもしれません（他のアプリを閉じるか、WSL2 なら .wslconfig の memory を増やす）"
[ -n "$disk_gb" ] && [ "$disk_gb" -lt 30 ] && echo "警告: ディスクの空きが 30 GB 未満です"

report() {
  {
    echo "== $(date -u +%FT%TZ)  mode $mode  commit $(git rev-parse --short HEAD 2>/dev/null)"
    echo "CPU: $(lscpu 2>/dev/null | sed -n 's/^Model name: *//p')  nproc: $(nproc 2>/dev/null)  solve-threads: $threads  flops at once: $at_once"
    echo "RAM: $(grep MemTotal /proc/meminfo 2>/dev/null)  available at start: ${mem_gb:-?} GB   disk free at start: ${disk_gb:-?} GB"
    command -v nvidia-smi >/dev/null && echo "GPU: $(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null)"
    echo "--- the logs (s/iteration, G1 values, misses)"
    for l in "$out_dir"/gen-*.log; do
      [ -f "$l" ] || continue
      echo "# $l"
      grep -E "s/iteration|value |NOT REACHED|iterations: |resumed" "$l" | tail -n 25
    done
    echo "--- the .g1.json of the flops written"
    for f in "$out"/*/*.g1.json; do [ -f "$f" ] && echo "$f: $(cat "$f")"; done
  } > "$report" 2>&1
  echo
  echo "=> $report を、そのまま貼ってください。"
}
trap report EXIT

echo "ビルド中..."
cargo build --release --bin gen_postflop || exit 1
# 出荷済みのプリフロップ解（100bb と、3-5 の 40bb のシナリオが使う 40bb）を展開する（済んでいれば飛ばす）
bash scripts/pc-pre.sh "$out_dir" 100 40 || exit 1

run() { # scenario [more gen_postflop arguments]
  local sc=$1
  shift
  # shellcheck disable=SC2086 # EXTRA_ARGS is a list of arguments
  ./target/release/gen_postflop --all-cards --g1-target "$g1_target" --pre "$pre" --out "$out" --scenario "$sc" "$@" \
    --threads "$at_once" --solve-threads "$threads" --checkpoint "$out_dir/ck" --checkpoint-minutes "$ck_minutes" $extra 2>&1 | tee -a "$out_dir/gen-$sc.log"
  return "${PIPESTATUS[0]}"
}

if [ "$mode" = measure ]; then
  run srp-btn-bb --only-flop 0
  exit $?
fi
# shellcheck disable=SC2086 # SCENARIOS is a list of names
for sc in ${SCENARIOS:-srp-btn-bb srp-co-bb 3bp-btn-bb}; do
  run "$sc"
  rc=$?
  # 3 = 目標に届かないフロップがあった（書いてあるので先へ進む。最後に報告に載る）。それ以外は止める
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 3 ]; then
    echo "$sc が終了コード $rc で止まりました。同じコマンドをもう一度実行すると、続きから回します。"
    exit "$rc"
  fi
done
# 1 つのシナリオを解く gen_postflop は、index.json をそのシナリオの分だけで書き直す。最後に、シナリオを指定せずに 1 回
# 流して、3 シナリオ分の index.json にする（全フロップが書いてあるので、解かずに飛ばして index.json だけを書く）。
# 2026-12-03 の作り直しでは、これが無くて 3bp-btn-bb の分だけになった（docs/14 §18-5）。INDEX_SCENARIOS があれば、その全部で。
index_args=()
[ -n "${INDEX_SCENARIOS:-}" ] && index_args=(--scenario "$INDEX_SCENARIOS")
# shellcheck disable=SC2086 # EXTRA_ARGS is a list of arguments
./target/release/gen_postflop --all-cards --g1-target "$g1_target" --pre "$pre" --out "$out" ${index_args[@]+"${index_args[@]}"} $extra 2>&1 | tail -n 3 | tee -a "$out_dir/gen-index.log"
echo "全シナリオが済みました。"
