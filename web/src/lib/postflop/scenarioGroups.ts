/**
 * How the post-flop scenarios are laid out to choose from (REFACTOR_PLAN 3-5, docs/14 §23-7): grouped by the stack
 * depth and the kind of pot (single raised, 3-bet, ...), and each one named by its two seats, the opener first
 * ("CO vs BTN"). Everything comes from the scenario's `pre` (the preflop line it continues), so a scenario added to
 * the data needs no code here. A scenario without `pre` (data written before step 2-4) keeps its title, in a group
 * of its own kind "other".
 */
import { DEFAULT_DEPTH } from "../solution/catalog";
import type { PfScenario } from "./loader";

/** a group of scenarios with the same depth and kind of pot, in the order the data lists them */
export interface ScenarioGroup {
  /** stable key, e.g. "100/1" (100bb, one raise), "40/1" */
  key: string;
  depth: number;
  /** raises before the flop: 0 a limped pot, 1 single raised, 2 a 3-bet pot... null: unknown (no `pre`) */
  raises: number | null;
  /** whether the label names the depth (every depth but the main one) */
  showDepth: boolean;
  /** whether the label names the kind of pot (always at the main depth; elsewhere when the depth has several kinds) */
  showKind: boolean;
  scenarios: PfScenario[];
}

const tokens = (path: string) => (path ? path.split("-") : []);
const isRaise = (t: string) => t.startsWith("R") || t.startsWith("A");
/** the preflop line to the flop as far as it is known: the longer of the two players' lines (the other is a part of it) */
const fullLine = (sc: PfScenario) => {
  const p = sc.pre!;
  return p.oopPath.length >= p.ipPath.length ? p.oopPath : p.ipPath;
};

/** raises before the flop (all-ins included): 1 a single raised pot, 2 a 3-bet pot; null without `pre` */
export function raisesOf(sc: PfScenario): number | null {
  return sc.pre ? tokens(fullLine(sc)).filter(isRaise).length : null;
}

/** the depth whose scenarios the preflop solution of `pre` belongs to (the main depth when unknown) */
export const scenarioDepth = (sc: PfScenario): number => sc.pre?.stack ?? DEFAULT_DEPTH;

/**
 * The two seats of a scenario, the opener first: the last raiser in a single raised pot, the player who called the
 * 3-bet in a 3-bet pot (raises go back and forth between the two, so an odd count makes the last raiser the
 * opener). Without a raise (a limped pot) the player who acted first comes first. Null without `pre`.
 */
export function seatsOf(sc: PfScenario): [string, string] | null {
  const p = sc.pre;
  if (!p) return null;
  const n = raisesOf(sc) ?? 0;
  const oopLast = tokens(p.oopPath).at(-1) ?? "";
  const ipLast = tokens(p.ipPath).at(-1) ?? "";
  // the player whose own line ends with the last raise
  const aggressor = isRaise(oopLast) && !isRaise(ipLast) ? p.oopSeat : isRaise(ipLast) && !isRaise(oopLast) ? p.ipSeat : null;
  if (n > 0 && aggressor) {
    const other = aggressor === p.oopSeat ? p.ipSeat : p.oopSeat;
    return n % 2 === 1 ? [aggressor, other] : [other, aggressor];
  }
  return p.oopPath.length <= p.ipPath.length ? [p.oopSeat, p.ipSeat] : [p.ipSeat, p.oopSeat];
}

/** the short name of a scenario inside its group: "BTN vs BB"; its title without `pre` */
export function shortName(sc: PfScenario): string {
  const s = seatsOf(sc);
  return s ? `${s[0]} vs ${s[1]}` : sc.title;
}

/**
 * The scenarios in groups: the main depth first (fewer raises first), then the other depths, deepest first. Inside a
 * group, the order of the data.
 */
export function groupScenarios(scenarios: readonly PfScenario[], mainDepth: number = DEFAULT_DEPTH): ScenarioGroup[] {
  const byKey = new Map<string, ScenarioGroup>();
  for (const sc of scenarios) {
    const depth = scenarioDepth(sc);
    const raises = raisesOf(sc);
    const key = `${depth}/${raises ?? "other"}`;
    let g = byKey.get(key);
    if (!g) byKey.set(key, (g = { key, depth, raises, showDepth: depth !== mainDepth, showKind: true, scenarios: [] }));
    g.scenarios.push(sc);
  }
  const groups = [...byKey.values()];
  for (const g of groups) if (g.showDepth) g.showKind = groups.some((o) => o !== g && o.depth === g.depth);
  const rank = (r: number | null) => (r === null ? Number.MAX_SAFE_INTEGER : r);
  return groups.sort((a, b) => Number(a.depth !== mainDepth) - Number(b.depth !== mainDepth) || b.depth - a.depth || rank(a.raises) - rank(b.raises));
}

/** the group a scenario is in (its key), or null when it is not in the list */
export function groupKeyOf(groups: readonly ScenarioGroup[], id: string): string | null {
  return groups.find((g) => g.scenarios.some((s) => s.id === id))?.key ?? null;
}
