/** the strategy by kind of hand (lib/study/breakdown.ts, lib/postflop/breakdown.ts; REFACTOR_PLAN 5-3, docs/17 G3) */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_CLASSES, classByName, classInfo } from "../poker/hands";
import { mixOf, rangeCombos } from "../postflop/aggregate";
import { POSTFLOP_KINDS, postflopBreakdown, postflopKind } from "../postflop/breakdown";
import { classify, matchesCategory } from "../postflop/categories";
import type { CategoryId, HandInfo } from "../postflop/categories";
import { COMBOS, NC } from "../postflop/combos";
import { decodeFlop, dense } from "../postflop/decode";
import type { DenseNode } from "../postflop/decode";
import { contextAt } from "../postflop/replay";
import { breakdownRows, PREFLOP_KINDS, preflopBreakdown, preflopKind } from "../study/breakdown";
import type { BreakdownRow } from "../study/breakdown";
import { actionMix, rangeCombos as preRangeCombos } from "../study/summary";
import { loadManifest, loadNode, walk } from "./helpers";

/** the rows put back together: shares add up to 1, and the mixes weighted by them are `whole` */
function expectWhole<T extends string>(rows: BreakdownRow<T>[], whole: number[]) {
  expect(rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1, 9);
  for (const r of rows) {
    expect(r.mix.reduce((s, x) => s + x, 0), r.id).toBeCloseTo(1, 5);
    expect(r.share).toBeGreaterThan(0);
  }
  whole.forEach((m, a) => expect(rows.reduce((s, r) => s + r.share * r.mix[a], 0), `action ${a}`).toBeCloseTo(m, 6));
}

