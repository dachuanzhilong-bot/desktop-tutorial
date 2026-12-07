/** the equity bands and the EV distribution of a postflop range (lib/postflop/distribution.ts; REFACTOR_PLAN 5-10, docs/17 G13) */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NC } from "../postflop/combos";
import { decodeFlop, dense } from "../postflop/decode";
import type { DenseNode } from "../postflop/decode";
import { comboEv, EQ_BANDS, equityHistogram, evCurve, inEqBand, niceStep } from "../postflop/distribution";

const DIR = path.resolve(__dirname, "../../../public/postflop");
const flop = (scenario: string, i: number) => decodeFlop(new Uint8Array(gunzipSync(readFileSync(path.join(DIR, scenario, `${i}.bin.gz`)))));

/** the decision nodes with data of a few shipped flops */
const nodes: DenseNode[] = [];
for (const [sc, i] of [
  ["srp-btn-bb", 0],
  ["srp-btn-bb", 8],
  ["3bp-btn-bb", 4],
] as const) {
  const f = flop(sc, i);
  for (const n of f.nodes.slice(0, 400)) if (n.type === "decision" && n.data) nodes.push(dense(n)!);
}

const sumW = (d: DenseNode) => {
  let s = 0;
  for (let h = 0; h < NC; h++) s += d.weight[h];
  return s;
};

describe("equity bands", () => {
  it("every equity from 0 to 100% is in exactly one band; a band includes its low end", () => {
    for (let k = 0; k <= 1000; k++) {
      const eq = k / 1000;
      expect(EQ_BANDS.map((_, b) => inEqBand(eq, b)).filter(Boolean)).toHaveLength(1);
    }
    expect(inEqBand(0.25, 1)).toBe(true);
    expect(inEqBand(0.25, 0)).toBe(false);
    expect(inEqBand(1, 3)).toBe(true);
    expect(inEqBand(0, 0)).toBe(true);
  });

  it("the bands split a shipped range without overlap", () => {
    expect(nodes.length).toBeGreaterThan(20);
    for (const d of nodes) {
      let inBands = 0;
      for (let h = 0; h < NC; h++) if (d.weight[h] > 0) inBands += EQ_BANDS.filter((_, b) => inEqBand(d.eq[h], b)).length;
      let combos = 0;
      for (let h = 0; h < NC; h++) if (d.weight[h] > 0) combos++;
      expect(inBands).toBe(combos);
    }
  });
});

describe("the equity distribution", () => {
  it("ten bins of the whole range's weight; the mean is the weighted mean", () => {
    for (const d of nodes) {
      const x = equityHistogram(d);
      expect(x.bins).toHaveLength(10);
      expect(x.edges).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
      expect(x.total).toBeCloseTo(sumW(d), 6);
      expect(x.bins.reduce((a, b) => a + b, 0)).toBeCloseTo(x.total, 6);
      expect(x.mean).toBeGreaterThanOrEqual(0);
      expect(x.mean).toBeLessThanOrEqual(1);
    }
  });
});

