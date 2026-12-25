"use client";
import { useEffect, useRef } from "react";

/** the sides of a row with more items out of view */
const more = (row: HTMLElement) => ({ left: row.scrollLeft > 1, right: row.scrollLeft + row.clientWidth < row.scrollWidth - 1 });

/**
 * A row that can be wider than the screen (tabs, flops, a table: TableBox).
 * - The chosen item (aria-selected / aria-current) is brought to the row's middle when `chosen` changes and it is not
 *   fully in view. Only the row moves: scrollIntoView could move the page too.
 * - `data-more` names the sides with more items ("", "left", "right", "left right"); the class `row-fade` (globals.css)
 *   fades those edges, because the scroll bar is hidden. `edge` is the width of the fade in px: an item under it does
 *   not count as in view.
 */
export function useScrollRow<T extends HTMLElement>(chosen: unknown, edge = 0) {
  const ref = useRef<T>(null);

  useEffect(() => {
    const row = ref.current;
    const item = row?.querySelector('[aria-selected="true"], [aria-current="page"]');
    if (!row || !item) return;
    const r = row.getBoundingClientRect();
    const c = item.getBoundingClientRect();
    const m = more(row);
    if (c.left < r.left + (m.left ? edge : 0) || c.right > r.right - (m.right ? edge : 0)) row.scrollLeft += c.left + c.width / 2 - (r.left + r.width / 2);
  }, [chosen, edge]);

  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const mark = () => {
      const m = more(row);
      row.dataset.more = [m.left && "left", m.right && "right"].filter(Boolean).join(" ");
    };
    mark();
    row.addEventListener("scroll", mark, { passive: true });
    const size = new ResizeObserver(mark);
    size.observe(row);
    for (const item of row.children) size.observe(item); // (a table that got wider in a box of the same width)
    return () => {
      row.removeEventListener("scroll", mark);
      size.disconnect();
    };
  }, []);

  return ref;
}
