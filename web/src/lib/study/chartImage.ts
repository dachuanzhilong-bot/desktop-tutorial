/**
 * The preflop chart as a picture (docs/17 G20): the 13x13 strategy of a Study decision, its title, the legend with each
 * action's share of the range, and a footer, drawn on a canvas on white paper whatever the theme. "Save as image" makes
 * a PNG of it; "Print" prints the same picture. The pure parts (the model, the text wrapping, the layout) are tested in
 * chartImage.test.ts; the drawing itself in e2e/chart.spec.ts.
 */
import { ALL_CLASSES, NUM_CLASSES } from "@/lib/poker/hands";
import type { NodeSolution } from "@/lib/solution/types";

export type ChartTone = "fold" | "call" | "raise1" | "raise2" | "allin";

export interface ChartCell {
  name: string;
  /** share of the class in the range (the height of the fill) */
  weight: number;
  /** the actions left to right, each with its frequency (only those above 0.4%, like the chart on screen) */
  segs: { tone: ChartTone; f: number }[];
  /** frequency of the most frequent action */
  top: number;
}

export interface ChartModel {
  title: string;
  subtitle: string;
  footer: string;
  cells: ChartCell[];
  legend: { label: string; tone: ChartTone; pct: number }[];
  /** print the frequency of the main action in a mixed cell (the "numbers in the chart" setting) */
  numbers: boolean;
}

/** a class is in the range when at least 1% of it is (as on screen) */
const IN_RANGE = 0.01;

export function chartModel(
  sol: NodeSolution,
  actions: { tone: ChartTone; label: string }[],
  mix: number[],
  text: { title: string; subtitle: string; footer: string },
  numbers: boolean,
): ChartModel {
  const cells = ALL_CLASSES.map((c) => {
    const h = c.id;
    const w = sol.weight[h];
    const segs: ChartCell["segs"] = [];
    let top = 0;
    for (let a = 0; a < sol.na; a++) {
      const f = sol.freq[a * NUM_CLASSES + h];
      top = Math.max(top, f);
      if (f > 0.004) segs.push({ tone: actions[a].tone, f });
    }
    return { name: c.name, weight: w >= IN_RANGE ? Math.min(1, w) : 0, segs: w >= IN_RANGE ? segs : [], top };
  });
  const legend = actions.map((a, i) => ({ label: a.label, tone: a.tone, pct: Math.round((mix[i] ?? 0) * 1000) / 10 }));
  return { ...text, cells, legend, numbers };
}

/**
 * Breaks `text` into lines no wider than `max`: between words (spaces), and inside a word only when it is wider than a
 * line on its own (Japanese has no spaces). `measure` is the canvas's text width.
 */
export function wrapText(text: string, max: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  const push = (word: string) => {
    const next = line ? `${line} ${word}` : word;
    if (measure(next) <= max) {
      line = next;
      return;
    }
    if (line) lines.push(line);
    line = "";
    if (measure(word) <= max) {
      line = word;
      return;
    }
    // a word wider than a line: by characters
    for (const ch of word) {
      if (line && measure(line + ch) > max) {
        lines.push(line);
        line = "";
      }
      line += ch;
    }
  };
  for (const word of text.split(" ").filter(Boolean)) push(word);
  if (line) lines.push(line);
  return lines;
}

/** sizes of the picture, in CSS px of a 1080 px wide image */
export const CHART = {
  width: 1080,
  pad: 40,
  cell: 73,
  gap: 4,
  title: 40,
  subtitle: 28,
  name: 22,
  pct: 16,
  legend: 28,
  legendRow: 48,
  legendCols: 3,
  footer: 22,
} as const;

export interface ChartLayout {
  height: number;
  subtitleLines: string[];
  titleY: number;
  subtitleY: number;
  gridX: number;
  gridY: number;
  legendY: number;
  footerY: number;
}

/** where everything goes; `measure(text, px)` is the width of `text` in the bold-less font at `px` */
export function chartLayout(m: ChartModel, measure: (s: string, px: number) => number): ChartLayout {
  const C = CHART;
  const inner = C.width - 2 * C.pad;
  const subtitleLines = wrapText(m.subtitle, inner, (s) => measure(s, C.subtitle)).slice(0, 4);
  const titleY = C.pad + C.title;
  const subtitleY = titleY + 14 + C.subtitle;
  const gridY = subtitleY + (subtitleLines.length - 1) * (C.subtitle + 8) + 28;
  const grid = 13 * C.cell + 12 * C.gap;
  const gridX = C.pad + Math.floor((inner - grid) / 2);
  const legendY = gridY + grid + 32;
  const legendRows = Math.ceil(m.legend.length / C.legendCols);
  const footerY = legendY + legendRows * C.legendRow + 16;
  return { height: footerY + C.footer + C.pad, subtitleLines, titleY, subtitleY, gridX, gridY, legendY, footerY };
}

/** top-left corner of a class's cell */
export function cellAt(l: ChartLayout, cls: number): { x: number; y: number } {
  const row = Math.floor(cls / 13);
  const col = cls % 13;
  return { x: l.gridX + col * (CHART.cell + CHART.gap), y: l.gridY + row * (CHART.cell + CHART.gap) };
}

export interface ChartColors {
  paper: string;
  ink: string;
  muted: string;
  empty: string;
  tones: Record<ChartTone, string>;
  /** the pattern colour over raise (stripes) and call (dots), or null when the patterns are off */
  pat: string | null;
}

