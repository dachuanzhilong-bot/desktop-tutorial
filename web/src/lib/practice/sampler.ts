import type { Manifest, NodeSolution, SpotType } from "../solution/types";
import { spotType } from "../solution/tree";
import { HandFilterId, matchesFilter, NUM_CLASSES, comboCount } from "../poker/hands";
import { weightedPick } from "../util/rng";
import { mixedness, priorityWeight, SrsItem } from "./srs";

export interface PracticeFilter {
  /** hero seats (empty = any) */
  seats: number[];
  spots: SpotType[]; // empty = any
  hands: HandFilterId;
  /** only hands the solution actually mixes */
  mixedOnly: boolean;
  /** weight deep / rare lines up (0 = natural frequency, 1 = flat) */
  flatten: number;
}

export const DEFAULT_FILTER: PracticeFilter = { seats: [], spots: [], hands: "all", mixedOnly: false, flatten: 0.55 };

const MIN_WEIGHT = 0.02; // a hand must be in the range at least this often

/** a position is asked when it comes up at least once in about 3,000 hands: a tree has thousands that are rarer, and there a solution is least exact */
const COMMON = 3e-4;
/** if the filter leaves fewer than this many of them, it is this many of the most common ones, down to one in 100,000 hands */
const AT_LEAST = 12;
const RAREST = 1e-5;

/** the positions a question can be about */
export function candidateNodes(m: Manifest, f: PracticeFilter): number[] {
  const fits = m.nodes.filter((n) => {
    if (n.reach < RAREST) return false;
    // a forced move (e.g. folding behind an all-in and a call) is not a decision
    if (n.actions.length < 2) return false;
    if (f.seats.length && !f.seats.includes(n.actor)) return false;
    return !f.spots.length || f.spots.includes(spotType(m, n.id));
  });
  const least = Math.min(COMMON, fits.map((n) => n.reach).sort((a, b) => b - a)[Math.min(AT_LEAST, fits.length) - 1] ?? 0);
  return fits.filter((n) => n.reach >= least).map((n) => n.id);
}

/** the decisions behind an open and a 3-bet, by manifest */
const behind = new WeakMap<Manifest, Set<number>>();
/** they come up often and nearly every hand folds: this much of them when no kind of situation is chosen */
const BEHIND_WEIGHT = 0.25;

export function pickNode(m: Manifest, nodes: number[], f: PracticeFilter, rnd: () => number): number {
  let rare = behind.get(m);
  if (!rare) behind.set(m, (rare = new Set(m.nodes.filter((n) => spotType(m, n.id) === "vs3betCold").map((n) => n.id))));
  const w = nodes.map((id) => Math.pow(m.nodes[id].reach, 1 - f.flatten) * (!f.spots.length && rare.has(id) ? BEHIND_WEIGHT : 1));
  return nodes[weightedPick(w, rnd)];
}

/** `itemOf`: the spaced-repetition item of a hand class at this decision (looked up by position, see SrsIndex.find) */
export function pickHand(sol: NodeSolution, f: PracticeFilter, rnd: () => number, itemOf: (hand: number) => SrsItem | undefined, now: number): number {
  const w = new Float64Array(NUM_CLASSES);
  for (let h = 0; h < NUM_CLASSES; h++) {
    if (sol.weight[h] < MIN_WEIGHT || !matchesFilter(h, f.hands)) continue;
    const fr = new Float32Array(sol.na);
    for (let a = 0; a < sol.na; a++) fr[a] = sol.freq[a * NUM_CLASSES + h];
    const mx = mixedness(fr);
    if (f.mixedOnly && mx < 0.12) continue;
    w[h] = comboCount(h) * sol.weight[h] * priorityWeight({ item: itemOf(h), now, mixedness: mx, mixedBoost: true });
  }
  return weightedPick(w, rnd);
}
