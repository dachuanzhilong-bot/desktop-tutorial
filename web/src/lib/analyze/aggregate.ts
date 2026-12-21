import type { Grade } from "../practice/grading";
import type { ReviewItem } from "../practice/review";
import type { SpotType } from "../solution/types";
import type { DecisionInfo } from "./match";
import { tableOfHand } from "./normalize";
import { DEFAULT_PLAYERS } from "../solution/catalog";
import type { StoredHand } from "../storage/types";

/** a hand's table: its seat ids are that table's (normalize.ts; REFACTOR_PLAN 3-6) */
const tableOf = (h: StoredHand) => tableOfHand(h.hand);

export interface Summary {
  hands: number;
  /** hands whose preflop could be graded */
  graded: number;
  decisions: number;
  totalLoss: number;
  /** EV loss per 100 imported hands (bb) */
  lossPer100: number;
  byGrade: Record<Grade, number>;
  /** hero's actual net result in bb over all hands, per 100 hands */
  netPer100: number;
  skipped: number;
}

export function summarize(list: StoredHand[]): Summary {
  const byGrade: Record<Grade, number> = { best: 0, correct: 0, inaccurate: 0, mistake: 0, blunder: 0 };
  let decisions = 0;
  let totalLoss = 0;
  let graded = 0;
  let net = 0;
  let skipped = 0;
  for (const h of list) {
    net += h.hand.heroNet;
    if (h.analysis.status === "skipped") skipped++;
    if (h.analysis.decisions.length) graded++;
    for (const d of h.analysis.decisions) {
      decisions++;
      totalLoss += d.evLoss;
      byGrade[d.grade]++;
    }
  }
  const n = list.length || 1;
  return { hands: list.length, graded, decisions, totalLoss, lossPer100: (100 * totalLoss) / n, byGrade, netPer100: (100 * net) / n, skipped };
}

export interface WeakSpot {
  /** the table `seat` belongs to (2, 6 or 9) */
  table: number;
  seat: number;
  spot: SpotType;
  n: number;
  totalLoss: number;
  avgLoss: number;
  mistakes: number;
}

/** (position, spot type) pairs ordered by the EV they cost; a position is a seat of a table (the heads-up SB is not the 6-max SB) */
export function weakSpots(list: StoredHand[], limit = 6): WeakSpot[] {
  const map = new Map<string, WeakSpot>();
  for (const h of list)
    for (const d of h.analysis.decisions) {
      const k = `${tableOf(h)}:${d.seat}:${d.spot}`;
      const w = map.get(k) ?? { table: tableOf(h), seat: d.seat, spot: d.spot, n: 0, totalLoss: 0, avgLoss: 0, mistakes: 0 };
      w.n++;
      w.totalLoss += d.evLoss;
      if (d.grade === "mistake" || d.grade === "blunder") w.mistakes++;
      map.set(k, w);
    }
  return [...map.values()]
    .map((w) => ({ ...w, avgLoss: w.totalLoss / w.n }))
    .filter((w) => w.totalLoss > 0.05)
    .sort((a, b) => b.totalLoss - a.totalLoss)
    .slice(0, limit);
}

export const solutionOf = (h: StoredHand) => h.analysis.solution;

/** whether a hand's decision is at `seat` of `table` (no seat: every one) */
const atSeat = (h: StoredHand, d: DecisionInfo, seat: number | undefined, table: number) => seat === undefined || (d.seat === seat && tableOf(h) === table);

/**
 * the solution (table and stack depth) in which the player made the most mistakes — a practice set uses one solution.
 * `seat` is a seat of `table` (default 6 seats).
 */
export function mistakeSolution(list: StoredHand[], seat?: number, spot?: SpotType, table = DEFAULT_PLAYERS): string | null {
  const n = new Map<string, number>();
  for (const h of list)
    for (const d of h.analysis.decisions) {
      if (d.grade === "best" || d.grade === "correct") continue;
      if (!atSeat(h, d, seat, table) || (spot !== undefined && d.spot !== spot)) continue;
      n.set(solutionOf(h), (n.get(solutionOf(h)) ?? 0) + 1);
    }
  let best: string | null = null;
  for (const [k, v] of n) if (best === null || v > n.get(best)!) best = k;
  return best;
}

/**
 * Hands the player got wrong, worst first, as practice questions (each (position, hand) once, all from one solution).
 * A question carries the decision's position key; the practice screen looks the node up from it. `seat` is a seat of
 * `table` (default 6 seats).
 */