/** the colours from the page's tokens (globals.css `--paper*` and the action colours) */
export function chartColors(root: HTMLElement): ChartColors {
  const css = getComputedStyle(root);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    paper: v("--paper"),
    ink: v("--paper-ink"),
    muted: v("--paper-muted"),
    empty: v("--paper-empty"),
    tones: { fold: v("--fold"), call: v("--call"), raise1: v("--raise-1"), raise2: v("--raise-2"), allin: v("--allin") },
    pat: root.dataset.pattern === "off" ? null : v("--pat"),
  };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function pattern(ctx: CanvasRenderingContext2D, tone: ChartTone, x: number, y: number, w: number, h: number, pat: string) {
  if (tone === "fold") return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = pat;
  ctx.strokeStyle = pat;
  if (tone === "call") {
    for (let py = y + 6; py < y + h; py += 12) for (let px = x + 6; px < x + w; px += 12) {
      ctx.beginPath();
      ctx.arc(px, py, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.lineWidth = 5;
    for (let d = -h; d < w + h; d += 13) {
      ctx.beginPath();
      ctx.moveTo(x + d, y + h);
      ctx.lineTo(x + d + h, y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** draws the picture on a canvas of CHART.width x layout.height */
export function drawChart(ctx: CanvasRenderingContext2D, m: ChartModel, l: ChartLayout, colors: ChartColors, font: string) {
  const C = CHART;
  const f = (px: number, bold = false) => `${bold ? "700 " : ""}${px}px ${font}`;
  ctx.fillStyle = colors.paper;
  ctx.fillRect(0, 0, C.width, l.height);

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = colors.ink;
  ctx.font = f(C.title, true);
  ctx.fillText(m.title, C.pad, l.titleY, C.width - 2 * C.pad);
  ctx.fillStyle = colors.muted;
  ctx.font = f(C.subtitle);
  l.subtitleLines.forEach((line, i) => ctx.fillText(line, C.pad, l.subtitleY + i * (C.subtitle + 8)));

  m.cells.forEach((cell, cls) => {
    const { x, y } = cellAt(l, cls);
    ctx.save();
    roundRect(ctx, x, y, C.cell, C.cell, 6);
    ctx.clip();
    ctx.fillStyle = colors.empty;
    ctx.fillRect(x, y, C.cell, C.cell);
    if (cell.weight > 0) {
      const h = cell.weight * C.cell;
      let sx = x;
      cell.segs.forEach((s, i) => {
        // the last segment reaches the edge (no hairline of the empty colour from rounding)
        const w = i === cell.segs.length - 1 ? x + C.cell - sx : s.f * C.cell;
        ctx.fillStyle = colors.tones[s.tone];
        ctx.fillRect(sx, y + C.cell - h, w, h);
        if (colors.pat) pattern(ctx, s.tone, sx, y + C.cell - h, w, h, colors.pat);
        sx += w;
      });
    }
    ctx.restore();

    // the name: white with a dark edge on the colours, the muted ink on an empty cell
    const mixed = m.numbers && cell.weight > 0 && cell.top < 0.995;
    const cx = x + C.cell / 2;
    const ny = y + C.cell / 2 + (mixed ? -2 : 8);
    ctx.textAlign = "center";
    ctx.font = f(C.name, true);
    if (cell.weight > 0) {
      ctx.lineJoin = "round";
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgb(0 0 0 / 0.55)";
      ctx.strokeText(cell.name, cx, ny);
      ctx.fillStyle = "#ffffff";
    } else ctx.fillStyle = colors.muted;
    ctx.fillText(cell.name, cx, ny);
    if (mixed) {
      const p = `${Math.round(cell.top * 100)}`;
      ctx.font = f(C.pct, true);
      ctx.strokeText(p, cx, ny + C.pct + 4);
      ctx.fillText(p, cx, ny + C.pct + 4);
    }
  });

  // legend: a swatch, the action and its share of the range
  const colW = (C.width - 2 * C.pad) / C.legendCols;
  m.legend.forEach((it, i) => {
    const x = C.pad + (i % C.legendCols) * colW;
    const y = l.legendY + Math.floor(i / C.legendCols) * C.legendRow;
    ctx.save();
    roundRect(ctx, x, y, 30, 30, 6);
    ctx.clip();
    ctx.fillStyle = colors.tones[it.tone];
    ctx.fillRect(x, y, 30, 30);
    if (colors.pat) pattern(ctx, it.tone, x, y, 30, 30, colors.pat);
    ctx.restore();
    // the action in ink, its share in the muted colour after it
    ctx.textAlign = "left";
    ctx.fillStyle = colors.ink;
    ctx.font = f(C.legend, true);
    const room = colW - 52;
    ctx.fillText(it.label, x + 42, y + 26, room);
    const lw = Math.min(room, ctx.measureText(it.label).width);
    ctx.fillStyle = colors.muted;
    ctx.font = f(C.legend);
    const pct = `${it.pct}%`;
    if (lw + 12 + ctx.measureText(pct).width <= room) ctx.fillText(pct, x + 42 + lw + 12, y + 26);
  });

  ctx.fillStyle = colors.muted;
  ctx.font = f(C.footer);
  ctx.textAlign = "left";
  ctx.fillText(m.footer, C.pad, l.footerY + C.footer, C.width - 2 * C.pad);
}

/** the picture as a PNG */
export async function chartPng(m: ChartModel, root: HTMLElement = document.documentElement): Promise<Blob> {
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d canvas");
  const measure = (s: string, px: number) => {
    ctx.font = `${px}px ${font}`;
    return ctx.measureText(s).width;
  };
  const l = chartLayout(m, measure);
  canvas.width = CHART.width;
  canvas.height = l.height;
  drawChart(ctx, m, l, chartColors(root), font);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png"));
}
