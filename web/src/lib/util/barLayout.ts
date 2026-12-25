import type { CSSProperties } from "react";

/**
 * A row of action buttons (globals.css `.action-bar`): side by side, or – four or more buttons on a bar narrower than
 * 36rem – on two rows: the first `floor(n / 2)` buttons (fold, call) above and the rest below. The buttons of a row share
 * its width equally, except that a name is never broken: a long one takes room from the others, and the last button goes
 * to a row of its own where even that is not enough (large text on a small phone). The order of the buttons (and of the
 * keyboard shortcuts) does not change.
 *
 * `basis` is the part of the bar, in percent, that each button asks for when there are two rows: as little as possible
 * (a long name then still finds room in its row), but so much that a row cannot take one button more.
 */
export function barLayout(n: number) {
  const top = n >= 4 ? Math.floor(n / 2) : 0;
  const below = 100 / (n - top + 1);
  return { rows: top ? 2 : 1, basis: Array.from({ length: n }, (_, i) => (i < top ? (100 - below) / top : below)) };
}

export type BarLayout = ReturnType<typeof barLayout>;

/** props of the bar: `<div className="action-bar gap-2" {...barProps(layout)}>` */
export const barProps = (l: BarLayout) => ({ "data-rows": l.rows });

/** style of the i-th button */
export const barItemStyle = (l: BarLayout, i: number) => ({ "--basis": `${l.basis[i]}%` }) as CSSProperties;
