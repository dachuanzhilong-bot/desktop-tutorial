/** the 9-seat table (REFACTOR_PLAN 3-6): the same five depths as 6 seats (20-200bb) without rake, shipped next to the 6-seat ones */
import { describe, expect, it } from "vitest";
import { NUM_CLASSES } from "../poker/hands";
import { linkedScenario } from "../postflop/link";
import { PF_INDEX } from "../postflop/loader";
import { rangePercent } from "../ranges/range";
import { DEFAULT_SOLUTION, DEPTHS, depthsFor, playersOf, solutionIdWithRake, TABLES, tableOf } from "../solution/catalog";
import { preflopKey, resolvePreflopKey, ROOT_KEY } from "../solution/positionKey";
import { NO_RAKE_KEY } from "../solution/rake";
import { seatNames } from "../solution/seats";
import { spotType } from "../solution/tree";
import { ActionKind, Terminal } from "../solution/types";
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA } from "../settings";
import { upgrade } from "../storage/local";
import { resolveStudyHref, seatLabel } from "../storage/mistakes";
import { hasSeatCell, heatmap } from "../storage/stats";
import { buildStats } from "../storage/statsCache";
import type { Attempt } from "../storage/types";
import { loadManifestById, loadNodeById } from "./helpers";

const ID = "cash9max-100bb";
const m = loadManifestById(ID);

/** % of hands each of `seats` seats opens (raise or jam) first in, everyone before having folded, from seat 0 on */
function openShares(id: string, seats: number): number[] {
  const man = loadManifestById(id);
  return Array.from({ length: seats }, (_, seat) => {
    const node = resolvePreflopKey(man, seat ? Array(seat).fill("F").join("-") : ROOT_KEY)!;
    expect(man.nodes[node].actor, id).toBe(seat);
    const sol = loadNodeById(id, man, node);
    const r = new Float32Array(NUM_CLASSES);
    man.nodes[node].actions.forEach((a, i) => {
      if (a.kind === ActionKind.Raise || a.kind === ActionKind.AllIn) for (let h = 0; h < NUM_CLASSES; h++) r[h] += sol.freq[i * NUM_CLASSES + h];
    });
    return rangePercent(r);
  });
}

