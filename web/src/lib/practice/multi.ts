/**
 * Practising at several tables at once (docs/17 G19): each table runs its own session (components/practice/Session.tsx);
 * the screen (components/practice/MultiSession.tsx) adds up their answers and gives the keyboard to one table.
 */
import type { Result } from "./session";

/** how many tables can be chosen */
export const TABLE_CHOICES = [1, 2, 4] as const;

/**
 * The table the keyboard works on: the first one waiting for an answer; when none is, the first one showing a result
 * or the end of a hand (Enter goes on there); else none.
 */
export function keyboardTable(phases: readonly (string | undefined)[]): number | null {
  const asking = phases.indexOf("asking");
  if (asking >= 0) return asking;
  const done = phases.findIndex((p) => p === "answered" || p === "handEnd");
  return done >= 0 ? done : null;
}

/**
 * All answers of all tables in the order they were given: `seen` is how many of each table's answers are already in
 * `all`; a table's new answers are added at the end.
 */
export function addResults(acc: { seen: number[]; all: Result[] }, table: number, results: readonly Result[]): { seen: number[]; all: Result[] } {
  const had = acc.seen[table] ?? 0;
  if (results.length === had) return acc;
  const seen = [...acc.seen];
  seen[table] = results.length;
  // a table that started again (fewer answers than before) adds nothing; its earlier answers stay counted
  if (results.length < had) return { seen, all: acc.all };
  return { seen, all: [...acc.all, ...results.slice(had)] };
}
