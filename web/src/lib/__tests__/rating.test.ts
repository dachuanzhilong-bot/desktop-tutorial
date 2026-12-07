/** the rating (lib/storage/rating.ts; REFACTOR_PLAN 5-9, docs/17 G9); kept up to date with the saved totals in statsCache.test.ts */
import { describe, expect, it } from "vitest";
import type { Grade } from "../practice/grading";
import { addRating, DIFFICULTY, emptyRating, expectedPoints, GRADE_POINTS, isRating, RATING_SETTLE, RATING_START, ratingChange, ratingOf, ratingSeries } from "../storage/rating";
import type { Attempt } from "../storage/types";
import type { SpotType } from "../solution/types";
import { randomHistory } from "./attemptGen";

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 7, 15, 0).getTime();

const answer = (grade: Grade, spot: SpotType = "vsOpen", ts = NOW, more: Partial<Attempt> = {}): Attempt => ({
  ts,
  sessionId: "s",
  mode: "spot",
  solution: "cash6max-100bb",
  nodeId: 0,
  pos: "R2.5",
  hand: 0,
  seat: 5,
  spot,
  chosen: 0,
  best: 0,
  grade,
  evLoss: 0,
  score: 100,
  ms: 1000,
  rng: false,
  timeout: false,
  hint: false,
  ...more,
});

describe("the rating", () => {
  it("starts at 1000 and moves by the Elo sum: 32 × (points − expected points) for the first answers", () => {
    const x = emptyRating();
    expect(x.r).toBe(RATING_START);
    addRating(x, answer("best", "rfi"));
    // against 900: expected 1 / (1 + 10^(−100/400)) = 0.6401
    const e = 1 / (1 + 10 ** (-100 / 400));
    expect(x.r).toBeCloseTo(1000 + 32 * (1 - e), 9);
    expect(x.n).toBe(1);
    expect(expectedPoints(1000, 900)).toBeCloseTo(0.6401, 4);
  });

  it("a good answer to a hard problem raises it more than one to an easy problem; a bad one to an easy problem lowers it more", () => {
    const up = (spot: SpotType, g: Grade) => ratingOf([answer(g, spot)]).r - RATING_START;
    expect(up("postRiver", "best")).toBeGreaterThan(up("rfi", "best"));
    expect(up("rfi", "blunder")).toBeLessThan(up("postRiver", "blunder"));
    expect(up("rfi", "blunder")).toBeLessThan(0);
    // the grades in order
    const byGrade = (["best", "correct", "inaccurate", "mistake", "blunder"] as Grade[]).map((g) => up("vsOpen", g));
    expect([...byGrade].sort((a, b) => b - a)).toEqual(byGrade);
    // an answer worth what was expected leaves it where it was: 0.5 against a problem at the same level
    expect(up("vsOpen", "inaccurate")).toBeCloseTo(0, 9);
  });

  it("the later decisions of a hand are the harder problems", () => {
    expect(DIFFICULTY.rfi).toBeLessThan(DIFFICULTY.vsOpen);
    expect(DIFFICULTY.vsOpen).toBeLessThan(DIFFICULTY.vs3bet);
    expect(DIFFICULTY.postFlop).toBeLessThan(DIFFICULTY.postTurn);
    expect(DIFFICULTY.postTurn).toBeLessThan(DIFFICULTY.postRiver);
    expect(GRADE_POINTS).toEqual({ best: 1, correct: 0.75, inaccurate: 0.5, mistake: 0.25, blunder: 0 });
  });

  it("answers given with a hint, or with a grade it does not know, are not counted", () => {
    const x = ratingOf([answer("best", "vsOpen", NOW, { hint: true }), answer("x" as Grade)]);
    expect(x).toEqual(emptyRating());
  });

  it("the first 30 answers move it twice as far as the later ones", () => {
    const x = ratingOf(Array.from({ length: RATING_SETTLE }, () => answer("inaccurate")));
    expect(x.r).toBeCloseTo(RATING_START, 9); // 0.5 at its own level: no move
    const before = x.r;
    addRating(x, answer("best"));
    expect(x.r - before).toBeCloseTo(16 * 0.5, 9);
    const y = emptyRating();
    addRating(y, answer("best"));
    expect(y.r - RATING_START).toBeCloseTo(32 * 0.5, 9);
  });

  it("settles where the answers score what is expected: about 380 above a problem answered at 0.9 on average", () => {
    // best, best, ..., and one inaccurate in five: 0.9 on average, against 1000
    const list = Array.from({ length: 3000 }, (_, i) => answer(i % 5 === 4 ? "inaccurate" : "best", "vsOpen", NOW - (3000 - i) * 60_000));
    const r = ratingOf(list).r;
    const level = 1000 + 400 * Math.log10(0.9 / 0.1);
    expect(Math.abs(r - level)).toBeLessThan(15);
  });

  it("the same from one record at a time as from the whole list, in the order saved", () => {
    const list = randomHistory(7, 800, NOW, 90);
    const x = emptyRating();
    for (const a of list) addRating(x, a);
    expect(x).toEqual(ratingOf(list));
    // the order counts: the same answers the other way round end elsewhere
    expect(ratingOf([...list].reverse()).r).not.toBeCloseTo(x.r, 6);
    expect(Number.isFinite(x.r)).toBe(true);
  });
});

describe("the rating over the days", () => {
  it("the number at the end of each day, carried over the days without answers; nothing before the first answer", () => {
    const list = [answer("best", "vsOpen", NOW - 5 * DAY), answer("best", "vsOpen", NOW - 5 * DAY + 1000), answer("blunder", "vsOpen", NOW - 2 * DAY)];
    const x = ratingOf(list);
    const s = ratingSeries(x, 7, NOW);
    expect(s).toHaveLength(7);
    const after2 = ratingOf(list.slice(0, 2)).r;
    expect(s).toEqual([null, after2, after2, after2, x.r, x.r, x.r]);
  });

  it("how far it moved in the last days: from the end of the day before them, or from the start", () => {
    const list = [answer("best", "vsOpen", NOW - 10 * DAY), answer("best", "vsOpen", NOW - DAY)];
    const x = ratingOf(list);
    expect(ratingChange(x, 7, NOW)).toBeCloseTo(x.r - ratingOf(list.slice(0, 1)).r, 9);
    expect(ratingChange(x, 30, NOW)).toBeCloseTo(x.r - RATING_START, 9);
    expect(ratingChange(emptyRating(), 7, NOW)).toBeNull();
  });
});

describe("a saved rating", () => {
  it("is used only when it has the right shape", () => {
    expect(isRating(ratingOf([answer("best")]))).toBe(true);
    expect(isRating(emptyRating())).toBe(true);
    for (const bad of [undefined, null, "x", { r: Number.NaN, n: 0, days: {} }, { r: 1000, n: -1, days: {} }, { r: 1000, n: 1.5, days: {} }, { r: 1000, n: 0 }, { r: 1000, n: 1, days: { "2026-12-07": "x" } }])
      expect(isRating(bad)).toBe(false);
  });
});
