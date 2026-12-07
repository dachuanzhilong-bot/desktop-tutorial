/** the EV of each action next to the best (lib/study/evCompare.ts; REFACTOR_PLAN 5-4, docs/17 G5) */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NUM_CLASSES } from "../poker/hands";
import { buildQuestion, judge } from "../practice/engine";
import { NC } from "../postflop/combos";
import { decodeFlop, dense } from "../postflop/decode";
import { buildPostQuestion, comboStats } from "../postflop/practice";
import { classStats, evCompare } from "../study/evCompare";
import { loadManifest, loadNode, walk } from "./helpers";

describe("the actions from the best EV down", () => {
  it("each with its EV, how much less than the best, and the grade of answering it", () => {
    // fold 0, call +0.30 (5%), 3-bet +0.32 (60%), all-in −0.50
    const rows = evCompare([
      { freq: 0.35, ev: 0 },
      { freq: 0.05, ev: 0.3 },
      { freq: 0.6, ev: 0.32 },
      { freq: 0, ev: -0.5 },
    ]);
    expect(rows.map((r) => r.action)).toEqual([2, 1, 0, 3]);
    expect(rows.map((r) => r.grade)).toEqual(["best", "correct", "correct", "blunder"]);
    expect(rows[0].loss).toBe(0);
    expect(rows[1].loss).toBeCloseTo(0.02, 9);
    // the fold is mixed in (35%): 'correct' although it loses 0.32 bb
    expect(rows[2].loss).toBeCloseTo(0.32, 9);
    expect(rows[3].loss).toBeCloseTo(0.82, 9);
  });

  it("equal EVs keep the decision's order, and the first of them is the best", () => {
    const rows = evCompare([
      { freq: 0.5, ev: 1 },
      { freq: 0.5, ev: 1 },
    ]);
    expect(rows.map((r) => [r.action, r.grade])).toEqual([
      [0, "best"],
      [1, "best"],
    ]);
  });
});

describe("Study shows what the practice grades", () => {
  it("pre-flop: every hand that reaches a decision, every action", () => {
    const m = loadManifest();
    let checked = 0;
    for (const p of ["", "R", "FFR", "FFFR"]) {
      const id = walk(m, p);
      const sol = loadNode(m, id);
      for (let h = 0; h < NUM_CLASSES; h++) {
        if (!(sol.weight[h] > 0)) continue;
        const q = buildQuestion(m, id, sol, h, () => 0.5, false);
        const stats = classStats(sol, h);
        expect(stats).toEqual(q.stats);
        for (const r of evCompare(stats)) {
          const j = judge(q, r.action);
          expect(r.grade, `${p} ${h} ${r.action}`).toBe(j.grade);
          expect(r.loss).toBeCloseTo(j.evLoss, 9);
          // the EV is the chart's EV of the hand
          expect(r.ev).toBe(sol.ev[r.action * NUM_CLASSES + h]);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it("post-flop: every combo of the first decisions of a flop", () => {
    const file = path.resolve(__dirname, "../../../public/postflop/srp-btn-bb/2.bin.gz");
    const flop = decodeFlop(new Uint8Array(gunzipSync(readFileSync(file))));
    let checked = 0;
    for (const n of flop.nodes.filter((x) => x.type === "decision" && x.data).slice(0, 6)) {
      const d = dense(n)!;
      for (let h = 0; h < NC; h++) {
        if (!(d.weight[h] > 0)) continue;
        const q = buildPostQuestion(flop, n.id, h, () => 0.5, false);
        const stats = comboStats(n, h);
        expect(stats).toEqual(q.stats);
        for (const r of evCompare(stats)) {
          const j = judge(q, r.action);
          expect(r.grade).toBe(j.grade);
          expect(r.loss).toBeCloseTo(j.evLoss, 9);
          // the EV is the one in the table of the combos (stored to float precision there)
          expect(r.ev).toBeCloseTo(d.ev[r.action * NC + h], 4);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });
});
