import type { Key } from "./ja";

type T = (key: Key, params?: Record<string, string | number>) => string;

// Names of a table size in running text (REFACTOR_PLAN 3-6). Heads-up has its own word: "2-max" is not what players say.
// The table picker itself uses `table.option` / `table.headsUp` ("6人", "2人").

/** "9-max", "ヘッズアップ" */
export const tableName = (t: T, n: number): string => (n === 2 ? t("format.headsUp") : t("format.table", { n }));
/** "6-max キャッシュ", "ヘッズアップ キャッシュ" */
export const cashName = (t: T, n: number): string => (n === 2 ? t("format.cashHeadsUp") : t("format.cash", { n }));
