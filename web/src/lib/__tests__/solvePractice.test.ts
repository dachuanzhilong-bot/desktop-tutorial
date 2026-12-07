/**
 * Practising on a solve saved on the Solve screen (REFACTOR_PLAN 5-10, docs/17 G12): the saved file as the drill's one
 * scenario and flop, the records it makes (`post:solve:<id>`) and their Study link. The solve is made here the way
 * the Solve screen makes it: the real worker and WebAssembly solver, a river spot (the root is on the river, not the
 * flop).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { startWorker } from "./workerHelper";
import { buildConfig, DEFAULT_SOLVE, solverRanges } from "../solve/config";
import { parseRange } from "../ranges/range";
import { COMBOS, parseBoard } from "../postflop/combos";
import type { PfFlop } from "../postflop/decode";
import { createPostflopDrill } from "../postflop/drillAdapter";
import type { PostflopOutcome } from "../postflop/drillAdapter";
import { solveSource } from "../postflop/solveSource";
import type { PostConfig } from "../postflop/types";
import type { Answered } from "../practice/drill";
import type { Question } from "../practice/engine";
import { currentFlopIndex, currentPostflopNode, parsePostSolution, parseSolveSolution, solveScenario } from "../practice/position";
import { SEATS } from "../solution/tree";
import { MemoryRepo } from "../storage/memory";
import { handLabel, resolveStudyHref } from "../storage/mistakes";
import type { StudySources } from "../storage/mistakes";
import type { Attempt, SavedSolve } from "../storage/types";
import { PF_INDEX } from "../postflop/loader";
import { mulberry32 } from "../util/rng";

const NOW = 1_800_000_000_000;
const board = parseBoard("Ks 7d 2c 9h 3s");
let saved: SavedSolve;

beforeAll(async () => {
  const call = startWorker();
  await call({ type: "init" });
  const cfg = { ...DEFAULT_SOLVE, pot: 10, stack: 30, bets: [[0.5], [0.66], [0.5, 1]] as [number[], number[], number[]], raiseSizes: [false, false, false] as [boolean, boolean, boolean] };
  const [r0, r1] = solverRanges([parseRange("QQ,JJ,TT,AQs,AJs,KQs,KJs,QJs,JTs").range, parseRange("AA,KK,77,22,A5s,A4s,A3s,98s,87s,76s,65s").range], board);
  const { handle } = await call({ type: "create", cfg: buildConfig(cfg), board, r0, r1 });
  await call({ type: "run", handle, iterations: 200, chunk: 50 });
  const exp = await call({ type: "export", handle, minReach: 0.004 });
  await call({ type: "destroy", handle });
  saved = { id: "s1abc", ts: NOW, title: "river test", board, cfg, oopName: "BB", ipName: "BTN", oopText: "", ipText: "", exploit: 1, iterations: 200, bytes: exp.bytes, nodes: exp.map.length };
}, 60_000);

const CONFIG: PostConfig = { kind: "spot", scenario: "", hero: null, streets: [0, 1, 2], rng: false, timer: 0, flop: 0 };
const drillOn = (s: SavedSolve, config: Partial<PostConfig>, seed: number, repo = new MemoryRepo()) => {
  const src = solveSource(s);
  return createPostflopDrill({ config: { ...CONFIG, scenario: src.scenario.id, ...config }, repo, rnd: mulberry32(seed), now: () => NOW, index: src.index, flop: src.flop });
};
/** the action with the highest EV for the hand */
const bestOf = (q: Question) => q.stats.reduce((b, s, i, all) => (s.ev > all[b].ev ? i : b), 0);
const settle = (o: PostflopOutcome): Answered<PostflopOutcome> => ({ ...o, score: o.j.score, ms: 1500, timeout: false, hint: false });
/** records written by the drill (the writes are not awaited by the drill) */
async function written(repo: MemoryRepo, n: number): Promise<Attempt[]> {
  for (let i = 0; i < 50; i++) {
    const all = await repo.allAttempts();
    if (all.length >= n) return all;
    await new Promise((r) => setTimeout(r, 5));
  }
  return repo.allAttempts();
}

describe("the solution of a saved solve's records", () => {
  it("is post:solve:<id>: read back by parseSolveSolution, not taken for a shipped scenario", () => {
    expect(solveScenario("s1abc")).toBe("solve:s1abc");
    expect(parseSolveSolution(`post:${solveScenario("s1abc")}`)).toEqual({ id: "s1abc" });
    expect(parsePostSolution("post:solve:s1abc")).toBeNull();
    // a shipped scenario is not a saved solve, and the other way round
    expect(parseSolveSolution("post:srp-btn-bb")).toBeNull();
    expect(parsePostSolution("post:srp-btn-bb")).toEqual({ scenario: "srp-btn-bb" });
    for (const bad of ["solve:s1", "post:solve:", "post:solve:a:b", "cash6max-100bb", ""]) expect(parseSolveSolution(bad)).toBeNull();
    // and no flop of the shipped index is looked up for it
    expect(currentFlopIndex(PF_INDEX.flops, { solution: "post:solve:s1abc", pos: `${PF_INDEX.flops[0]}@root` })).toBeNull();
  });
});

