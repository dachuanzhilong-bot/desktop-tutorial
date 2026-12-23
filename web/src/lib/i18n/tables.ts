import { DEFAULT_GAME, DEFAULT_PLAYERS, gameOfId, playersOf } from "../solution/catalog";
import type { Game } from "../solution/catalog";
import type { Key } from "./ja";

type T = (key: Key, params?: Record<string, string | number>) => string;

// Names of a table size in running text (REFACTOR_PLAN 3-6). Heads-up has its own word: "2-max" is not what players say.
// The table picker itself uses `table.option` / `table.headsUp` ("6人", "2人").

/** "9-max", "ヘッズアップ" */
export const tableName = (t: T, n: number): string => (n === 2 ? t("format.headsUp") : t("format.table", { n }));
/** "6-max キャッシュ", "ヘッズアップ キャッシュ", "9-max トーナメント" */
export const gameName = (t: T, n: number, game: Game): string => (game === "mtt" ? t("format.mtt", { n }) : n === 2 ? t("format.cashHeadsUp") : t("format.cash", { n }));
/** what tells a solution's table from the usual one in front of a depth or a seat: "" for the 6-seat cash game, "9-max",
 *  "ヘッズアップ", "トーナメント" (which has one table size, REFACTOR_PLAN 5-13) */
export const tableTag = (t: T, n: number, game: Game = DEFAULT_GAME): string => (game === "mtt" ? t("game.mtt") : n === DEFAULT_PLAYERS ? "" : tableName(t, n));
/** `tableTag` of a solution id */
export const tableTagOf = (t: T, id: string | undefined): string => tableTag(t, playersOf(id), gameOfId(id));
