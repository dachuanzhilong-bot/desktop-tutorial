/**
 * The turn report (REFACTOR_PLAN 5-5, docs/17 G4): at a turn deal of a flop's line, every stored turn card (a turn the
 * line rarely reaches is not stored, code -2 in docs/03) with the first
 * decision after it, that decision's strategy (the action mix of the acting range) and the acting range's equity —
 * the numbers Study shows when the turn is opened (`mixOf`, `rangeEquity`, `rangeCombos` in ./aggregate.ts).
 */
import { mixOf, rangeCombos, rangeEquity } from "./aggregate";
import { dense } from "./decode";
import type { PfFlop } from "./decode";
import { contextAt } from "./replay";

export interface TurnRow {
  /** the turn card (0..51, as in the board) */
  card: number;
  /** the decision after it */
  node: number;
  /** its action mix (per edge of `node`) */
  mix: number[];
  /** the acting range's equity against the other range (0..1) */
  equity: number;
  /** combos of the acting range */
  combos: number;
  /** the part of the mix that bets or raises (all-in included) */
  aggression: number;
}

export interface TurnReport {
  /** 0 = out of position, 1 = in position: who acts first on the turn */
  actor: number;
  /** a decision of the report, for the names of the actions (every turn's first decision has the same actions) */
  sample: number;
  rows: TurnRow[];
}

/** the report of the turn deal `chanceId` (null: not a turn deal, or no turn of it solved) */
export function turnReport(flop: PfFlop, chanceId: number): TurnReport | null {
  const chance = flop.nodes[chanceId];
  // a turn deal: a deal while the board has the flop's three cards
  if (!chance || chance.type !== "chance" || contextAt(flop, chanceId).board.length !== 3) return null;
  const rows: TurnRow[] = [];
  let actor = 0;
  for (const e of chance.edges) {
    const n = e.code >= 0 ? flop.nodes[e.code] : undefined;
    if (!n || n.type !== "decision" || !n.data) continue;
    const d = dense(n)!;
    const mix = mixOf(d);
    actor = n.actor;
    rows.push({ card: e.kind, node: n.id, mix, equity: rangeEquity(d), combos: rangeCombos(d), aggression: n.edges.reduce((s, x, i) => s + (x.kind >= 2 ? mix[i] : 0), 0) });
  }
  if (rows.length === 0) return null;
  return { actor, sample: rows[0].node, rows };
}

export type TurnSort = "card" | "aggression" | "equity";
export const TURN_SORTS: TurnSort[] = ["card", "aggression", "equity"];

/** the rows in an order: by card (highest rank first, then suit), or by the most betting / the highest equity first */
export function sortTurns(rows: readonly TurnRow[], by: TurnSort): TurnRow[] {
  const byCard = (a: TurnRow, b: TurnRow) => b.card - a.card;
  if (by === "card") return [...rows].sort(byCard);
  const key = (r: TurnRow) => (by === "aggression" ? r.aggression : r.equity);
  return [...rows].sort((a, b) => key(b) - key(a) || byCard(a, b));
}
