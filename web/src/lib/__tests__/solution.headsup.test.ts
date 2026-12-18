/**
 * The heads-up table (REFACTOR_PLAN 3-6): the same five depths as 6 seats (20-200bb) without rake, the small blind (the
 * button) opening 2.5bb, solved with its own realisation fitted to solved flops at 100bb (docs/07 §2), shipped next to
 * the 6 and 9 seat ones.
 */
import { describe, expect, it } from "vitest";
import { classInfo, NUM_CLASSES } from "../poker/hands";
import { linkedScenario } from "../postflop/link";
import { PF_INDEX } from "../postflop/loader";
import { rangePercent } from "../ranges/range";
import { DEFAULT_SOLUTION, depthsFor, playersOf, solutionIdWithRake, TABLES, tableOf } from "../solution/catalog";
import { preflopKey, resolvePreflopKey, ROOT_KEY } from "../solution/positionKey";
import { NO_RAKE_KEY } from "../solution/rake";
import { buttonSeat, seatNames } from "../solution/seats";
import { spotType } from "../solution/tree";
import { ActionKind, Terminal } from "../solution/types";
import { SETTINGS_SCHEMA } from "../settings";
import { upgrade } from "../storage/local";
import { resolveStudyHref, seatLabel } from "../storage/mistakes";
import { hasSeatCell } from "../storage/stats";
import type { Attempt } from "../storage/types";
import { loadManifestById, loadNodeById } from "./helpers";

const ID = "cash2max-100bb";
const m = loadManifestById(ID);

/** combo-weighted % of the hands taking the actions picked by `pick` at node `id` */
function share(id: number, pick: (kind: ActionKind) => boolean): number {
  const sol = loadNodeById(ID, m, id);
  const acts = m.nodes[id].actions.map((a, i) => (pick(a.kind) ? i : -1)).filter((i) => i >= 0);
  const r = new Float32Array(NUM_CLASSES);
  for (let h = 0; h < NUM_CLASSES; h++) for (const a of acts) r[h] += sol.freq[a * NUM_CLASSES + h];
  return rangePercent(r);
}

describe("the shipped heads-up solution", () => {
  it("is a table of its own in the catalog; the 6-seat one stays the default", () => {
    expect(TABLES).toEqual([2, 6, 9]);
    expect(depthsFor(2)).toEqual([20, 40, 60, 100, 200]);
    expect(tableOf(2)).toBe(2);
    expect(playersOf(ID)).toBe(2);
    expect(solutionIdWithRake(100, NO_RAKE_KEY, 2)).toBe(ID);
    expect(solutionIdWithRake(40, NO_RAKE_KEY, 2)).toBe("cash2max-40bb");
    expect(solutionIdWithRake(130, NO_RAKE_KEY, 2)).toBe(ID);
    expect(DEFAULT_SOLUTION).toBe("cash6max-100bb");
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, players: 2 })?.players).toBe(2);
  });

  it("has the small blind as the button, opening 2.5bb, and was solved with the heads-up realisation", () => {
    expect(m.players).toEqual(seatNames(2));
    expect(m.players).toEqual(["SB", "BB"]);
    expect(buttonSeat(2)).toBe(0);
    expect(m.stack).toBe(100);
    const root = resolvePreflopKey(m, ROOT_KEY)!;
    expect(m.nodes[root].actor).toBe(0);
    expect(spotType(m, root)).toBe("rfi");
    expect(m.nodes[root].actions.map((a) => [a.kind, a.to])).toEqual([
      [ActionKind.Fold, 0],
      [ActionKind.Call, 1],
      [ActionKind.Raise, 2.5],
    ]);
    // the owner's decision (REFACTOR_PLAN 3-6): the realisation fitted to solved flops, not the hand-made 6-seat one
    expect(m.info.real).toEqual({ ipMean: -0.189, ipSlope: 1.29, oopMean: -0.274, oopSlope: 0.3, sprScale: 3.5 });
  });

  it("lets the small blind fold its worst hands (the hand-made model folded 1.8 %), and the big blind defend", () => {
    const root = resolvePreflopKey(m, ROOT_KEY)!;
    const fold = share(root, (k) => k === ActionKind.Fold);
    expect(fold).toBeGreaterThan(8);
    expect(fold).toBeLessThan(25);
    const vsOpen = resolvePreflopKey(m, "R2.5")!;
    expect(m.nodes[vsOpen].actor).toBe(1);
    const bbFold = share(vsOpen, (k) => k === ActionKind.Fold);
    expect(bbFold).toBeGreaterThan(15);
    expect(bbFold).toBeLessThan(40);
  });

  it("has the other depths with the same model and the same open; AA always plays and 32o folds, short stacks can jam", () => {
    for (const depth of [20, 40, 60, 200]) {
      const id = `cash2max-${depth}bb`;
      const d = loadManifestById(id);
      expect(d.players, id).toEqual(["SB", "BB"]);
      expect(d.stack, id).toBe(depth);
      expect(d.info.real, id).toEqual(m.info.real);
      const root = resolvePreflopKey(d, ROOT_KEY)!;
      const acts = d.nodes[root].actions;
      expect(acts.find((a) => a.kind === ActionKind.Raise)?.to, id).toBe(2.5);
      // an open jam only at 20bb and below (docs/07 §7, the 6-seat rule)
      expect(acts.some((a) => a.kind === ActionKind.AllIn), id).toBe(depth <= 20);
      const sol = loadNodeById(id, d, root);
      const fold = acts.findIndex((a) => a.kind === ActionKind.Fold);
      const cls = (name: string) => [...Array(NUM_CLASSES).keys()].find((c) => classInfo(c).name === name)!;
      expect(sol.freq[fold * NUM_CLASSES + cls("AA")], `${id} AA`).toBeLessThan(0.01);
      expect(sol.freq[fold * NUM_CLASSES + cls("32o")], `${id} 32o`).toBeGreaterThan(0.99);
    }
  });

  it("joins no post-flop scenario: those are 6-seat lines", () => {
    let flops = 0;
    for (const node of m.nodes)
      node.actions.forEach((a, i) => {
        if (a.child >= 0 || a.term !== Terminal.Flop) return;
        flops++;
        expect(linkedScenario(m, node.id, i, PF_INDEX.scenarios), preflopKey(m, node.id)).toBeNull();
      });
    expect(flops).toBeGreaterThan(3);
  });
});

describe("a record of the heads-up table", () => {
  const rec: Attempt = {
    id: 1,
    ts: 1_800_000_000_000,
    sessionId: "s",
    mode: "spot",
    solution: ID,
    nodeId: 0,
    pos: ROOT_KEY,
    build: "b",
    hand: 0,
    seat: 0,
    spot: "rfi",
    chosen: 0,
    best: 2,
    grade: "mistake",
    evLoss: 0.5,
    score: 0,
    ms: 1000,
    rng: false,
    timeout: false,
    hint: false,
  };

  it("is named at its own table and has no cell of the 6-seat map", () => {
    expect(seatLabel(rec)).toBe("SB");
    expect(seatLabel({ ...rec, seat: 1 })).toBe("BB");
    expect(hasSeatCell(rec)).toBe(false);
  });

  it("links to its position at its own table", async () => {
    const src = { manifest: async (id: string) => (id === ID ? m : loadManifestById(id)), flops: [], flop: () => Promise.reject(new Error("none")) };
    expect(await resolveStudyHref(rec, src)).toBe(`/study/#d=100&t=2&p=${ROOT_KEY}&h=0`);
  });
});