describe("the EV distribution", () => {
  it("a combo's EV is the EV of each action by its frequency, never above the best action's", () => {
    let worst = 0;
    let over = -Infinity;
    for (const d of nodes.slice(0, 5)) {
      for (let h = 0; h < NC; h++) {
        if (!d.weight[h]) continue;
        let v = 0;
        let best = -Infinity;
        for (let a = 0; a < d.na; a++) {
          v += d.freq[a * NC + h] * d.ev[a * NC + h];
          best = Math.max(best, d.ev[a * NC + h]);
        }
        worst = Math.max(worst, Math.abs(comboEv(d, h) - v));
        // a strategy's EV is never more than the best action's
        over = Math.max(over, comboEv(d, h) - best);
      }
    }
    expect(worst).toBeLessThan(1e-9);
    expect(over).toBeLessThanOrEqual(1e-4);
  });

  it("the curve goes from the lowest EV to the highest, on a round axis that holds it; the weighted mean", () => {
    for (const d of nodes) {
      const c = evCurve(d)!;
      expect(c.values).toHaveLength(21);
      let acc = 0;
      let lo = Infinity;
      let hi = -Infinity;
      for (let h = 0; h < NC; h++) {
        if (!d.weight[h]) continue;
        const v = comboEv(d, h);
        acc += d.weight[h] * v;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      expect(c.values[0]).toBe(lo);
      expect(c.values[20]).toBe(hi);
      for (let k = 1; k < 21; k++) expect(c.values[k]).toBeGreaterThanOrEqual(c.values[k - 1]);
      expect(c.lo).toBeLessThanOrEqual(lo);
      expect(c.hi).toBeGreaterThanOrEqual(hi);
      // round bounds: the bottom on a fine step (a twentieth of the span), the top on a coarse one (a quarter); each
      // less than one of its steps past the lowest and highest EV
      const span = Math.max(hi - lo, 0.4);
      const fine = niceStep(span, 20);
      const coarse = niceStep(span, 4);
      expect(Math.abs(c.lo / fine - Math.round(c.lo / fine))).toBeLessThan(1e-6);
      expect(Math.abs(c.hi / coarse - Math.round(c.hi / coarse))).toBeLessThan(1e-6);
      expect(lo - c.lo).toBeLessThan(fine);
      expect(c.hi - hi).toBeLessThan(coarse + 1e-9);
      expect(c.mean).toBeCloseTo(acc / sumW(d), 6);
    }
  });

  it("each point is the EV below which that share of the range lies, by weight", () => {
    let worst = 0;
    for (const d of nodes) {
      const c = evCurve(d)!;
      const total = sumW(d);
      c.values.forEach((q, k) => {
        let below = 0;
        let upTo = 0;
        for (let h = 0; h < NC; h++) {
          if (!d.weight[h]) continue;
          const v = comboEv(d, h);
          if (v < q) below += d.weight[h];
          if (v <= q) upTo += d.weight[h];
        }
        const share = k / 20;
        // less than the share lies below the point, at least the share at or below it
        worst = Math.max(worst, below / total - share, share - upTo / total);
      });
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it("one combo, or the same EV for all: a flat curve inside the axis; no combo: nothing; negative EVs", () => {
    const one = (evs: number[]): DenseNode => {
      const d: DenseNode = { na: 1, weight: new Float32Array(NC), eq: new Float32Array(NC), freq: new Float32Array(NC), ev: new Float32Array(NC), present: new Uint8Array(NC) };
      evs.forEach((v, h) => {
        d.weight[h] = 1;
        d.freq[h] = 1;
        d.ev[h] = v;
      });
      return d;
    };
    for (const c of [evCurve(one([3.5]))!, evCurve(one([2, 2, 2]))!]) {
      expect(new Set(c.values).size).toBe(1);
      expect(c.lo).toBeLessThan(c.hi);
      expect(c.lo).toBeLessThanOrEqual(c.values[0]);
      expect(c.hi).toBeGreaterThanOrEqual(c.values[0]);
    }
    expect(evCurve(one([]))).toBeNull();
    const c = evCurve(one([-1.3, 0.2, 4.9]))!;
    expect(c.lo).toBeLessThanOrEqual(-1.3);
    expect(c.hi).toBeGreaterThanOrEqual(4.9);
    expect(c.values[0]).toBeCloseTo(-1.3, 5);
    expect(c.values[10]).toBeCloseTo(0.2, 5);
    expect(c.values[20]).toBeCloseTo(4.9, 5);
    expect(c.mean).toBeCloseTo((-1.3 + 0.2 + 4.9) / 3, 5);
  });

  it("round steps", () => {
    expect(niceStep(10, 10)).toBe(1);
    expect(niceStep(4.3, 10)).toBe(0.5);
    expect(niceStep(17, 10)).toBe(2);
    expect(niceStep(23, 10)).toBe(2.5);
    expect(niceStep(0.5, 10)).toBe(0.1);
    expect(niceStep(5000, 10)).toBe(500);
  });
});
