/** the preflop chart as a picture (lib/study/chartImage.ts, docs/17 G20); the drawing itself is checked in e2e/chart.spec.ts */
import { describe, expect, it } from "vitest";
import { CHART, cellAt, chartLayout, chartModel, wrapText } from "../study/chartImage";
import type { ChartTone } from "../study/chartImage";
import { loadManifest, loadNode, mix, walk } from "./helpers";

const TEXT = { title: "BB · オープンへの対応", subtitle: "6-max キャッシュ · 100bb", footer: "Tessera" };
/** a monospace measure: every character is `px` wide at `px` (wider than the real font for Latin, the same for Japanese) */
const mono = (s: string, px: number) => [...s].length * px;

describe("chartModel", () => {
  const m = loadManifest();
  const id = walk(m, "FFFRF"); // BB facing a BTN open: fold, call, two 3-bet sizes
  const sol = loadNode(m, id);
  const tones: ChartTone[] = ["fold", "call", "raise1", "raise2"];
  const acts = tones.map((tone, i) => ({ tone, label: `a${i}` }));

  it("has the 169 classes in the order of the chart, each in-range class split by its frequencies", () => {
    expect(sol.na).toBe(acts.length);
    const c = chartModel(sol, acts, mix(sol), TEXT, true);
    expect(c.cells).toHaveLength(169);
    expect(c.cells[0].name).toBe("AA");
    expect(c.cells[1].name).toBe("AKs");
    expect(c.cells[13].name).toBe("AKo");
    expect(c.cells[168].name).toBe("22");
    for (const [h, cell] of c.cells.entries()) {
      if (sol.weight[h] < 0.01) {
        expect(cell.weight).toBe(0);
        expect(cell.segs).toEqual([]);
        continue;
      }
      expect(cell.weight).toBeCloseTo(Math.min(1, sol.weight[h]), 9);
      // only the actions above 0.4% are drawn; together they are (nearly) the whole cell
      const sum = cell.segs.reduce((a, s) => a + s.f, 0);
      expect(sum).toBeGreaterThan(0.98);
      expect(sum).toBeLessThanOrEqual(1 + 1e-6);
      expect(cell.top).toBeGreaterThanOrEqual(Math.max(...cell.segs.map((s) => s.f)));
    }
  });

  it("the legend gives each action's share of the range in %, to one decimal, adding up to 100", () => {
    const c = chartModel(sol, acts, mix(sol), TEXT, false);
    expect(c.legend.map((l) => l.tone)).toEqual(tones);
    expect(c.legend.map((l) => l.label)).toEqual(["a0", "a1", "a2", "a3"]);
    for (const [i, l] of c.legend.entries()) expect(l.pct).toBe(Math.round(mix(sol)[i] * 1000) / 10);
    expect(c.legend.reduce((a, l) => a + l.pct, 0)).toBeCloseTo(100, 0);
    expect(c.numbers).toBe(false);
    expect(c.title).toBe(TEXT.title);
  });
});

describe("wrapText", () => {
  it("keeps a line that fits", () => {
    expect(wrapText("6-max · 100bb", 1000, (s) => mono(s, 10))).toEqual(["6-max · 100bb"]);
  });

  it("breaks between words, never wider than the line", () => {
    const text = "UTG フォールド · HJ フォールド · CO レイズ 2.5 · BTN フォールド · SB フォールド";
    const lines = wrapText(text, 200, (s) => mono(s, 10));
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(mono(l, 10)).toBeLessThanOrEqual(200);
    expect(lines.join(" ")).toBe(text);
  });

  it("breaks a word wider than a line by characters", () => {
    const lines = wrapText("あいうえおかきくけこさしすせそ", 50, (s) => mono(s, 10));
    expect(lines).toEqual(["あいうえお", "かきくけこ", "さしすせそ"]);
  });

  it("an empty text has no lines", () => {
    expect(wrapText("", 100, (s) => mono(s, 10))).toEqual([]);
  });
});

describe("chartLayout", () => {
  const model = (subtitle: string, actions: number) => ({
    ...TEXT,
    subtitle,
    cells: [],
    legend: Array.from({ length: actions }, () => ({ label: "x", tone: "fold" as ChartTone, pct: 0 })),
    numbers: true,
  });

  it("puts the 13x13 grid inside the picture, below the title and above the legend and the footer", () => {
    const l = chartLayout(model("6-max · 100bb", 3), mono);
    const grid = 13 * CHART.cell + 12 * CHART.gap;
    expect(l.gridX).toBeGreaterThanOrEqual(CHART.pad);
    expect(l.gridX + grid).toBeLessThanOrEqual(CHART.width - CHART.pad);
    expect(l.gridY).toBeGreaterThan(l.subtitleY);
    expect(l.legendY).toBeGreaterThan(l.gridY + grid);
    expect(l.footerY).toBeGreaterThan(l.legendY);
    expect(l.height).toBeGreaterThan(l.footerY);
    // AA top left, 22 bottom right
    expect(cellAt(l, 0)).toEqual({ x: l.gridX, y: l.gridY });
    expect(cellAt(l, 168)).toEqual({ x: l.gridX + grid - CHART.cell, y: l.gridY + grid - CHART.cell });
  });

  it("grows with a long line of actions and with more than three actions in the legend", () => {
    const short = chartLayout(model("6-max · 100bb", 3), mono);
    const long = chartLayout(model(Array.from({ length: 12 }, (_, i) => `P${i} フォールド ·`).join(" "), 3), mono);
    expect(long.subtitleLines.length).toBeGreaterThan(1);
    expect(long.height).toBeGreaterThan(short.height);
    expect(chartLayout(model("6-max · 100bb", 5), mono).height).toBe(short.height + CHART.legendRow);
  });
});
