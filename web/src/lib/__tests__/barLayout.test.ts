import { describe, expect, it } from "vitest";
import { barLayout } from "@/lib/util/barLayout";

// The action buttons go on two rows when there are four or more (and the bar is narrow): the first half (fold, call)
// above, the rest below, each row filling the width.
describe("barLayout", () => {
  it("keeps up to three buttons on one row", () => {
    for (const n of [1, 2, 3]) {
      const l = barLayout(n);
      expect(l.rows).toBe(1);
      expect(l.cols).toBe(n);
      expect(l.spans.every((s) => s.one === 1 && s.two === 1)).toBe(true);
    }
  });

  it("splits four or more into two full rows, the smaller half first", () => {
    const rowsOf = (n: number) => {
      const l = barLayout(n);
      const top = Math.floor(n / 2);
      return { l, top };
    };
    for (const n of [4, 5, 6, 7, 9]) {
      const { l, top } = rowsOf(n);
      expect(l.rows).toBe(2);
      const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
      const spans = l.spans.map((s) => s.two);
      // each row fills the grid exactly, with equal buttons
      expect(sum(spans.slice(0, top))).toBe(l.cols);
      expect(sum(spans.slice(top))).toBe(l.cols);
      expect(new Set(spans.slice(0, top)).size).toBe(1);
      expect(new Set(spans.slice(top)).size).toBe(1);
      // the one-row layout fills the grid too
      expect(sum(l.spans.map((s) => s.one))).toBe(l.cols);
      expect(l.spans.every((s) => Number.isInteger(s.one) && Number.isInteger(s.two))).toBe(true);
    }
    expect(barLayout(4).spans.map((s) => s.two)).toEqual([2, 2, 2, 2]);
    expect(barLayout(5).spans.map((s) => s.two)).toEqual([15, 15, 10, 10, 10]);
  });

  it("an empty bar has one column", () => {
    expect(barLayout(0)).toEqual({ rows: 1, cols: 1, spans: [] });
  });
});
