/**
 * The EV of each action of one hand next to the best (REFACTOR_PLAN 5-4, docs/17 G5). From the highest EV down: each
 * action's EV, how much less it is than the best action's (the EV loss an answer of it has in practice) and the grade
 * the practice gives it (lib/practice/grading.ts, on the same numbers the practice uses: `classStats` here, a post-flop
 * combo's `comboStats` in lib/postflop/practice.ts).
 */
import { NUM_CLASSES } from "../poker/hands";
import { gradeAnswer } from "../practice/grading";
import type { ActionStat, Grade } from "../practice/grading";
import type { NodeSolution } from "../solution/types";

export interface EvRow {
  /** the action's index at the decision */
  action: number;
  freq: number;
  /** bb */
  ev: number;
  /** EV(best) − EV(this action), ≥ 0, bb */
  loss: number;
  grade: Grade;
}

/** the actions from the highest EV down (equal EVs in the decision's order) */
export function evCompare(stats: ActionStat[]): EvRow[] {
  return stats
    .map((s, action) => {
      const g = gradeAnswer(stats, action);
      return { action, freq: s.freq, ev: s.ev, loss: g.evLoss, grade: g.grade };
    })
    .sort((x, y) => y.ev - x.ev || x.action - y.action);
}

/** a pre-flop hand class's frequency and EV of each action (as the pre-flop practice asks it) */
export function classStats(sol: NodeSolution, h: number): ActionStat[] {
  return Array.from({ length: sol.na }, (_, a) => ({ freq: sol.freq[a * NUM_CLASSES + h], ev: sol.ev[a * NUM_CLASSES + h] }));
}