describe("a saved solve as the drill's source", () => {
  it("one scenario (the seat names of the Solve screen) and one flop: the saved file, decoded once", async () => {
    const src = solveSource(saved);
    const ix = await src.index();
    expect(ix.scenarios).toEqual([{ id: "solve:s1abc", oop: "BB", ip: "BTN" }]);
    expect(ix.flops).toEqual(["Ks7d2c9h3s"]);
    const f = await src.flop("solve:s1abc", 0);
    expect(f.board).toEqual(board);
    expect(await src.flop("solve:s1abc", 0)).toBe(f);
    await expect(src.flop("solve:s1abc", 1)).rejects.toThrow();
    await expect(src.flop("srp-btn-bb", 0)).rejects.toThrow();
  });

  it("spot drill: a decision of the solve; the record is post:solve:<id> at a position of that solve", async () => {
    const repo = new MemoryRepo();
    const flop: PfFlop = await solveSource(saved).flop("solve:s1abc", 0);
    let n = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const d = drillOn(saved, {}, seed, repo);
      const r = (await d.start())!;
      expect(r).not.toBeNull();
      expect(r.q).not.toBeNull();
      const node = r.flop.nodes[r.q!.nodeId];
      expect(node.type).toBe("decision");
      expect(node.street).toBe(2);
      expect(node.data!.hands).toContain(r.combo);
      const a = d.answer(r, bestOf(r.q!));
      d.record(r, settle(a));
      n++;
    }
    const all = await written(repo, n);
    expect(all).toHaveLength(n);
    for (const rec of all) {
      expect(rec.solution).toBe("post:solve:s1abc");
      expect(rec.spot).toBe("postRiver");
      expect(rec.mode).toBe("postSpot");
      // the seat of the player who acts, by the names given on the Solve screen
      expect(rec.seat).toBe(SEATS.indexOf(flop.nodes[rec.nodeId].actor === 0 ? "BB" : "BTN"));
      // the position names a node of the solve, the one asked
      expect(currentPostflopNode(flop, rec)).toBe(rec.nodeId);
      expect(rec.build).toBeUndefined();
    }
    // spaced repetition by the same position
    const srs = await repo.allSrs();
    expect(srs.length).toBeGreaterThan(0);
    expect(srs.every((it) => it.solution === "post:solve:s1abc")).toBe(true);
  });

  it("play-through from a river root: the hero's hand from the range of the hero's first decision there", async () => {
    for (const hero of [0, 1] as const) {
      for (let seed = 1; seed <= 4; seed++) {
        const d = drillOn(saved, { kind: "through", hero }, seed);
        const r = (await d.start())!;
        expect(r).not.toBeNull();
        expect(r.hero).toBe(hero);
        const first = r.flop.nodes.find((x) => x.type === "decision" && x.actor === hero && x.data)!;
        expect(first.street).toBe(2);
        expect(first.data!.hands).toContain(r.combo);
        const c = COMBOS[r.combo];
        expect(board).not.toContain(c.c1);
        expect(board).not.toContain(c.c2);
        // the hand either asks the hero or has ended before the hero acts (IP after a bet is still asked)
        if (r.q) expect(r.flop.nodes[r.q.nodeId].actor).toBe(hero);
        else expect(r.ended).not.toBeNull();
      }
    }
  });
});

describe("the notebook link of a saved solve's record", () => {
  const sources = (solve?: StudySources["solve"]): StudySources => ({
    manifest: async () => {
      throw new Error("no pre-flop data needed");
    },
    flops: PF_INDEX.flops,
    flop: async () => {
      throw new Error("no shipped flop needed");
    },
    ...(solve ? { solve } : {}),
  });

  it("opens the solve at the record's position while the solve is there", async () => {
    const repo = new MemoryRepo();
    const d = drillOn(saved, {}, 3, repo);
    const r = (await d.start())!;
    d.record(r, settle(d.answer(r, bestOf(r.q!))));
    const [rec] = await written(repo, 1);
    const flop = await solveSource(saved).flop("solve:s1abc", 0);
    expect(await resolveStudyHref(rec, sources(async (id) => (id === "s1abc" ? flop : undefined)))).toBe(`/study/postflop/#solve=s1abc&p=${rec.pos}`);
    // deleted, or no way to read solves: no link
    expect(await resolveStudyHref(rec, sources(async () => undefined))).toBeNull();
    expect(await resolveStudyHref(rec, sources())).toBeNull();
    // a position the solve does not have
    expect(await resolveStudyHref({ ...rec, pos: `${rec.pos.split("@")[0]}@Z9-Z9` }, sources(async () => flop))).toBeNull();
    // the hand is a combo, shown by its cards
    expect(handLabel(rec)).toMatch(/^[2-9TJQKA][cdhs][2-9TJQKA][cdhs]$/);
  });
});
