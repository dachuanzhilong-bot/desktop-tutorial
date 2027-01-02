/**
 * A rough measure of skill, the "rating" (REFACTOR_PLAN 5-9, docs/17 G9): one number that goes up and down with each
 * answer, from how hard the kind of problem is and how good the answer was. It is the Elo rating's sum with the
 * problems as the opponents: a good answer to a hard problem raises it more than one to an easy problem.
 *
 * Made from this device's practice records only, in the order they were saved, as part of the saved totals
 * (lib/storage/statsCache.ts): it is never stored on its own, not backed up and not synchronised. It is not a number
 * to compare with other people or other apps (docs/02).
 */
import type { Grade } from "../practice/grading";
import type { SpotType } from "../solution/types";
import { dayKey } from "./stats";
import type { Attempt } from "./types";

/** where everyone starts */
export const RATING_START = 1000;

/**
 * How hard each kind of problem is, on the rating's scale. Chosen values, not measured: opening (RFI) is the easiest,
 * the later the decision in the hand the harder. A player whose answers score 0.9 on average (mostly best or correct)
 * ends about 380 above a problem's value, one who scores 0.5 at its value.
 */
export const DIFFICULTY: Record<SpotType, number> = {
  rfi: 900,
  limp: 1000,
  vsOpen: 1000,
  squeeze: 1100,
  vs3bet: 1050,
  vs3betCold: 950,
  vsSqueeze: 1100,
  vs4bet: 1100,
  vs5bet: 1050,
  postFlop: 1100,
  postTurn: 1150,
  postRiver: 1200,
};
/** a kind of problem not in the table (records of a later version) */
const DIFFICULTY_OTHER = 1000;

/** what an answer counts as against the problem: 1 a win, 0 a loss */
export const GRADE_POINTS: Record<Grade, number> = { best: 1, correct: 0.75, inaccurate: 0.5, mistake: 0.25, blunder: 0 };

/** the first answers move the number twice as far, until it has found its level */
export const RATING_SETTLE = 30;
const STEP_FIRST = 32;
const STEP = 16;

export interface Rating {
  /** the number now */
  r: number;
  /** answers counted */
  n: number;
  /** the number after the last counted answer of each local day (`dayKey`) */
  days: Record<string, number>;
}

export const emptyRating = (): Rating => ({ r: RATING_START, n: 0, days: {} });

/** answers given with a hint shown are not counted (the answer was helped) */
export const countsForRating = (a: Attempt): boolean => !a.hint && a.grade in GRADE_POINTS;

/** the points an answer is expected to score against a problem of difficulty `d` */
export const expectedPoints = (r: number, d: number): number => 1 / (1 + 10 ** ((d - r) / 400));

/** adds one record; records must be added in the order they were saved */
export function addRating(x: Rating, a: Attempt): void {
  if (!countsForRating(a)) return;
  const d = DIFFICULTY[a.spot] ?? DIFFICULTY_OTHER;
  const step = x.n < RATING_SETTLE ? STEP_FIRST : STEP;
  x.r += step * (GRADE_POINTS[a.grade] - expectedPoints(x.r, d));
  x.n++;
  x.days[dayKey(a.ts)] = x.r;
}

/** the rating of `list` (in the order saved) made from nothing */
export function ratingOf(list: Attempt[]): Rating {
  const x = emptyRating();
  for (const a of list) addRating(x, a);
  return x;
}

/** the number at the end of day `key`: that day's last value, else the last earlier one; null before any answer */
function atEndOf(x: Rating, key: string): number | null {
  let best: string | null = null;
  for (const k in x.days) if (k <= key && (best === null || k > best)) best = k;
  return best === null ? null : x.days[best];
}

const keyDaysAgo = (now: number, i: number) => {
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - i);
  return dayKey(d.getTime());
};

/** one value per calendar day for the last `days` days (today last): the number at the end of that day, null before the first answer */
export function ratingSeries(x: Rating, days: number, now: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(atEndOf(x, keyDaysAgo(now, i)));
  return out;
}

/** how far the number moved in the last `days` days (from the end of the day `days` days ago; from the start before any answer); null without answers */
export function ratingChange(x: Rating, days: number, now: number): number | null {
  if (x.n === 0) return null;
  return x.r - (atEndOf(x, keyDaysAgo(now, days)) ?? RATING_START);
}

/** a saved value that can be used as it is */
export function isRating(v: unknown): v is Rating {
  const x = v as Rating | null;
  if (!x || typeof x !== "object" || !Number.isFinite(x.r) || !Number.isInteger(x.n) || x.n < 0) return false;
  if (!x.days || typeof x.days !== "object") return false;
  return Object.values(x.days).every((d) => Number.isFinite(d));
}
