/**
 * Saved practice setups (REFACTOR_PLAN 5-7, docs/17 G2): the conditions of the practice screen under a name, started
 * again in one tap. Kept in the meta store under PRESETS_KEY, so they are in the backup file; the database schema
 * stays as it is. Not synced to the cloud (cloud sync is put off, REFACTOR_PLAN). Every read goes through `clean`:
 * a stored or imported value that is not a setup of this shape is left out, and unknown fields are dropped.
 */
import { HAND_FILTERS } from "../poker/hands";
import type { HandFilterId } from "../poker/hands";
import { isBoardFilter } from "../postflop/boardFilter";
import type { BoardFilter } from "../postflop/boardFilter";
import { DEFAULT_FILTER } from "../practice/sampler";
import type { PracticeFilter } from "../practice/sampler";
import { SPOT_TYPES } from "../solution/types";
import type { SpotType } from "../solution/types";
import type { Repo } from "./types";

export const PRESETS_KEY = "practice.presets";
export const PRESETS_MAX = 30;
export const PRESET_NAME_MAX = 60;
/** the longest timer a setup can hold (s); the screen offers 0, 5, 10 and 20 */
const TIMER_MAX = 60;

/** a preflop drill's conditions (the `PracticeConfig` of the practice screen without a fixed question list) */
export interface PresetPre {
  mode: "spot" | "hand";
  filter: PracticeFilter;
  rng: boolean;
  timer: number;
  /** the bet sizes are answered together (REFACTOR_PLAN 5-2); a setup saved before it has none, and is not grouped */
  grouped?: boolean;
}

/**
 * a post-flop drill's conditions (the `PostConfig` of the practice screen, without a preflop hand to go on with). The
 * one flop is kept by its board ("Qs Jd 6s"), not by its number: numbers can change when the data is made again.
 */
export interface PresetPost {
  kind: "spot" | "through";
  scenario: string;
  hero: 0 | 1 | null;
  streets: number[];
  rng: boolean;
  timer: number;
  flop: string | null;
  board: BoardFilter | null;
  /** as in PresetPre */
  grouped?: boolean;
}

export type PresetStart = { type: "pre"; config: PresetPre } | { type: "post"; config: PresetPost };

export interface PracticePreset {
  id: string;
  name: string;
  /** when it was saved: the list is shown newest first */
  created: number;
  /** when it was last written: decides which copy wins when a backup is merged */
  ts: number;
  /** the preflop solution (stack depth and rake) it was saved with; null for post-flop */
  solution: string | null;
  start: PresetStart;
}

const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const bool = (x: unknown, d: boolean): boolean => (typeof x === "boolean" ? x : d);
const timerOf = (x: unknown): number => (num(x) && x >= 0 && x <= TIMER_MAX ? Math.round(x) : 0);
const uniq = <T,>(xs: T[]): T[] => [...new Set(xs)];
/** `grouped` only when it is on, as the drill conditions carry it */
const groupedOf = (x: unknown): { grouped?: true } => (x === true ? { grouped: true } : {});

function cleanPre(x: unknown): PresetPre | null {
  const c = obj(x);
  const f = obj(c?.filter);
  if (!c || !f || (c.mode !== "spot" && c.mode !== "hand")) return null;
  const seats = Array.isArray(f.seats) ? uniq(f.seats.filter((s): s is number => Number.isInteger(s) && s >= 0 && s < 10)) : [];
  const spots = Array.isArray(f.spots) ? uniq(f.spots.filter((s): s is SpotType => (SPOT_TYPES as unknown[]).includes(s))) : [];
  const hands = (HAND_FILTERS as unknown[]).includes(f.hands) ? (f.hands as HandFilterId) : DEFAULT_FILTER.hands;
  const flatten = num(f.flatten) && f.flatten >= 0 && f.flatten <= 1 ? f.flatten : DEFAULT_FILTER.flatten;
  return { mode: c.mode, filter: { seats, spots, hands, mixedOnly: bool(f.mixedOnly, false), flatten }, rng: bool(c.rng, false), timer: timerOf(c.timer), ...groupedOf(c.grouped) };
}

