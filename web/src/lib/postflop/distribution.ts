/**
 * How a postflop range spreads over equity and over EV at one node (the Study charts and the equity band filter;
 * REFACTOR_PLAN 5-10, docs/17 G13). Every combo counts by its weight in the range.
 */
import { NC } from "./combos";
import type { DenseNode } from "./decode";

/** the equity bands of the filter: [low, high), the last one up to and with 100% */
export const EQ_BANDS: readonly (readonly [number, number])[] = [
  [0, 0.25],
  [0.25, 0.5],
  [0.5, 0.75],
  [0.75, 1],
];

export function inEqBand(eq: number, band: number): boolean {
  const [lo, hi] = EQ_BANDS[band];
  return eq >= lo && (eq < hi || (hi === 1 && eq <= 1));
}

export interface Histogram {
  /** the weight of the range in each bin */
  bins: number[];
  /** bin `i` holds the values from `edges[i]` up to `edges[i + 1]` (the last bin with its upper edge) */
  edges: number[];
  /** the weighted mean of the values */
  mean: number;
  /** the weight of the range */
  total: number;
}

/** the range by equity against the other range, in tenths */
export function equityHistogram(d: DenseNode): Histogram {
  const bins = new Array(10).fill(0);
  let total = 0;
  let acc = 0;
  for (let h = 0; h < NC; h++) {
    const w = d.weight[h];
    if (!w) continue;
    bins[Math.min(9, Math.floor(d.eq[h] * 10))] += w;
    total += w;
    acc += w * d.eq[h];
  }
  return { bins, edges: bins.map((_, i) => i / 10).concat(1), mean: total ? acc / total : 0, total };
}

/** a combo's EV at the node (bb): the EV of each action, by how often the strategy takes it */
export function comboEv(d: DenseNode, h: number): number {
  let v = 0;
  for (let a = 0; a < d.na; a++) v += d.freq[a * NC + h] * d.ev[a * NC + h];
  return v;
}

const STEPS = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100];

/** the smallest round step that covers `span` in at most `n` steps */
export function niceStep(span: number, n: number): number {
  const raw = span / n;
  return STEPS.find((s) => s >= raw - 1e-12) ?? Math.ceil(raw / 100) * 100;
}

export interface EvCurve {
  /** the EV (bb) below which lie 0%, 5%, …, 100% of the range (by weight): from the lowest EV to the highest */
  values: number[];
  /** round bounds for the chart's axis, holding every value (the top on a coarse step, the bottom on a fine one) */
  lo: number;
  hi: number;
  /** the weighted mean EV */
  mean: number;
}

/**
 * The range's combos from the lowest EV to the highest (bb), as the EV at each 5% of the range's weight. A few very
 * strong hands do not squash the rest of the range, as they would in bins of equal width.
 */
export function evCurve(d: DenseNode, points = 21): EvCurve | null {
  const list: { v: number; w: number }[] = [];
  let total = 0;
  let acc = 0;
  for (let h = 0; h < NC; h++) {
    const w = d.weight[h];
    if (!w) continue;
    const v = comboEv(d, h);
    list.push({ v, w });
    total += w;
    acc += w * v;
  }
  if (!list.length) return null;
  list.sort((a, b) => a.v - b.v);
  const values: number[] = [];
  let i = 0;
  let cum = list[0].w;
  for (let k = 0; k < points; k++) {
    const at = (k / (points - 1)) * total;
    while (i < list.length - 1 && cum < at - 1e-9 * total) cum += list[++i].w;
    values.push(list[i].v);
  }
  // the highest point is the highest EV
  values[points - 1] = list[list.length - 1].v;
  const min = list[0].v;
  const max = list[list.length - 1].v;
  // the top on a coarse round step (the label to read), the bottom on a fine one: a lowest EV just under 0 does not
  // take a whole coarse step of the chart
  const span = Math.max(max - min, 0.4);
  const fine = niceStep(span, 20);
  const lo = Math.floor(min / fine) * fine;
  const hi = Math.max(lo + fine, Math.ceil(max / niceStep(span, 4)) * niceStep(span, 4));
  return { values, lo, hi, mean: acc / total };
}
