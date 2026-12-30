#!/bin/bash
# The pre-flop solutions from the flops themselves (REFACTOR_PLAN 6-11, docs/07 §2).  One round: solve flops on the ranges of the last solution
# (measure_lines), make the table of what a flop is worth from all rounds (fit_lines), solve again with it (gen_preflop --lines).
#
#   scripts/pre-loop.sh ROUND       measures on $OUT/r(ROUND-1), solves $OUT/r(ROUND); about an hour on 4 cores
#
# $OUT/r0 is the solution to start from (raw).  $OUT/r(N).tsv holds the measurements made on r(N).
set -euo pipefail
cd "$(dirname "$0")/.."
n=$1; last=$((n - 1))
OUT=${OUT:-out/pre-loop}; BIN=${BIN:-target/release}; LINES_FILE=${LINES_FILE:-data/lines-6max.tsv}
TABLE_ARGS=${TABLE_ARGS:---seats 6 --stack 100 --ante 0}  # the table and the depth, for the lines
SOLVE_ARGS=${SOLVE_ARGS:---seats 6 --stack 100 --iters 800 --polish 1200}
DEEP_FLOPS=${DEEP_FLOPS:-8}; FLOPS=${FLOPS:-12}; KEEP=${KEEP:-0.7}; EXTRA_ROUNDS=${EXTRA_ROUNDS:-}
MIN_PLAYED=${MIN_PLAYED:-0.0008}  # a line that is played less often than that is not measured
pre=$OUT/r$last
measure() { # pots flops threads solve-threads: every round has flops of its own
  "$BIN/measure_lines" --pre "$pre" --lines "$LINES_FILE" $TABLE_ARGS --pots "$1" --min-played "$MIN_PLAYED" --flops "$2" --seed $((100 * n + ${#1})) --threads "$3" --solve-threads "$4" --out "$pre-$1.tsv.part" 2>> "$pre.log"
  mv "$pre-$1.tsv.part" "$pre-$1.tsv"
}
[ -s "$pre-shallow.tsv" ] || measure shallow "$FLOPS" 4 1
echo "round $n: the pots of 3-bets and 4-bets are measured ($(date +%T))"
[ -s "$pre-deep.tsv" ] || measure deep "$DEEP_FLOPS" 2 2
echo "round $n: the others too ($(date +%T))"
rounds=$EXTRA_ROUNDS
for i in $(seq 0 $last); do
  if [ -s "$OUT/r$i-deep.tsv" ]; then rounds="$rounds --round $OUT/r$i=$OUT/r$i-deep.tsv,$OUT/r$i-shallow.tsv"; fi
done
"$BIN/fit_lines" --lines "$LINES_FILE" $TABLE_ARGS --keep "$KEEP" $rounds --note "measured in $n rounds, the last on r$last" --out "$OUT/r$n.table.tsv" > "$OUT/r$n.fit.txt"
"$BIN/gen_preflop" $SOLVE_ARGS --lines "$OUT/r$n.table.tsv" --out "$OUT/r$n" > "$OUT/r$n.report.txt" 2> "$OUT/r$n.solve.log"
echo "round $n: solved ($(date +%T))"