export function practiceItems(list: StoredHand[], limit = 30, seat?: number, spot?: SpotType, solution?: string, table = DEFAULT_PLAYERS): ReviewItem[] {
  const all: DecisionInfo[] = [];
  const sol = solution ?? mistakeSolution(list, seat, spot, table);
  for (const h of list)
    for (const d of h.analysis.decisions) {
      if (sol && solutionOf(h) !== sol) continue;
      if (d.grade === "best" || d.grade === "correct") continue;
      if (!atSeat(h, d, seat, table)) continue;
      if (spot !== undefined && d.spot !== spot) continue;
      all.push(d);
    }
  all.sort((a, b) => b.evLoss - a.evLoss);
  const seen = new Set<string>();
  const out: ReviewItem[] = [];
  for (const d of all) {
    const k = `${d.pos}:${d.handClass}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ pos: d.pos, hand: d.handClass });
    if (out.length >= limit) break;
  }
  return out;
}

/** how long ago a hand was played (rolling, from now) */
export type HandPeriod = "all" | "7d" | "30d" | "90d";
export const HAND_PERIODS: HandPeriod[] = ["all", "7d", "30d", "90d"];
const PERIOD_DAYS: Record<HandPeriod, number> = { all: Infinity, "7d": 7, "30d": 30, "90d": 90 };
/** the street a hand reached ("any": every hand). Only the preflop decisions are graded; this picks hands by how far they went. */
export type HandStreet = "any" | "flop" | "turn" | "river";
export const HAND_STREETS: HandStreet[] = ["any", "flop", "turn", "river"];
const STREET_CARDS: Record<HandStreet, number> = { any: 0, flop: 3, turn: 4, river: 5 };
/** the choices of the minimum EV loss of a hand (bb; 0 = every hand). 0.2 and 0.6 are where a decision becomes a mistake / a blunder. */
export const HAND_MIN_LOSSES = [0, 0.2, 0.6, 2];

export interface HandFilter {
  /** the hero's seat, a seat of `table` */
  seat: number | null;
  /** the table of `seat` (default 6 seats; REFACTOR_PLAN 3-6) */
  table?: number;
  /** only hands with at least one decision that is not best/correct */
  mistakesOnly: boolean;
  spot: SpotType | null;
  sort: "loss" | "recent";
  /** played within this period (default: all) */
  period?: HandPeriod;
  /** at least this EV loss over the hand (bb, default 0) */
  minLoss?: number;
  /** reached this street (default: any) */
  street?: HandStreet;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** the hands that pass the filter, in its order. `now` is the time the period counts back from. */
export function filterHands(list: StoredHand[], f: HandFilter, now: number = Date.now()): StoredHand[] {
  const since = now - PERIOD_DAYS[f.period ?? "all"] * DAY_MS;
  const minLoss = f.minLoss ?? 0;
  const cards = STREET_CARDS[f.street ?? "any"];
  const out = list.filter((h) => {
    if (f.seat !== null && (h.hand.heroSeat !== f.seat || tableOf(h) !== (f.table ?? DEFAULT_PLAYERS))) return false;
    if (f.mistakesOnly && !h.analysis.decisions.some((d) => d.grade !== "best" && d.grade !== "correct")) return false;
    if (f.spot !== null && !h.analysis.decisions.some((d) => d.spot === f.spot)) return false;
    if (h.ts < since) return false;
    if (minLoss > 0 && !(h.analysis.evLoss >= minLoss)) return false;
    if (h.hand.board.length < cards) return false;
    return true;
  });
  return out.sort((a, b) => (f.sort === "loss" ? b.analysis.evLoss - a.analysis.evLoss || b.ts - a.ts : b.ts - a.ts));
}

/** the spots of the graded decisions in the list, in the order of `order` (for the spot filter's choices) */
export function spotsIn(list: StoredHand[], order: readonly SpotType[]): SpotType[] {
  const seen = new Set<SpotType>();
  for (const h of list) for (const d of h.analysis.decisions) seen.add(d.spot);
  return order.filter((s) => seen.has(s));
}

/** an EV loss as a part of the pot before the decision (0..; null when the pot is not known) */
export function lossOfPot(evLoss: number, pot: number | null): number | null {
  return pot !== null && pot > 0 ? evLoss / pot : null;
}
