/**
 * Choosing the flops of a post-flop practice by their texture (REFACTOR_PLAN 5-7, docs/17 G10): the same groups and
 * the same classification as the aggregate report (./report.ts `keyOf`, ./texture.ts `textureOf`), so "monotone"
 * means the same flops on both screens.
 */
import { parseBoard } from "./combos";
import { GROUPS, keyOf, ORDER } from "./report";
import type { GroupBy } from "./report";
import { textureOf } from "./texture";

/** one group of one classification, e.g. `{ by: "suit", key: "monotone" }` */
export interface BoardFilter {
  by: GroupBy;
  key: string;
}

export const isBoardFilter = (x: unknown): x is BoardFilter => {
  if (!x || typeof x !== "object") return false;
  const f = x as Record<string, unknown>;
  return typeof f.by === "string" && (GROUPS as string[]).includes(f.by) && typeof f.key === "string" && ORDER[f.by as GroupBy].includes(f.key);
};

/** the indexes of the flops (as text, "As 7d 2c") in the group; every flop when there is no filter */
export function flopsMatching(flops: readonly string[], f: BoardFilter | null | undefined): number[] {
  const all = flops.map((_, i) => i);
  if (!f) return all;
  return all.filter((i) => keyOf(f.by, textureOf(parseBoard(flops[i]))) === f.key);
}

/** every group that has a flop, with its number of flops, in the report's order */
export function boardChoices(flops: readonly string[]): { filter: BoardFilter; n: number }[] {
  const out: { filter: BoardFilter; n: number }[] = [];
  for (const by of GROUPS)
    for (const key of ORDER[by]) {
      const n = flopsMatching(flops, { by, key }).length;
      if (n > 0) out.push({ filter: { by, key }, n });
    }
  return out;
}
