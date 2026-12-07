/**
 * The strategy by kind of hand (REFACTOR_PLAN 5-3, docs/17 G3): the acting range split into kinds of hands that do
 * not overlap (every hand is in exactly one), and per kind its share of the range and how it plays (the action mix of
 * its hands, weighted like the range). The kinds of a pre-flop range are its starting-hand shapes; a post-flop range's
 * are what the hands make on the board (lib/postflop/breakdown.ts). Shares add up to 1, and the kinds' mixes weighted
 * by their shares are the mix of the whole range.
 */
import { ALL_CLASSES, NUM_CLASSES } from "../poker/hands";
import type { ClassInfo } from "../poker/hands";
import type { NodeSolution } from "../solution/types";

const K = NUM_CLASSES;

export interface BreakdownRow<T extends string> {
  id: T;
  /** combos of the kind in the range (weighted by how often they reach the decision) */
  combos: number;
  /** its part of the range (0..1) */
  share: number;
  /** per action: how often the kind's hands take it (sums to 1) */
  mix: number[];
}

/** one hand of a range: its kind (null: left out), its weight in the range and its frequency of each action */
export interface BreakdownItem<T extends string> {
  id: T | null;
  w: number;
  freq: (a: number) => number;
}

/** the rows of the kinds that hold part of the range, in the order given */
export function breakdownRows<T extends string>(order: readonly T[], na: number, items: Iterable<BreakdownItem<T>>): BreakdownRow<T>[] {
  const acc = new Map<T, { combos: number; mix: number[] }>(order.map((id) => [id, { combos: 0, mix: new Array(na).fill(0) }]));
  let total = 0;
  for (const it of items) {
    if (it.id === null || !(it.w > 0)) continue;
    const row = acc.get(it.id)!;
    row.combos += it.w;
    total += it.w;
    for (let a = 0; a < na; a++) row.mix[a] += it.w * it.freq(a);
  }
  return order
    .map((id) => ({ id, ...acc.get(id)! }))
    .filter((r) => r.combos > 1e-9)
    .map((r) => ({ id: r.id, combos: r.combos, share: r.combos / total, mix: r.mix.map((m) => m / r.combos) }));
}

/** the kinds of starting hands, each hand class in exactly one (pairs first, then suited, then offsuit) */
export const PREFLOP_KINDS = ["bigPairs", "smallPairs", "suitedAces", "suitedBroadway", "suitedConnectors", "suitedGappers", "suitedOther", "offsuitBroadway", "offsuitOther"] as const;
export type PreflopKind = (typeof PREFLOP_KINDS)[number];

/** the kind of a hand class (ranks as in the chart: 0 = ace … 4 = ten) */
export function preflopKind(c: ClassInfo): PreflopKind {
  const broadway = c.lo <= 4;
  if (c.pair) return c.hi <= 4 ? "bigPairs" : "smallPairs";
  if (c.suited) {
    if (c.hi === 0) return "suitedAces";
    if (broadway) return "suitedBroadway";
    if (c.lo - c.hi === 1) return "suitedConnectors";
    if (c.lo - c.hi === 2) return "suitedGappers";
    return "suitedOther";
  }
  return broadway ? "offsuitBroadway" : "offsuitOther";
}

/** the pre-flop range of a decision by kind of starting hand (weights: combos × how often the class gets here) */
export function preflopBreakdown(sol: NodeSolution): BreakdownRow<PreflopKind>[] {
  return breakdownRows(
    PREFLOP_KINDS,
    sol.na,
    ALL_CLASSES.map((c) => ({ id: preflopKind(c), w: c.combos * sol.weight[c.id], freq: (a: number) => sol.freq[a * K + c.id] })),
  );
}
