/** the table-size axis of the catalog and the settings (REFACTOR_PLAN 3-6) */
import { describe, expect, it } from "vitest";
import { DEFAULT_PLAYERS, DEPTHS, makeCatalog, playersOf, solutionIdWithRake, TABLES, tableOf } from "../solution/catalog";
import type { IndexEntry } from "../solution/catalog";
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA } from "../settings";
import { upgrade } from "../storage/local";

const e = (id: string, players: number, stack: number, rake?: unknown): IndexEntry => ({ id, game: "cash", players, stack, build: "b", files: [], ...(rake === undefined ? {} : { rake }) });

describe("a catalog with a 6-seat and a 9-seat table (as 3-6 ships)", () => {
  const c = makeCatalog([
    e("cash6max-100bb", 6, 100),
    e("cash6max-40bb", 6, 40),
    e("cash9max-100bb", 9, 100),
    e("cash6max-20bb", 6, 20),
    e("cash6max-100bb-r5c3", 6, 100, { pct: 5, cap: 3 }),
  ]);

  it("lists the tables; the default depths stay the 6-seat table's", () => {
    expect(c.tables).toEqual([6, 9]);
    expect(c.depths).toEqual([20, 40, 100]);
    expect(c.depthsFor(6)).toEqual([20, 40, 100]);
    expect(c.depthsFor(9)).toEqual([100]);
  });

  it("a table size that is not shipped asks for the 6-seat table", () => {
    expect(c.tableOf(9)).toBe(9);
    expect(c.tableOf(6)).toBe(6);
    expect(c.tableOf(2)).toBe(6);
    expect(c.tableOf(7)).toBe(6);
    expect(c.depthsFor(2)).toEqual([20, 40, 100]);
  });

  it("picks a solution per table; without a table, the 6-seat one as before", () => {
    expect(c.solutionId(100)).toBe("cash6max-100bb");
    expect(c.solutionId(100, "0", 6)).toBe("cash6max-100bb");
    expect(c.solutionId(100, "0", 9)).toBe("cash9max-100bb");
    expect(c.solutionId(100, "5/3", 6)).toBe("cash6max-100bb-r5c3");
    // the 9-seat table has no rake: its solution without rake
    expect(c.solutionId(100, "5/3", 9)).toBe("cash9max-100bb");
    // a depth the 9-seat table does not have: its nearest one
    expect(c.solutionId(40, "0", 9)).toBe("cash9max-100bb");
    expect(c.nearestDepth(40)).toBe(40);
    expect(c.nearestDepth(40, 9)).toBe(100);
  });

  it("offers the rake picker per table", () => {
    expect(c.rakeChoices(100).length).toBe(2);
    expect(c.rakeChoices(100, 6).length).toBe(2);
    expect(c.rakeChoices(100, 9)).toEqual([]);
    expect(c.rakeOptions(100, 9)).toEqual([{ pct: 0, cap: null }]);
  });

  it("knows each id's table", () => {
    expect(c.entry("cash9max-100bb")?.players).toBe(9);
    expect(c.entry("cash6max-100bb")?.players).toBe(6);
  });
});

describe("a catalog with tournament solutions (REFACTOR_PLAN 5-13)", () => {
  const mtt = (players: number, stack: number): IndexEntry => ({ ...e(`mtt${players}max-${stack}bb`, players, stack), game: "mtt", ante: 1 });
  const c = makeCatalog([mtt(9, 30), e("cash6max-100bb", 6, 100), e("cash6max-20bb", 6, 20), mtt(9, 100), e("cash9max-100bb", 9, 100), mtt(9, 15)]);

  it("keeps the games apart: a cash question never gets a tournament solution", () => {
    expect(c.games).toEqual(["cash", "mtt"]);
    expect(c.tables).toEqual([6, 9]);
    expect(c.tablesFor("mtt")).toEqual([9]);
    expect(c.depths).toEqual([20, 100]);
    expect(c.depthsFor(9)).toEqual([100]);
    expect(c.depthsFor(9, "mtt")).toEqual([15, 30, 100]);
    expect(c.solutionId(100, "0", 9)).toBe("cash9max-100bb");
    expect(c.solutionId(30, "0", 9)).toBe("cash9max-100bb");
    expect(c.rakeOptions(100, 9)).toEqual([{ pct: 0, cap: null }]);
  });

  it("a tournament has one table: every size asks for it", () => {
    expect(c.tableOf(6, "mtt")).toBe(9);
    expect(c.solutionId(30, "0", 6, "mtt")).toBe("mtt9max-30bb");
    expect(c.nearestDepth(40, 6, "mtt")).toBe(30);
    expect(c.solutionId(100, "5/3", 9, "mtt")).toBe("mtt9max-100bb");
  });

  it("knows the antes; a game it has no solution of is a cash game", () => {
    expect(c.entry("mtt9max-30bb")).toMatchObject({ game: "mtt", ante: 1, players: 9 });
    expect(c.entry("cash9max-100bb")).toMatchObject({ game: "cash", ante: 0 });
    expect(c.gameOf("mtt")).toBe("mtt");
    expect(c.gameOf("spin")).toBe("cash");
    expect(makeCatalog([e("cash6max-100bb", 6, 100)]).gameOf("mtt")).toBe("cash");
    expect(() => makeCatalog([{ ...e("x", 6, 100), game: "spin" }])).toThrow(/unknown game/);
  });
});

describe("a catalog without a 6-seat table", () => {
  it("asks for its first table", () => {
    const c = makeCatalog([e("cash9max-100bb", 9, 100), e("cash2max-100bb", 2, 100)]);
    expect(c.tables).toEqual([2, 9]);
    expect(c.tableOf(6)).toBe(2);
    expect(c.tableOf(9)).toBe(9);
  });
});

describe("the shipped catalog", () => {
  it("has the 6-seat table, and every record made before 3-6 means it", () => {
    expect(TABLES).toContain(DEFAULT_PLAYERS);
    expect(DEFAULT_PLAYERS).toBe(6);
    // records store a solution id; an id that is not shipped (a post-flop one, a removed depth) is the 6-seat table
    expect(playersOf("cash6max-100bb")).toBe(6);
    expect(playersOf("post:srp-btn-bb")).toBe(6);
    expect(playersOf(undefined)).toBe(6);
    // without a table, the 6-seat solutions as before
    for (const d of DEPTHS) expect(solutionIdWithRake(d, "0")).toBe(solutionIdWithRake(d, "0", 6));
    expect(tableOf(7)).toBe(6);
  });
});

describe("the table setting (Settings.players, added without a schema version)", () => {
  it("settings stored before it existed read as 6 seats", () => {
    const old = { _v: 3, lang: "en", depth: 40, rake: "0" };
    expect(upgrade(SETTINGS_SCHEMA, old)).toEqual({ ...DEFAULT_SETTINGS, lang: "en", depth: 40, rake: "0", players: 6 });
    expect(DEFAULT_SETTINGS.players).toBe(6);
  });

  it("keeps a shipped table; a size that is not shipped or a wrong type reads as 6", () => {
    for (const p of TABLES) expect(upgrade(SETTINGS_SCHEMA, { _v: 3, players: p })?.players).toBe(p);
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, players: 7 })?.players).toBe(6);
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, players: 12 })?.players).toBe(6);
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, players: 9.5 })?.players).toBe(6);
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, players: "9" })?.players).toBe(6);
  });
});
