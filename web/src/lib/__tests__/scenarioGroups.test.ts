/** the layout of the post-flop scenarios to choose from (lib/postflop/scenarioGroups.ts; REFACTOR_PLAN 3-5, docs/14 §23-7) */
import { describe, expect, it } from "vitest";
import { PF_INDEX } from "../postflop/loader";
import type { PfScenario } from "../postflop/loader";
import { groupKeyOf, groupScenarios, raisesOf, seatsOf, shortName } from "../postflop/scenarioGroups";

/** a scenario with only what the layout reads: id, title and where it joins the preflop solution */
const sc = (id: string, oopSeat: string, ipSeat: string, oopPath: string, ipPath: string, stack = 100): PfScenario => ({
  id,
  title: id,
  pot: 0,
  stack: 0,
  oop: oopSeat,
  ip: ipSeat,
  oopPct: 0,
  ipPct: 0,
  iterations: 0,
  turnCards: 0,
  riverCards: 0,
  pre: { stack, oopSeat, ipSeat, oopPath, ipPath },
});

// the 12 scenarios of the 3-5 plan, as solver/src/scenarios.rs writes them (SCENARIOS, then CANDIDATES)
const PLAN = [
  sc("srp-btn-bb", "BB", "BTN", "F-F-F-R2.5-F-C", "F-F-F-R2.5"),
  sc("3bp-btn-bb", "BB", "BTN", "F-F-F-R2.5-F-R11", "F-F-F-R2.5-F-R11-C"),
  sc("srp-co-bb", "BB", "CO", "F-F-R2.5-F-F-C", "F-F-R2.5"),
  sc("srp-sb-bb", "SB", "BB", "F-F-F-F-R3", "F-F-F-F-R3-C"),
  sc("srp-btn-sb", "SB", "BTN", "F-F-F-R2.5-C", "F-F-F-R2.5"),
  sc("srp-hj-bb", "BB", "HJ", "F-R2.5-F-F-F-C", "F-R2.5"),
  sc("srp-utg-bb", "BB", "UTG", "R2.5-F-F-F-F-C", "R2.5"),
  sc("3bp-co-btn", "CO", "BTN", "F-F-R2.5-R7.5-F-F-C", "F-F-R2.5-R7.5"),
  sc("3bp-btn-sb", "SB", "BTN", "F-F-F-R2.5-R11", "F-F-F-R2.5-R11-F-C"),
  sc("3bp-sb-bb", "SB", "BB", "F-F-F-F-R3-R9-C", "F-F-F-F-R3-R9"),
  sc("srp-btn-bb-40bb", "BB", "BTN", "F-F-F-R2.5-F-C", "F-F-F-R2.5", 40),
  sc("srp-co-bb-40bb", "BB", "CO", "F-F-R2.5-F-F-C", "F-F-R2.5", 40),
];
const byId = (id: string) => PLAN.find((s) => s.id === id)!;

describe("naming a scenario by its seats", () => {
  it("counts the raises before the flop", () => {
    expect(raisesOf(byId("srp-btn-bb"))).toBe(1);
    expect(raisesOf(byId("3bp-co-btn"))).toBe(2);
    expect(raisesOf(sc("limp", "SB", "BB", "F-F-F-F-C", "F-F-F-F-C-X"))).toBe(0);
    // an all-in counts as a raise
    expect(raisesOf(sc("4bp", "BB", "BTN", "F-F-F-R2.5-F-R11-A100", "F-F-F-R2.5-F-R11-A100-C"))).toBe(3);
    expect(raisesOf({ ...byId("srp-btn-bb"), pre: undefined })).toBeNull();
  });

  it("puts the opener first, whoever is out of position", () => {
    const names = Object.fromEntries(PLAN.map((s) => [s.id, shortName(s)]));
    expect(names).toEqual({
      "srp-btn-bb": "BTN vs BB",
      "3bp-btn-bb": "BTN vs BB",
      "srp-co-bb": "CO vs BB",
      "srp-sb-bb": "SB vs BB",
      "srp-btn-sb": "BTN vs SB",
      "srp-hj-bb": "HJ vs BB",
      "srp-utg-bb": "UTG vs BB",
      "3bp-co-btn": "CO vs BTN",
      "3bp-btn-sb": "BTN vs SB",
      "3bp-sb-bb": "SB vs BB",
      "srp-btn-bb-40bb": "BTN vs BB",
      "srp-co-bb-40bb": "CO vs BB",
    });
  });

  it("names a limped pot and a 4-bet pot, and keeps the title of a scenario without its preflop line", () => {
    expect(seatsOf(sc("limp", "SB", "BB", "F-F-F-F-C", "F-F-F-F-C-X"))).toEqual(["SB", "BB"]);
    // BTN opens, BB 3-bets, BTN 4-bets all-in, BB calls: BTN opened
    expect(shortName(sc("4bp", "BB", "BTN", "F-F-F-R2.5-F-R11-C", "F-F-F-R2.5-F-R11-A100"))).toBe("BTN vs BB");
    expect(shortName({ ...byId("srp-co-bb"), pre: undefined, title: "CO open / BB call" })).toBe("CO open / BB call");
  });
});