function cleanPost(x: unknown): PresetPost | null {
  const c = obj(x);
  if (!c || (c.kind !== "spot" && c.kind !== "through") || typeof c.scenario !== "string" || !c.scenario) return null;
  const hero = c.hero === 0 || c.hero === 1 ? c.hero : null;
  const streets = Array.isArray(c.streets) ? uniq(c.streets.filter((s): s is number => s === 0 || s === 1 || s === 2)).sort() : [];
  const flop = typeof c.flop === "string" && c.flop.trim() ? c.flop.trim() : null;
  return { kind: c.kind, scenario: c.scenario, hero, streets: streets.length ? streets : [0, 1, 2], rng: bool(c.rng, false), timer: timerOf(c.timer), flop, board: flop === null && isBoardFilter(c.board) ? { by: c.board.by, key: c.board.key } : null, ...groupedOf(c.grouped) };
}

/**
 * The drill conditions of a saved post-flop setup in today's data (`scenarios`: the ids, `flops`: the boards of the
 * index), or null when its scenario or its flop is not there any more.
 */
export function postConfigOf(c: PresetPost, scenarios: string[], flops: string[]) {
  if (!scenarios.includes(c.scenario)) return null;
  const flop = c.flop === null ? null : flops.indexOf(c.flop);
  if (flop === -1) return null;
  return { ...c, flop };
}

function clean(x: unknown): PracticePreset | null {
  const p = obj(x);
  if (!p || typeof p.id !== "string" || !p.id || typeof p.name !== "string" || !p.name.trim() || !num(p.ts)) return null;
  const s = obj(p.start);
  const start: PresetStart | null = s?.type === "pre" ? ((c) => (c ? { type: "pre" as const, config: c } : null))(cleanPre(s.config)) : s?.type === "post" ? ((c) => (c ? { type: "post" as const, config: c } : null))(cleanPost(s.config)) : null;
  if (!start) return null;
  const solution = start.type === "pre" && typeof p.solution === "string" && p.solution ? p.solution : null;
  return { id: p.id, name: p.name.trim().slice(0, PRESET_NAME_MAX), created: num(p.created) ? p.created : p.ts, ts: p.ts, solution, start };
}

const newestFirst = (a: PracticePreset, b: PracticePreset) => b.created - a.created || b.ts - a.ts;

/** the valid setups of a stored or imported value, newest first */
export function sanitizePresets(v: unknown): PracticePreset[] {
  if (!Array.isArray(v)) return [];
  return v.map(clean).filter((p): p is PracticePreset => p !== null).sort(newestFirst).slice(0, PRESETS_MAX);
}

/**
 * Union by id (the later write wins, the earlier save time stays), newest first, at most PRESETS_MAX. A backup is
 * merged this way, so a setup deleted here after the backup was made comes back with it.
 */
export function mergePresets(a: unknown, b: unknown): PracticePreset[] {
  const byId = new Map<string, PracticePreset>();
  for (const x of [...sanitizePresets(a), ...sanitizePresets(b)]) {
    const have = byId.get(x.id);
    if (!have) byId.set(x.id, x);
    else byId.set(x.id, { ...(x.ts > have.ts ? x : have), created: Math.min(x.created, have.created) });
  }
  return [...byId.values()].sort(newestFirst).slice(0, PRESETS_MAX);
}

// edits are queued so read-modify-write never interleaves
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

export const readPresets = async (repo: Repo): Promise<PracticePreset[]> => sanitizePresets(await repo.getMeta(PRESETS_KEY));

/** saves a setup (a new one goes first; at most PRESETS_MAX are kept, the oldest go) */
export const addPreset = (repo: Repo, p: PracticePreset): Promise<PracticePreset[]> => {
  const c = clean(p);
  if (!c) return Promise.reject(new Error("invalid practice setup"));
  return enqueue(async () => {
    const next = mergePresets(await repo.getMeta(PRESETS_KEY), [c]);
    await repo.setMeta(PRESETS_KEY, next);
    return next;
  });
};

export const removePreset = (repo: Repo, id: string): Promise<PracticePreset[]> =>
  enqueue(async () => {
    const next = sanitizePresets(await repo.getMeta(PRESETS_KEY)).filter((p) => p.id !== id);
    await repo.setMeta(PRESETS_KEY, next);
    return next;
  });
