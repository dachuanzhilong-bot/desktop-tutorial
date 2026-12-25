import { describe, expect, it } from "vitest";
import { barLayout } from "@/lib/util/barLayout";

/** how many buttons each row takes, placed one after the other as the browser does (flex-wrap; gap in percent of the bar) */
function rowsOf(basis: number[], gap: number) {
  const rows: number[] = [];
  let used = Infinity;
  for (const b of basis) {
    if (used + gap + b > 100) {
      rows.push(0);
      used = -gap;
    }
    rows[rows.length - 1]++;
    used += gap + b;
  }
  return rows;
}

// The action buttons go on two rows when there are four or more (and the bar is narrow): the first half (fold, call)
// above, the rest below, each row filling the width (e2e/sizes.spec.ts looks at the real buttons).
describe("barLayout", () => {
  it("keeps up to three buttons on one row", () => {
    for (const n of [1, 2, 3]) expect(barLayout(n).rows).toBe(1);
  });

  it("splits four or more into two rows, the smaller half first, whatever the gap", () => {
    for (const n of [4, 5, 6, 7, 9]) {
      const l = barLayout(n);
      const top = Math.floor(n / 2);
      expect(l.rows).toBe(2);
      for (const gap of [0.5, 2.5, 4]) expect(rowsOf(l.basis, gap), `${n} buttons, gap ${gap}%`).toEqual([top, n - top]);
      // the buttons of a row ask for the same width
      expect(new Set(l.basis.slice(0, top)).size).toBe(1);
      expect(new Set(l.basis.slice(top)).size).toBe(1);
    }
    expect(barLayout(4).basis.map(Math.round)).toEqual([33, 33, 33, 33]);
    expect(barLayout(5).basis.map((b) => Math.round(b * 10) / 10)).toEqual([37.5, 37.5, 25, 25, 25]);
  });

  it("leaves room in a row for a name that needs more than its share", () => {
    // オールイン at the largest text size takes 39% of the narrowest bar (125 of 318px), with two raises beside it
    const [a, b] = barLayout(5).basis.slice(2);
    expect(rowsOf([a, b, 39], 4)).toEqual([3]);
  });

  it("an empty bar has no buttons", () => {
    expect(barLayout(0)).toEqual({ rows: 1, basis: [] });
  });
});
