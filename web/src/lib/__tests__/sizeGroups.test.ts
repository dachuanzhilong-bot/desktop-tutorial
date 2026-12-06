/** answering with the bet sizes grouped (lib/practice/sizeGroups.ts; REFACTOR_PLAN 5-2, docs/17 G1) */
import { describe, expect, it } from "vitest";
import { NUM_CLASSES } from "../poker/hands";
import { judge } from "../practice/engine";
import type { Question } from "../practice/engine";
import { gradeAnswer } from "../practice/grading";
import { actionOf, answerKeys, answerOf, groupQuestion, mergeAnswers, sizeGroups } from "../practice/sizeGroups";
import { ActionKind } from "../solution/types";
import type { NodeSolution } from "../solution/types";

const { Fold: F, Call: C, Raise: R, AllIn: A } = ActionKind;
const K = NUM_CLASSES;

/** a question with these (freq, ev) per action for hand 0; the chart has the same numbers for every class */
function question(rows: [number, number][], extra: Partial<Question> = {}): Question {
  const na = rows.length;
  const freq = new Float32Array(na * K);
  const ev = new Float32Array(na * K);
  rows.forEach(([f, e], a) => {
    freq.fill(f, a * K, (a + 1) * K);
    ev.fill(e, a * K, (a + 1) * K);
  });
  const sol: NodeSolution = { id: 7, na, weight: new Float32Array(K).fill(1), equity: new Float32Array(K).fill(0.5), freq, ev, eqr: null };
  return {
    nodeId: 7,
    hand: 0,
    cards: [
      { rank: 12, suit: "s" },
      { rank: 12, suit: "h" },
    ],
    sol,
    stats: rows.map(([freq, ev]) => ({ freq, ev })),
    weight: 1,
    equity: 0.5,
    eqr: null,
    roll: null,
    rngAction: null,
    potOdds: null,
    ...extra,
  };
}

describe("which actions are answered together", () => {
  it("every bet and raise, the all-in included, is one answer at the place of the first", () => {
    expect(sizeGroups([F, C, R, R, A])).toEqual([[0], [1], [2, 3, 4]]);
    expect(sizeGroups([C, R, R])).toEqual([[0], [1, 2]]);
    expect(sizeGroups([F, C, R, A])).toEqual([[0], [1], [2, 3]]);
  });

  it("nothing to group with fewer than two bets or raises", () => {
    expect(sizeGroups([F, C, R])).toBeNull();
    expect(sizeGroups([F, C, A])).toBeNull();
    expect(sizeGroups([C, R])).toBeNull();
    expect(sizeGroups([F, C])).toBeNull();
  });
});

