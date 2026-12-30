#!/usr/bin/env bash
# REFACTOR_PLAN 5-14: 全カードのフロップを、クラウドのコンテナ（4 コア・15 GB）で少しずつ解く。
# バックグラウンドの 1 回の仕事は 2 時間までなので、「残り時間に入りそうなフロップ」だけを順に解いて終わる。
# 済んだフロップは飛ばすので、同じコマンドをくり返せばよい。答えは PC で解いたものとビット単位で同じ（docs/14 §27-6）。
#
#   bash scripts/cloud-run.sh <分> <シナリオ:フロップ> ...     # 例: cloud-run.sh 115 3bp-btn-bb:21 srp-btn-bb:21
#
# 環境変数: OUT_DIR（既定 out）、THREADS（既定 nproc）、BIN（既定 target/release/gen_postflop）
set -u
cd "$(dirname "$0")/.." || exit 1   # solver/
until=$((SECONDS + ${1:?分} * 60)); shift
out_dir=${OUT_DIR:-out}
out="$out_dir/postflop-plan"
bin=${BIN:-target/release/gen_postflop}
[ -x "$bin" ] || { echo "$bin がありません: RUSTFLAGS='-C target-cpu=native' cargo build --release --bin gen_postflop"; exit 1; }
bash scripts/pc-pre.sh "$out_dir" 100 40 || exit 1
mkdir -p "$out"

# 1 フロップの見込み（秒）: 同じシナリオで済んだ分のいちばん長い時間、無ければ 3-5 の結果からの見込み（docs/14 §29）
expected() {
  local most
  most=$(cat "$out/$1"/*.secs 2>/dev/null | sort -n | tail -n 1)
  [ -n "$most" ] && { echo "$most"; return; }
  case $1 in
    3bp-co-btn) echo 420 ;; 3bp-*) echo 300 ;;
    *-40bb) echo 1100 ;; srp-utg-bb | srp-hj-bb | srp-btn-sb) echo 1700 ;; *) echo 2700 ;;
  esac
}

left=0
for job in "$@"; do
  sc=${job%:*} fl=${job#*:}
  [ -f "$out/$sc/$fl.bin" ] && [ -f "$out/$sc/$fl.stats.json" ] && [ -f "$out/$sc/$fl.g1.json" ] && continue
  need=$(expected "$sc")
  if [ $((SECONDS + need * 11 / 10)) -gt "$until" ]; then left=$((left + 1)); continue; fi
  t0=$SECONDS
  nice -n 19 "$bin" --all-cards --g1-target 0.3 --pre "$out_dir/pre/cash6max-100bb" --out "$out" --scenario "$sc" --only-flop "$fl" \
    --threads 1 --solve-threads "${THREADS:-$(nproc)}" --sizes plan --half --update alt-dcfr-b05 > "$out_dir/gen-$sc-$fl.log" 2>&1
  rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "$(date -u +%H:%M) $sc $fl: 終了コード $rc（$out_dir/gen-$sc-$fl.log）"
    tail -n 3 "$out_dir/gen-$sc-$fl.log"
    [ "$rc" -eq 3 ] || exit "$rc"   # 3 = 目標に届かなかった（書いてはある）
  fi
  echo $((SECONDS - t0)) > "$out/$sc/$fl.secs"
  echo "$(date -u +%H:%M) $sc $fl: $((SECONDS - t0)) 秒  $(sed -n 's/.*"iterations":\([0-9]*\),"g1Pct":\([0-9.]*\).*/\1 反復 G1 \2%/p' "$out/$sc/$fl.g1.json")  $(grep -o 'peak RSS [0-9.]* GB' "$out_dir/gen-$sc-$fl.log" | tail -n 1)"
done
echo "時間に入らずに残した数: $left"
