#!/bin/bash
# The pre-flop solutions from the flops themselves (REFACTOR_PLAN 6-11, docs/07 §2).  One round: solve flops on the ranges of the last solution
# (measure_lines), make the table of what a flop is worth from all rounds (fit_lines), solve again with it (gen_preflop --lines).
#
#   scripts/pre-loop.sh ROUND       measures on $OUT/r(ROUND-1), solves $OUT/r(ROUND); about an hour on 4 cores
#
# $OUT/r0 is the solution to start from (raw).  $OUT/r(N)-shallow.tsv, -three.tsv and -deep.tsv hold the measurements made on r(N); interrupted,
# the same command goes on after the last flop that was finished.
set -euo pipefail
cd "$(dirname "$0")/.."
n=$1; last=$((n - 1))
OUT=${OUT:-out/pre-loop}; BIN=${BIN:-target/release}
SOLVE_ARGS=${SOLVE_ARGS:---seats 6 --stack 100 --iters 400 --polish 400 --rest 600 --rest-at 0.001,1.5}  # (the last solve: without the last four)
DEEP_FLOPS=${DEEP_FLOPS:-8}; FLOPS=${FLOPS:-12}; KEEP=${KEEP:-0.7}; EXTRA_ROUNDS=${EXTRA_ROUNDS:-}
MIN_PLAYED=${MIN_PLAYED:-0.0008}  # a line that is played less often than that is not measured
TARGET=${TARGET:-5}  # how exactly a flop is solved (G1 in % of the pot)
pre=$OUT/r$last
measure() { # pots flops threads solve-threads: every round has flops of its own
  "$BIN/measure_lines" --pre "$pre" --pots "$1" --min-played "$MIN_PLAYED" --target "$TARGET" --flops "$2" --seed $((100 * n + ${#1})) --threads "$3" --solve-threads "$4" --out "$pre-$1.tsv.part" 2>> "$pre.log"
  mv "$pre-$1.tsv.part" "$pre-$1.tsv"
}
# (shallow: 3-bets and 4-bets, or not much behind; three: pots of three players.  One thread for a flop)
[ -s "$pre-shallow.tsv" ] || measure shallow "$FLOPS" 4 1
[ -s "$pre-three.tsv" ] || measure three "$FLOPS" 4 1
echo "round $n: the shallow pots and those of three players are measured ($(date +%T))"
[ -s "$pre-deep.tsv" ] || measure deep "$DEEP_FLOPS" 2 2
echo "round $n: the others too ($(date +%T))"
rounds=$EXTRA_ROUNDS
for i in $(seq 0 $last); do
  if [ -s "$OUT/r$i-deep.tsv" ]; then
    rounds="$rounds --round $OUT/r$i=$OUT/r$i-deep.tsv,$OUT/r$i-shallow.tsv"
    if [ -s "$OUT/r$i-three.tsv" ]; then rounds="$rounds,$OUT/r$i-three.tsv"; fi
  fi
done
"$BIN/fit_lines" --keep "$KEEP" $rounds --note "measured in $n rounds, the last on r$last" --out "$OUT/r$n.table.tsv" > "$OUT/r$n.fit.txt"
"$BIN/gen_preflop" $SOLVE_ARGS --lines "$OUT/r$n.table.tsv" --out "$OUT/r$n" > "$OUT/r$n.report.txt" 2> "$OUT/r$n.solve.log"
echo "round $n: solved ($(date +%T))"
