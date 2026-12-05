#!/usr/bin/env bash
# 出荷済みのプリフロップ解（web/public/solutions/cash6max-<深さ>bb）を、ソルバーの道具が読む生の形で
# <出力先>/pre/cash6max-<深さ>bb に展開する。出荷物が変わったら（3-4 で 3 ベットを 2 サイズにした解など）展開し直す（印は .from）。
#
#   bash scripts/pc-pre.sh <出力先（OUT_DIR）> 100 40
#
# pc.sh・pc-run.sh・pc-g2.sh が使う。道具の --pre は 100bb の解で、40bb のシナリオ（REFACTOR_PLAN 3-5）は、その隣の
# cash6max-40bb を読む（scenarios::pre_dir）。
set -u
cd "$(dirname "$0")/.." || exit 1   # solver/
out_dir=$1
shift
for depth in "$@"; do
  src=../web/public/solutions/cash6max-${depth}bb
  dst=$out_dir/pre/cash6max-${depth}bb
  [ -f "$src/manifest.json.gz" ] || { echo "$src がありません"; exit 1; }
  mkdir -p "$dst"
  stamp=$(cksum < "$src/manifest.json.gz")
  if [ "$(cat "$dst/.from" 2>/dev/null)" != "$stamp" ]; then
    rm -f "$dst"/*.bin "$dst/manifest.json"
    for f in "$src"/*.gz; do gzip -dc "$f" > "$dst/$(basename "$f" .gz)" || exit 1; done
    echo "$stamp" > "$dst/.from"
  fi
done
