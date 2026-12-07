/**
 * Answering with the bet sizes grouped (REFACTOR_PLAN 5-2, docs/17 G1): a drill option for players who are learning
 * when to bet before which size. Every bet and raise of a decision, the all-in included, is one answer ("bet" /
 * "raise"); fold and check/call stay as they are. The question is turned into one in that answer space: per answer,
 * the frequency is the sum of its sizes' and the EV is its best size's, so `judge` and every screen that reads
 * `stats` and the chart work on it unchanged. The answer stands for its size with the highest EV: the grade assumes
 * that size, the hand goes on with it and the record names it (with `grouped`, lib/practice/record.ts).
 */
import { NUM_CLASSES } from "../poker/hands";
import { ActionKind } from "../solution/types";
import type { NodeSolution } from "../solution/types";
import type { Question } from "./engine";
import type { ActionStat } from "./grading";

const K = NUM_CLASSES;
const isBet = (k: ActionKind) => k === ActionKind.Raise || k === ActionKind.AllIn;

/**
 * The answers of a decision with these actions: each answer the list of its actions, in the decision's order; the
 * bets and raises together, at the place of the first. Null when there are fewer than two (nothing to group).
 */
export function sizeGroups(kinds: readonly ActionKind[]): number[][] | null {
  const bets = kinds.flatMap((k, i) => (isBet(k) ? [i] : []));
  if (bets.length < 2) return null;
  return kinds.flatMap((k, i) => (!isBet(k) ? [[i]] : i === bets[0] ? [bets] : []));
}

/** per answer: the frequency of its actions together, and the EV of the best of them */
function groupStats(stats: readonly ActionStat[], groups: readonly number[][]): ActionStat[] {
  return groups.map((g) => ({ freq: g.reduce((s, i) => s + stats[i].freq, 0), ev: Math.max(...g.map((i) => stats[i].ev)) }));
}

/** the chart of the decision per answer (every class: frequencies added, the best EV); what is not per action is kept */
function groupSolution(sol: NodeSolution, groups: readonly number[][]): NodeSolution {
  const freq = new Float32Array(groups.length * K);
  const ev = new Float32Array(groups.length * K);
  groups.forEach((g, a) => {
    for (let h = 0; h < K; h++) {
      let f = 0;
      let e = -Infinity;
      for (const i of g) {
        f += sol.freq[i * K + h];
        e = Math.max(e, sol.ev[i * K + h]);
      }
      freq[a * K + h] = f;
      ev[a * K + h] = e;
    }
  });
  return { ...sol, na: groups.length, freq, ev };
}

const groupOf = (groups: readonly number[][], action: number) => groups.findIndex((g) => g.includes(action));

/**
 * The question answered with the sizes grouped: `stats`, the chart and the RNG roll's action per answer; `grouped`
 * keeps the actions behind each answer and their own numbers. `kinds` are the decision's actions. A decision with
 * nothing to group keeps its question (the same object).
 */
export function groupQuestion(q: Question, kinds: readonly ActionKind[]): Question {
  const groups = sizeGroups(kinds);
  if (!groups) return q;
  return {
    ...q,
    stats: groupStats(q.stats, groups),
    sol: groupSolution(q.sol, groups),
    rngAction: q.rngAction === null ? null : groupOf(groups, q.rngAction),
    grouped: { groups, stats: q.stats },
  };
}

/** the decision's action an answer stands for: its size with the highest EV (the first of equal ones) */
export function actionOf(q: Pick<Question, "grouped">, answer: number): number {
  if (!q.grouped) return answer;
  const { groups, stats } = q.grouped;
  return groups[answer].reduce((b, i) => (stats[i].ev > stats[b].ev + 1e-9 ? i : b));
}

/** the answer an action of the decision is in */
export function answerOf(q: Pick<Question, "grouped">, action: number): number {
  return q.grouped ? groupOf(q.grouped.groups, action) : action;
}

/** the answers' buttons from the decision's actions: the actions of a group merged by `merge` (unchanged without groups) */
export function mergeAnswers<T>(items: T[], q: Pick<Question, "grouped">, merge: (members: T[]) => T): T[] {
  if (!q.grouped) return items;
  return q.grouped.groups.map((g) => (g.length === 1 ? items[g[0]] : merge(g.map((i) => items[i]))));
}

/** keyboard shortcuts of the decision's actions as answers: a letter goes to its action's answer, 1..9 count the answers */
export function answerKeys(keys: Record<string, number>, q: Pick<Question, "grouped">): Record<string, number> {
  if (!q.grouped) return keys;
  const out: Record<string, number> = {};
  for (const [k, i] of Object.entries(keys)) if (!/^[1-9]$/.test(k)) out[k] = answerOf(q, i);
  q.grouped.groups.forEach((_, a) => {
    if (a < 9) out[String(a + 1)] = a;
  });
  return out;
}