describe("the shipped 9-seat solution", () => {
  it("is a table of its own in the catalog; the 6-seat one stays the default", () => {
    expect(TABLES).toEqual([2, 6, 9]);
    expect(depthsFor(9)).toEqual([20, 40, 60, 100, 200]);
    expect(tableOf(9)).toBe(9);
    expect(playersOf(ID)).toBe(9);
    expect(solutionIdWithRake(100, NO_RAKE_KEY, 9)).toBe(ID);
    expect(solutionIdWithRake(40, NO_RAKE_KEY, 9)).toBe("cash9max-40bb");
    // a depth the table does not have: the nearest one
    expect(solutionIdWithRake(130, NO_RAKE_KEY, 9)).toBe(ID);
    expect(DEPTHS).toEqual([20, 40, 60, 100, 200]);
    expect(DEFAULT_SOLUTION).toBe("cash6max-100bb");
    expect(DEFAULT_SETTINGS.players).toBe(6);
    // a stored choice of it is kept
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, players: 9 })?.players).toBe(9);
  });

  it("has the seats of the 9-seat rule, and its opens widen seat by seat", () => {
    expect(m.players).toEqual(seatNames(9));
    expect(m.players).toEqual(["UTG", "UTG+1", "UTG+2", "LJ", "HJ", "CO", "BTN", "SB", "BB"]);
    expect(m.stack).toBe(100);
    // the first-in decisions of UTG ... BTN: everyone before has folded
    const opens: number[] = [];
    let key = ROOT_KEY;
    for (let seat = 0; seat <= 6; seat++) {
      const id = resolvePreflopKey(m, key)!;
      expect(m.nodes[id].actor).toBe(seat);
      expect(spotType(m, id)).toBe("rfi");
      const sol = loadNodeById(ID, m, id);
      const raise = m.nodes[id].actions.map((a, i) => (a.kind === ActionKind.Raise || a.kind === ActionKind.AllIn ? i : -1)).filter((i) => i >= 0);
      const r = new Float32Array(NUM_CLASSES);
      for (let h = 0; h < NUM_CLASSES; h++) for (const a of raise) r[h] += sol.freq[a * NUM_CLASSES + h];
      opens.push(rangePercent(r));
      key = key === ROOT_KEY ? "F" : `${key}-F`;
    }
    for (let i = 1; i < opens.length; i++) expect(opens[i], `${m.players[i]} opens wider than ${m.players[i - 1]}`).toBeGreaterThan(opens[i - 1]);
    // a 9-seat UTG is tighter than the 6-seat one (about 13 %), the button about as wide as at 6 seats
    expect(opens[0]).toBeGreaterThan(5);
    expect(opens[0]).toBeLessThan(12);
    expect(opens[6]).toBeGreaterThan(35);
    expect(opens[6]).toBeLessThan(55);
  });

  it("has the other depths with the same model; once the first three seats fold it is the 6-seat table", () => {
    for (const depth of [20, 40, 60, 200]) {
      const id = `cash9max-${depth}bb`;
      const d = loadManifestById(id);
      expect(d.players, id).toEqual(seatNames(9));
      expect(d.stack, id).toBe(depth);
      expect(d.info.real, id).toEqual(m.info.real);
      const opens = openShares(id, 7);
      // the front seats are tighter than the 6-seat UTG (= LJ), and the button is the widest
      for (const front of opens.slice(0, 3)) expect(front, id).toBeLessThan(opens[3]);
      expect(Math.max(...opens), id).toBe(opens[6]);
      // LJ ... BTN open what UTG ... BTN open at the 6-seat table: the game left after three folds is the same one
      openShares(`cash6max-${depth}bb`, 4).forEach((six, i) => expect(Math.abs(opens[3 + i] - six), `${id} ${d.players[3 + i]}: ${opens[3 + i]} against ${six}`).toBeLessThan(1.5));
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
    expect(flops).toBeGreaterThan(100);
  });
});

describe("a record of the 9-seat table", () => {
  const rec = (over: Partial<Attempt>): Attempt => ({
    id: 1,
    ts: 1_800_000_000_000,
    sessionId: "s",
    mode: "spot",
    solution: ID,
    nodeId: 1,
    pos: "F",
    build: "b",
    hand: 0,
    seat: 1,
    spot: "rfi",
    chosen: 0,
    best: 1,
    grade: "mistake",
    evLoss: 0.5,
    score: 0,
    ms: 1000,
    rng: false,
    timeout: false,
    hint: false,
    ...over,
  });
  const nine = rec({});
  const six = rec({ id: 2, solution: "cash6max-100bb", seat: 1, evLoss: 0.25 });

  it("is named at its own table", () => {
    expect(seatLabel(nine)).toBe("UTG+1");
    expect(seatLabel(six)).toBe("HJ");
    expect(seatLabel(rec({ solution: "post:srp-btn-bb", seat: 3 }))).toBe("BTN");
  });

  it("has no cell of the seat × spot map (those are the 6-seat seats), and counts in every total", () => {
    expect(hasSeatCell(nine)).toBe(false);
    expect(hasSeatCell(six)).toBe(true);
    expect(heatmap([nine, six]).map((c) => [c.seat, c.spot, c.n])).toEqual([[1, "rfi", 1]]);
    const c = buildStats([nine, six]);
    expect(c.cells.map((x) => [x.seat, x.spot, x.acc.n])).toEqual([[1, "rfi", 1]]);
    expect(c.total.n).toBe(2);
    expect(c.total.loss).toBeCloseTo(0.75, 9);
    expect(c.mistakes.map((a) => a.solution).sort()).toEqual(["cash6max-100bb", ID]);
  });

  it("links to its position at its own table", async () => {
    const src = { manifest: async (id: string) => (id === ID ? m : loadManifestById(id)), flops: [], flop: () => Promise.reject(new Error("none")) };
    expect(await resolveStudyHref(nine, src)).toBe("/study/#d=100&t=9&p=F&h=0");
    expect(await resolveStudyHref(six, src)).toBe("/study/#d=100&p=F&h=0");
  });
});
