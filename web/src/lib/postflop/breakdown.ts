/**
 * A post-flop range by what its hands make on the board (REFACTOR_PLAN 5-3, docs/17 G3), for the strategy by kind of
 * hand (lib/study/breakdown.ts). Unlike the Study filters (lib/postflop/categories.ts), where a pair with a flush
 * draw is under both, every combo is in exactly one kind: a hand that makes a pair or better is counted by what it
 * makes, and only the hands without a pair by their draw.
 */
import { breakdownRows } from "../study/breakdown";
import type { BreakdownRow } from "../study/breakdown";
import { classify } from "./categories";
import type { HandInfo } from "./categories";
import { COMBOS, NC } from "./combos";
import type { DenseNode } from "./decode";

export const POSTFLOP_KINDS = ["strong", "twopair", "overpair", "toppair", "weakpair", "combodraw", "flushdraw", "straightdraw", "air"] as const;
export type PostflopKind = (typeof POSTFLOP_KINDS)[number];

const STRONG = new Set<HandInfo["made"]>(["straightflush", "quads", "fullhouse", "flush", "straight", "set"]);

/** the one kind of a hand */
export function postflopKind(info: HandInfo): PostflopKind {
  if (STRONG.has(info.made)) return "strong";
  if (info.made === "twopair" || info.made === "overpair" || info.made === "toppair") return info.made;
  if (info.made === "secondpair" || info.made === "lowpair") return "weakpair";
  const straight = info.oesd || info.gutshot;
  if (info.flushDraw) return straight ? "combodraw" : "flushdraw";
  return straight ? "straightdraw" : "air";
}

/** the range of a decision on `board` by kind of hand (weights: each combo's weight in the range) */
export function postflopBreakdown(d: DenseNode, board: readonly number[]): BreakdownRow<PostflopKind>[] {
  const items = [];
  for (let h = 0; h < NC; h++) {
    const w = d.weight[h];
    if (!(w > 0)) continue;
    const { c1, c2 } = COMBOS[h];
    if (board.includes(c1) || board.includes(c2)) continue;
    items.push({ id: postflopKind(classify([...board], c1, c2)), w, freq: (a: number) => d.freq[a * NC + h] });
  }
  return breakdownRows(POSTFLOP_KINDS, d.na, items);
}
