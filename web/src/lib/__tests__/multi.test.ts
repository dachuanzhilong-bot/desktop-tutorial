/** several tables at once (lib/practice/multi.ts, docs/17 G19) */
import { describe, expect, it } from "vitest";
import { addResults, keyboardTable } from "../practice/multi";
import type { Result } from "../practice/session";

const r = (score: number): Result => ({ grade: "best", score, evLoss: 0 });

describe("keyboardTable", () => {
  it("is the first table waiting for an answer", () => {
    expect(keyboardTable(["animating", "asking", "asking"])).toBe(1);
    expect(keyboardTable(["answered", "loading", "asking"])).toBe(2);
  });

  it("with none waiting, the first table showing a result or the end of a hand", () => {
    expect(keyboardTable(["loading", "answered", "handEnd"])).toBe(1);
    expect(keyboardTable(["animating", "handEnd"])).toBe(1);
  });

  it("with nothing to answer or go on from, no table", () => {
    expect(keyboardTable(["loading", "animating"])).toBeNull();
    expect(keyboardTable([])).toBeNull();
    expect(keyboardTable([undefined, undefined])).toBeNull();
  });
});

describe("addResults", () => {
  it("adds each table's new answers in the order they come", () => {
    let acc = { seen: [0, 0], all: [] as Result[] };
    acc = addResults(acc, 0, [r(1)]);
    acc = addResults(acc, 1, [r(2)]);
    acc = addResults(acc, 0, [r(1), r(3)]);
    acc = addResults(acc, 1, [r(2), r(4), r(5)]);
    expect(acc.all.map((x) => x.score)).toEqual([1, 2, 3, 4, 5]);
    expect(acc.seen).toEqual([2, 3]);
  });

  it("the same answers again change nothing", () => {
    const acc = addResults({ seen: [0], all: [] }, 0, [r(1)]);
    expect(addResults(acc, 0, [r(1)])).toBe(acc);
  });

  it("a table that starts again keeps the answers already counted", () => {
    let acc = addResults({ seen: [0], all: [] }, 0, [r(1), r(2)]);
    acc = addResults(acc, 0, []);
    expect(acc.all.map((x) => x.score)).toEqual([1, 2]);
    acc = addResults(acc, 0, [r(7)]);
    expect(acc.all.map((x) => x.score)).toEqual([1, 2, 7]);
  });
});