describe("rows of kinds", () => {
  it("weights each hand, leaves out the kinds with no hand, keeps the order given", () => {
    const rows = breakdownRows(["a", "b", "c"] as const, 2, [
      { id: "c", w: 1, freq: (a) => [1, 0][a] },
      { id: "a", w: 3, freq: (a) => [0.5, 0.5][a] },
      { id: "a", w: 1, freq: (a) => [1, 0][a] },
      { id: null, w: 5, freq: () => 0 },
      { id: "b", w: 0, freq: () => 0 },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["a", "c"]);
    expect(rows[0]).toEqual({ id: "a", combos: 4, share: 0.8, mix: [0.625, 0.375] });
    expect(rows[1]).toEqual({ id: "c", combos: 1, share: 0.2, mix: [1, 0] });
  });
});

describe("pre-flop: by kind of starting hand", () => {
  it("every hand class is in exactly one kind", () => {
    const kind = (n: string) => preflopKind(classInfo(classByName(n)));
    expect([kind("AA"), kind("TT"), kind("99"), kind("22")]).toEqual(["bigPairs", "bigPairs", "smallPairs", "smallPairs"]);
    expect([kind("AKs"), kind("A2s"), kind("KQs"), kind("JTs"), kind("T9s"), kind("54s"), kind("J9s"), kind("T8s"), kind("K2s"), kind("94s")]).toEqual([
      "suitedAces",
      "suitedAces",
      "suitedBroadway",
      "suitedBroadway",
      "suitedConnectors",
      "suitedConnectors",
      "suitedGappers",
      "suitedGappers",
      "suitedOther",
      "suitedOther",
    ]);
    expect([kind("AKo"), kind("KTo"), kind("A9o"), kind("72o")]).toEqual(["offsuitBroadway", "offsuitBroadway", "offsuitOther", "offsuitOther"]);
    const count = (k: string) => ALL_CLASSES.filter((c) => preflopKind(c) === k).length;
    expect(PREFLOP_KINDS.map(count)).toEqual([5, 8, 12, 6, 8, 8, 44, 10, 68]);
    expect(PREFLOP_KINDS.reduce((s, k) => s + count(k), 0)).toBe(169);
  });

  it("the kinds put back together are the chart's numbers at every decision tried", () => {
    const m = loadManifest();
    for (const p of ["", "R", "F", "FFR", "FFRF", "FFFR"]) {
      const sol = loadNode(m, walk(m, p));
      const rows = preflopBreakdown(sol);
      expectWhole(rows, actionMix(sol));
      expect(rows.reduce((s, r) => s + r.combos, 0)).toBeCloseTo(preRangeCombos(sol), 6);
    }
  });

  it("a kind's mix is the mix of its hand classes", () => {
    const m = loadManifest();
    const sol = loadNode(m, walk(m, "FFR"));
    const row = preflopBreakdown(sol).find((r) => r.id === "suitedAces")!;
    let w = 0;
    const mix = new Array(sol.na).fill(0);
    for (const c of ALL_CLASSES.filter((x) => x.suited && x.hi === 0)) {
      const cw = c.combos * sol.weight[c.id];
      w += cw;
      for (let a = 0; a < sol.na; a++) mix[a] += cw * sol.freq[a * 169 + c.id];
    }
    expect(row.combos).toBeCloseTo(w, 6);
    mix.forEach((x, a) => expect(row.mix[a]).toBeCloseTo(x / w, 9));
  });
});

describe("post-flop: by what the hands make", () => {
  const info = (made: HandInfo["made"], flushDraw = false, oesd = false, gutshot = false): HandInfo => ({ made, flushDraw, oesd, gutshot });

  it("a made hand is counted by what it makes, a hand without a pair by its draw", () => {
    expect(postflopKind(info("set", true))).toBe("strong");
    expect(postflopKind(info("flush"))).toBe("strong");
    expect(postflopKind(info("twopair"))).toBe("twopair");
    expect(postflopKind(info("overpair"))).toBe("overpair");
    // a top pair with a flush draw is a top pair
    expect(postflopKind(info("toppair", true, true))).toBe("toppair");
    expect(postflopKind(info("secondpair"))).toBe("weakpair");
    expect(postflopKind(info("lowpair", true))).toBe("weakpair");
    expect(postflopKind(info("nopair", true, false, true))).toBe("combodraw");
    expect(postflopKind(info("nopair", true))).toBe("flushdraw");
    expect(postflopKind(info("nopair", false, true))).toBe("straightdraw");
    expect(postflopKind(info("nopair", false, false, true))).toBe("straightdraw");
    expect(postflopKind(info("nopair"))).toBe("air");
  });

  const DIR = path.resolve(__dirname, "../../../public/postflop");
  const flops = [
    ["srp-btn-bb", 2],
    ["3bp-btn-bb", 0],
    ["srp-co-bb", 5],
  ].map(([s, f]) => decodeFlop(new Uint8Array(gunzipSync(readFileSync(path.join(DIR, String(s), `${f}.bin.gz`))))));

  /** the mix of the combos a Study filter shows, as the viewer weighs them */
  function filteredMix(d: DenseNode, board: number[], keep: (i: HandInfo) => boolean): { combos: number; mix: number[] } {
    const mix = new Array(d.na).fill(0);
    let w = 0;
    for (let h = 0; h < NC; h++) {
      const { c1, c2 } = COMBOS[h];
      if (!(d.weight[h] > 0) || board.includes(c1) || board.includes(c2) || !keep(classify(board, c1, c2))) continue;
      w += d.weight[h];
      for (let a = 0; a < d.na; a++) mix[a] += d.weight[h] * d.freq[a * NC + h];
    }
    return { combos: w, mix: mix.map((x) => x / w) };
  }

  it("the kinds put back together are the range's numbers, on the flop and the turn", () => {
    let checked = 0;
    for (const flop of flops) {
      for (const n of flop.nodes.filter((x) => x.type === "decision" && x.data && x.street <= 1).slice(0, 12)) {
        const d = dense(n)!;
        const board = contextAt(flop, n.id).board;
        const rows = postflopBreakdown(d, board);
        expectWhole(rows, mixOf(d));
        expect(rows.reduce((s, r) => s + r.combos, 0)).toBeCloseTo(rangeCombos(d), 4);
        expect(rows.map((r) => r.id)).toEqual(POSTFLOP_KINDS.filter((k) => rows.some((r) => r.id === k)));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it("a made-hand kind and 'air' are what the Study filter of the same name shows", () => {
    const flop = flops[0];
    const n = flop.nodes[0];
    const d = dense(n)!;
    const board = contextAt(flop, n.id).board;
    const rows = postflopBreakdown(d, board);
    for (const id of ["strong", "twopair", "overpair", "toppair", "weakpair", "air"] as const) {
      const row = rows.find((r) => r.id === id);
      const want = filteredMix(d, board, (i) => matchesCategory(i, id as CategoryId));
      if (!row) {
        expect(want.combos, id).toBe(0);
        continue;
      }
      expect(row.combos, id).toBeCloseTo(want.combos, 6);
      want.mix.forEach((x, a) => expect(row.mix[a], `${id} action ${a}`).toBeCloseTo(x, 9));
    }
    // a draw kind holds only the hands of that draw without a pair
    const fd = rows.find((r) => r.id === "flushdraw");
    if (fd) {
      const want = filteredMix(d, board, (i) => i.made === "nopair" && i.flushDraw && !i.oesd && !i.gutshot);
      expect(fd.combos).toBeCloseTo(want.combos, 6);
    }
  });
});
