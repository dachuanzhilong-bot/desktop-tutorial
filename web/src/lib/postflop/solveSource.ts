/**
 * A solve saved on the Solve screen as the source of a post-flop drill (REFACTOR_PLAN 5-10, docs/17 G12): one
 * "scenario" (`solve:<id>`, the seat names given on the Solve screen) with one flop, the saved file. The drill's
 * records then get `post:solve:<id>` (lib/practice/position.ts).
 */
import { solveScenario } from "../practice/position";
import type { SavedSolve } from "../storage/types";
import { cardText } from "./combos";
import { decodeFlop } from "./decode";
import type { PfFlop } from "./decode";
import type { DrillIndex } from "./drillAdapter";

export interface SolveSource {
  scenario: DrillIndex["scenarios"][number];
  index: () => Promise<DrillIndex>;
  flop: (scenario: string, flop: number) => Promise<PfFlop>;
}

export function solveSource(s: Pick<SavedSolve, "id" | "board" | "oopName" | "ipName" | "bytes">): SolveSource {
  const scenario = { id: solveScenario(s.id), oop: s.oopName, ip: s.ipName };
  let decoded: PfFlop | null = null;
  return {
    scenario,
    index: async () => ({ flops: [s.board.map(cardText).join("")], scenarios: [scenario] }),
    flop: async (id, i) => {
      if (id !== scenario.id || i !== 0) throw new Error(`no flop ${id}/${i} in this solve`);
      return (decoded ??= decodeFlop(s.bytes));
    },
  };
}