describe("a question with the sizes grouped", () => {
  // check 40% (EV 1.00), bet 33% 25% (EV 1.02), bet 75% 35% (EV 0.98), all-in 0% (EV 0.40)
  const q = question([
    [0.4, 1.0],
    [0.25, 1.02],
    [0.35, 0.98],
    [0, 0.4],
  ]);
  const g = groupQuestion(q, [C, R, R, A]);

  it("adds the frequencies of the sizes and takes the EV of the best size", () => {
    expect(g.stats.map((s) => s.freq)).toEqual([0.4, expect.closeTo(0.6, 9)]);
    expect(g.stats.map((s) => s.ev)).toEqual([1.0, 1.02]);
    expect(g.grouped).toEqual({ groups: [[0], [1, 2, 3]], stats: q.stats });
  });

  it("the chart has one action per answer, with the same numbers for every class", () => {
    expect(g.sol.na).toBe(2);
    for (const h of [0, 50, 168]) {
      expect(g.sol.freq[h]).toBeCloseTo(0.4, 6);
      expect(g.sol.freq[K + h]).toBeCloseTo(0.6, 6);
      expect(g.sol.ev[K + h]).toBeCloseTo(1.02, 6);
    }
    // what the chart does not split by action is kept
    expect(g.sol.weight).toBe(q.sol.weight);
    expect(g.sol.equity).toBe(q.sol.equity);
  });

  it("is graded on the grouped numbers: a bet is the best answer, a check is mixed in", () => {
    expect(judge(g, 1).grade).toBe("best");
    const chk = judge(g, 0);
    expect(chk.grade).toBe("correct");
    expect(chk.evLoss).toBeCloseTo(0.02, 6);
    expect(chk.bestIndex).toBe(1);
  });

  it("a size the solution never uses is not a mistake when another size is right", () => {
    // ungrouped, the all-in loses 0.62 bb (a "blunder"); grouped, "bet" is the best answer
    expect(gradeAnswer(q.stats, 3).grade).toBe("blunder");
    expect(judge(g, 1).grade).toBe("best");
  });

  it("sizes that are each rare but together frequent count as mixed in", () => {
    // check 85% EV 1.0; three sizes 5% each, EV 0.9: alone each is 'inaccurate', together 15% is 'correct'
    const rare = question([
      [0.85, 1.0],
      [0.05, 0.9],
      [0.05, 0.9],
      [0.05, 0.9],
    ]);
    expect(gradeAnswer(rare.stats, 1).grade).toBe("inaccurate");
    expect(judge(groupQuestion(rare, [C, R, R, R]), 1).grade).toBe("correct");
  });

  it("the answer stands for its size with the highest EV, which the hand goes on with", () => {
    expect(actionOf(g, 0)).toBe(0);
    expect(actionOf(g, 1)).toBe(1);
    expect(answerOf(g, 2)).toBe(1);
    expect(answerOf(g, 0)).toBe(0);
    // the best answer stands for the best action of the node
    expect(actionOf(g, judge(g, 0).bestIndex)).toBe(gradeAnswer(q.stats, 0).bestIndex);
  });

  it("a node with nothing to group keeps its question as it is", () => {
    const one = question([
      [0.5, 1],
      [0.5, 1],
    ]);
    expect(groupQuestion(one, [C, R])).toBe(one);
    expect(actionOf(one, 1)).toBe(1);
    expect(answerOf(one, 1)).toBe(1);
  });
});

describe("RNG mode with the sizes grouped", () => {
  it("the roll points to the answer its action is in", () => {
    const q = question(
      [
        [0.2, 0],
        [0.3, 1],
        [0.3, 1],
        [0.2, 1],
      ],
      { roll: 0.5, rngAction: 2 },
    );
    const g = groupQuestion(q, [F, C, R, R]);
    expect(g.rngAction).toBe(2);
    expect(g.roll).toBe(0.5);
    expect(judge(g, 2).rngMiss).toBe(false);
    expect(judge(g, 1).rngMiss).toBe(true);
    // the bets before the call: the call is the third answer
    expect(groupQuestion({ ...q, rngAction: 2 }, [F, R, R, C]).rngAction).toBe(1);
    expect(groupQuestion({ ...q, rngAction: 3 }, [F, R, R, C]).rngAction).toBe(2);
  });
});

describe("the answers' buttons and keys", () => {
  const g = groupQuestion(
    question([
      [0.1, 0],
      [0.3, 1],
      [0.3, 1],
      [0.2, 1],
      [0.1, 1],
    ]),
    [F, C, R, R, A],
  );

  it("one button per answer, the bets and raises merged into one", () => {
    const names = ["fold", "call", "bet 33", "bet 75", "all-in"];
    expect(mergeAnswers(names, g, (m) => m.join("+"))).toEqual(["fold", "call", "bet 33+bet 75+all-in"]);
    // without groups the buttons stay as they are
    expect(mergeAnswers(names, { grouped: undefined }, () => "x")).toBe(names);
  });

  it("F / C keep their answer, R and A both choose the bet, the number keys count the answers", () => {
    const node = { f: 0, c: 1, r: 2, a: 4, "1": 0, "2": 1, "3": 2, "4": 3, "5": 4 };
    expect(answerKeys(node, g)).toEqual({ f: 0, c: 1, r: 2, a: 2, "1": 0, "2": 1, "3": 2 });
    expect(answerKeys(node, { grouped: undefined })).toBe(node);
  });
});