describe("grouping the scenarios", () => {
  it("the 3-5 plan: single raised and 3-bet pots at 100bb, then 40bb, each in the order of the data", () => {
    const groups = groupScenarios(PLAN, 100);
    expect(groups.map((g) => [g.key, g.showDepth, g.showKind, g.scenarios.map((s) => s.id)])).toEqual([
      ["100/1", false, true, ["srp-btn-bb", "srp-co-bb", "srp-sb-bb", "srp-btn-sb", "srp-hj-bb", "srp-utg-bb"]],
      ["100/2", false, true, ["3bp-btn-bb", "3bp-co-btn", "3bp-btn-sb", "3bp-sb-bb"]],
      // one kind of pot at 40bb: the depth names the group
      ["40/1", true, false, ["srp-btn-bb-40bb", "srp-co-bb-40bb"]],
    ]);
    // every scenario is in exactly one group
    expect(groups.flatMap((g) => g.scenarios).sort((a, b) => a.id.localeCompare(b.id))).toEqual([...PLAN].sort((a, b) => a.id.localeCompare(b.id)));
    expect(groupKeyOf(groups, "3bp-sb-bb")).toBe("100/2");
    expect(groupKeyOf(groups, "srp-co-bb-40bb")).toBe("40/1");
    expect(groupKeyOf(groups, "nope")).toBeNull();
  });

  it("names the kind of pot at another depth when that depth has several, and puts deeper stacks first", () => {
    const more = [...PLAN, sc("3bp-btn-bb-40bb", "BB", "BTN", "F-F-F-R2.5-F-R11", "F-F-F-R2.5-F-R11-C", 40), sc("srp-btn-bb-200bb", "BB", "BTN", "F-F-F-R2.5-F-C", "F-F-F-R2.5", 200)];
    const groups = groupScenarios(more, 100);
    expect(groups.map((g) => [g.key, g.showDepth, g.showKind])).toEqual([
      ["100/1", false, true],
      ["100/2", false, true],
      ["200/1", true, false],
      ["40/1", true, true],
      ["40/2", true, true],
    ]);
  });

  it("a scenario without its preflop line goes last, at the main depth", () => {
    const groups = groupScenarios([{ ...byId("srp-btn-bb"), id: "old", pre: undefined }, byId("srp-co-bb")], 100);
    expect(groups.map((g) => [g.key, g.raises])).toEqual([
      ["100/1", 1],
      ["100/other", null],
    ]);
  });

  it("the shipped data: every scenario is in a group, at its own depth", () => {
    const groups = groupScenarios(PF_INDEX.scenarios);
    expect(groups.flatMap((g) => g.scenarios)).toHaveLength(PF_INDEX.scenarios.length);
    for (const g of groups) for (const s of g.scenarios) expect(s.pre?.stack, s.id).toBe(g.depth);
    for (const s of PF_INDEX.scenarios) expect(shortName(s), s.id).toMatch(/^\S+ vs \S+$/);
  });
});
