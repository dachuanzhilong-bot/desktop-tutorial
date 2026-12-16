import type { SolutionStore } from "../solution/loader";
import { NUM_CLASSES } from "../poker/hands";
import { ActionKind } from "../solution/types";
import { ROOT_KEY, resolvePreflopKey } from "../solution/positionKey";

export interface RangePreset {
  id: string;
  /** i18n-free title (positions are the same in every language) */
  title: string;
  /**
   * the acting player's node as a position key (docs/03 "局面キー", lib/solution/positionKey.ts): raises are named by
   * their size, so "BTN vs BB 3-bet" stays on the 3-bet to 11 now that a 3-bet comes in two sizes (REFACTOR_PLAN 3-4)
   */
  path: string;
  /** which of the acting player's actions the range consists of (all of them: both 3-bet sizes for a 3-bet range) */
  kinds: ActionKind[];
}

const RAISE = [ActionKind.Raise, ActionKind.AllIn];

export const RANGE_PRESETS: RangePreset[] = [
  { id: "utg-open", title: "UTG open", path: ROOT_KEY, kinds: RAISE },
  { id: "hj-open", title: "HJ open", path: "F", kinds: RAISE },
  { id: "co-open", title: "CO open", path: "F-F", kinds: RAISE },
  { id: "btn-open", title: "BTN open", path: "F-F-F", kinds: RAISE },
  { id: "sb-open", title: "SB open", path: "F-F-F-F", kinds: RAISE },
  { id: "bb-call-btn", title: "BB call vs BTN", path: "F-F-F-R2.5-F", kinds: [ActionKind.Call] },
  { id: "bb-3bet-btn", title: "BB 3-bet vs BTN", path: "F-F-F-R2.5-F", kinds: RAISE },
  { id: "bb-call-co", title: "BB call vs CO", path: "F-F-R2.5-F-F", kinds: [ActionKind.Call] },
  { id: "bb-call-utg", title: "BB call vs UTG", path: "R2.5-F-F-F-F", kinds: [ActionKind.Call] },
  { id: "bb-call-sb", title: "BB call vs SB open", path: "F-F-F-F-R3", kinds: [ActionKind.Call] },
  { id: "btn-call-3bet", title: "BTN call vs BB 3-bet", path: "F-F-F-R2.5-F-R11", kinds: [ActionKind.Call] },
  { id: "btn-4bet", title: "BTN 4-bet vs BB 3-bet", path: "F-F-F-R2.5-F-R11", kinds: RAISE },
];

/** the table the presets are written for: their keys name these seats' lines */
const PRESET_SEATS = 6;

/** the node of a preset's position key, or null when that line is not in the solution (the trees differ by stack depth;
 *  a solution of another table has other seats on the same keys, REFACTOR_PLAN 3-6) */
export function findNode(store: Pick<SolutionStore, "manifest">, path: string): number | null {
  if (store.manifest.players.length !== PRESET_SEATS) return null;
  return resolvePreflopKey(store.manifest, path);
}

/** the preset range (weight x frequency of the chosen actions) from the preflop solution */
export async function presetRange(store: SolutionStore, p: RangePreset): Promise<Float32Array | null> {
  const id = findNode(store, p.path);
  if (id === null) return null;
  const sol = await store.node(id);
  const meta = store.manifest.nodes[id];
  const idx = meta.actions.map((a, i) => (p.kinds.includes(a.kind) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return null;
  const out = new Float32Array(NUM_CLASSES);
  for (let h = 0; h < NUM_CLASSES; h++) {
    let f = 0;
    for (const a of idx) f += sol.freq[a * NUM_CLASSES + h];
    out[h] = sol.weight[h] * f;
  }
  return out;
}

/** the presets whose line exists in this solution (the trees differ by stack depth) */
export function availablePresets(store: Pick<SolutionStore, "manifest">): RangePreset[] {
  return RANGE_PRESETS.filter((p) => findNode(store, p.path) !== null);
}
