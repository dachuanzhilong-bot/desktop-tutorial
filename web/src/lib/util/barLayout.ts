import type { CSSProperties } from "react";

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const lcm = (a: number, b: number) => (a / gcd(a, b)) * b;

/**
 * A row of action buttons (globals.css `.action-bar`): one row of `n`, or – four or more buttons on a bar narrower than
 * 36rem, where a label such as 「フォールド」 would break – two rows: the first `floor(n / 2)` buttons (fold, call) above and
 * the rest below. The grid has a number of columns that one row and each of the two rows divide evenly; `one` and `two`
 * are a button's column span in each layout. The order of the buttons (and of the keyboard shortcuts) does not change.
 */
export function barLayout(n: number) {
  const top = Math.floor(n / 2);
  const rows = n >= 4 ? 2 : 1;
  const cols = rows === 2 ? lcm(n, lcm(top, n - top)) : Math.max(n, 1);
  const spans = Array.from({ length: n }, (_, i) => ({ one: cols / n, two: rows === 2 ? cols / (i < top ? top : n - top) : cols / n }));
  return { rows, cols, spans };
}

export type BarLayout = ReturnType<typeof barLayout>;

/** props of the bar: `<div className="action-bar grid …" {...barProps(layout)}>` */
export const barProps = (l: BarLayout) => ({ "data-rows": l.rows, style: { "--cols": l.cols } as CSSProperties });

/** style of the i-th button */
export const barItemStyle = (l: BarLayout, i: number) => ({ "--one": l.spans[i].one, "--two": l.spans[i].two }) as CSSProperties;
