/**
 * The post-flop drill (REFACTOR_PLAN 2-3). The references are the post-flop screen's code before the step
 * (components/postflop/PostSession.tsx and lib/postflop/practice.ts up to step 2-2), restated here where it is needed:
 *   question  buildPostQuestion put this combo's numbers into a one-hand NodeSolution (`barSol`, Float32Arrays) for
 *             the frequency bars and the explanation; the question now carries them itself
 *   keys      F / C / R / A: the first edge of that kind (fold / check-call / bet-raise / all-in); 1..9: that edge
 *   time out  the fold, else the check (or call), else the first action
 *   answer    judge(q, i); the next node is the edge's code when it is a node; a play-through names how the action
 *             ends the hand (fold / showdown / all-in / pruned), a spot drill never does
 *   dealing   `start` (spot: a node of the asked streets, the line replayed from the flop; play-through: a combo from
 *             the hero's first range, the opponent and the cards played until the hero acts) and `next` (play-through:
 *             the same hand goes on from the node the answer leads to, the board so far not redealt)
 *   table     the `view` memo: the node shown, each player's last move, the chips on the street, who folded, the pot
 *   saving    recordAnswer with the score after the hint penalty, the time, the timeout and hint flags; session "p-…"
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeFlop, PfFlop } from "../postflop/decode";
import { createPostflopDrill, postTableView } from "../postflop/drillAdapter";
import type { PostflopOutcome, PostflopRound } from "../postflop/drillAdapter";
import { PF_INDEX } from "../postflop/loader";
import { COMBOS, classOfCards } from "../postflop/combos";
import { advance, buildPostQuestion, pathSteps, pickCombo, pickSpotNode, spotCandidates } from "../postflop/practice";
import type { PStep } from "../postflop/practice";
import { contextAt, labelEdge, pastStreets } from "../postflop/replay";
import type { EdgeLabel } from "../postflop/replay";
import type { PostConfig } from "../postflop/types";
import type { Answered, DrillPhase } from "../practice/drill";
import { buildQuestion, judge } from "../practice/engine";
import { postflopRef } from "../practice/position";
import { updateSrs } from "../practice/srs";
import { groupQuestion } from "../practice/sizeGroups";
import type { Question } from "../practice/engine";
import { classByName, NUM_CLASSES } from "../poker/hands";
import { MemoryRepo } from "../storage/memory";
import { mulberry32, weightedPick } from "../util/rng";
import { loadManifest, loadNode, loadV2Flop, walk } from "./helpers";

const DIR = path.resolve(__dirname, "../../../public/postflop");
const cache = new Map<string, PfFlop>();
const load = (scenario: string, flop: number): PfFlop => {
  const k = `${scenario}/${flop}`;
  if (!cache.has(k)) cache.set(k, { ...decodeFlop(new Uint8Array(gunzipSync(readFileSync(path.join(DIR, scenario, `${flop}.bin.gz`))))), build: `b-${k}` });
  return cache.get(k)!;
};
// the shipped data are v3 (no river node: the river is solved on the device), so no edge of them ends at a showdown; the v2 fixture keeps those ends covered
const FLOPS = [load("srp-btn-bb", 3), load("3bp-btn-bb", 0), load("srp-co-bb", 1), loadV2Flop("srp-btn-bb", 3)];
const NOW = 1_800_000_000_000;
const CONFIG: PostConfig = { kind: "spot", scenario: "srp-btn-bb", hero: null, streets: [0, 1, 2], rng: false, timer: 0, flop: null };
const drill = (config: Partial<PostConfig> = {}, seed = 1, repo = new MemoryRepo()) =>
  createPostflopDrill({ config: { ...CONFIG, ...config }, repo, rnd: mulberry32(seed), now: () => NOW, index: async () => PF_INDEX, flop: async (s, f) => load(s, f) });
const settle = (o: PostflopOutcome, extra: Partial<Answered<PostflopOutcome>> = {}): Answered<PostflopOutcome> => ({ ...o, score: o.j.score, ms: 1500, timeout: false, hint: false, ...extra });
/** a round asking `nodeId` of `flop` with the first combo of its range */
const roundAt = (flop: PfFlop, nodeId: number, combo = flop.nodes[nodeId].data!.hands[0]): PostflopRound => ({ flop, flopIdx: 0, hero: flop.nodes[nodeId].actor as 0 | 1, combo, steps: pathSteps(flop, nodeId), q: buildPostQuestion(flop, nodeId, combo, mulberry32(9), false), ended: null, lastNode: nodeId });
const decisions = (flop: PfFlop) => flop.nodes.filter((n) => n.type === "decision" && n.data);

/** the keyboard code of PostSession.tsx before step 2-3 */
function oldKey(edges: { kind: number }[], k: string): number {
  let idx = -1;
  if (k === "f") idx = edges.findIndex((x) => x.kind === 0);
  else if (k === "c") idx = edges.findIndex((x) => x.kind === 1);
  else if (k === "r") idx = edges.findIndex((x) => x.kind === 2);
  else if (k === "a") idx = edges.findIndex((x) => x.kind === 3);
  else if (/^[1-9]$/.test(k)) idx = Number(k) - 1 < edges.length ? Number(k) - 1 : -1;
  return idx;
}

/** PostSession.tsx before step 2-3: `start` (with the flop index and the flops at hand, no spaced-repetition items) */
function oldStart(config: PostConfig, rnd: () => number) {
  for (let tries = 0; tries < 10; tries++) {
    const flopIdx = config.flop ?? Math.floor(rnd() * PF_INDEX.flops.length);
    const flop = load(config.scenario, flopIdx);
    const hero = (config.hero ?? (rnd() < 0.5 ? 0 : 1)) as 0 | 1;
    if (config.kind === "spot") {
      const nodes = spotCandidates(flop, { hero: config.hero === null ? null : hero, streets: config.streets });
      if (!nodes.length) continue;
      const nodeId = pickSpotNode(flop, nodes, 0.5, rnd);
      const node = flop.nodes[nodeId];
      const combo = pickCombo(node, rnd, () => undefined, NOW);
      const q = buildPostQuestion(flop, nodeId, combo, rnd, config.rng);
      return { flop, flopIdx, hero: node.actor as 0 | 1, combo, steps: pathSteps(flop, nodeId), q, ended: null, lastNode: nodeId };
    }
    const first = flop.nodes.find((n) => n.type === "decision" && n.actor === hero && n.street === 0 && n.data)!;
    const board = flop.board;
    const hands = first.data!.hands;
    const w = new Float64Array(hands.length);
    for (let j = 0; j < hands.length; j++) {
      const c = COMBOS[hands[j]];
      const okClass = config.heroClass === undefined || classOfCards(c.c1, c.c2) === config.heroClass;
      w[j] = okClass && !board.includes(c.c1) && !board.includes(c.c2) ? first.data!.weight[j] : 0;
    }
    const jPick = w.some((x) => x > 0) ? weightedPick(w, rnd) : weightedPick(first.data!.weight, rnd);
    const combo = hands[jPick];
    const used = [...board, COMBOS[combo].c1, COMBOS[combo].c2];
    const out = advance(flop, 0, hero, used, combo, rnd);
    const q = out.heroNode !== null ? buildPostQuestion(flop, out.heroNode, combo, rnd, config.rng) : null;
    return { flop, flopIdx, hero, combo, steps: out.steps, q, ended: out.ended, lastNode: out.lastNode };
  }
  return null;
}

/** PostSession.tsx before step 2-3: the play-through branch of `next` */
function oldNext(round: PostflopRound, nextNode: number, rnd: () => number, rng: boolean) {
  const heroCards = [COMBOS[round.combo].c1, COMBOS[round.combo].c2];
  const ctx = contextAt(round.flop, nextNode);
  const out = advance(round.flop, nextNode, round.hero, [...ctx.board, ...heroCards], round.combo, rnd);
  const q = out.heroNode !== null ? buildPostQuestion(round.flop, out.heroNode, round.combo, rnd, rng) : null;
  return { ...round, steps: out.steps, q, ended: out.ended, lastNode: out.lastNode };
}

/** PostSession.tsx before step 2-3: the `view` memo and the stacks (`edgeText` left out: the labels themselves) */
function oldView(round: PostflopRound, shown: number, phase: DrillPhase, chosenEdge: number | null) {
  const { flop } = round;
  const heroNode = round.q?.nodeId ?? round.lastNode;
  let nodeId = 0;
  if (shown > 0) {
    const s = round.steps[shown - 1];
    nodeId = s.toNode >= 0 ? s.toNode : s.nodeId;
  }
  if (phase === "asking" || phase === "answered") nodeId = heroNode;
  const ctx = contextAt(flop, nodeId);
  const node = flop.nodes[nodeId];
  const last: (EdgeLabel | null)[] = [null, null];
  let streetBets: [number, number] = ctx.streetInv;
  let foldedP: number | null = null;
  for (let i = 0; i < Math.min(shown, round.steps.length); i++) {
    const s = round.steps[i];
    if (s.card !== null) {
      last[0] = null;
      last[1] = null;
    } else if (s.label) {
      last[s.actor] = s.label;
      if (s.label.key === "fold") foldedP = s.actor;
    }
  }
  if (shown > 0 && round.steps[shown - 1].toNode < 0 && round.steps[shown - 1].label) {
    const s = round.steps[shown - 1];
    const bump = streetBets.slice() as [number, number];
    const n = flop.nodes[s.nodeId];
    const e = n.edges[s.edgeIndex];
    if (e.kind !== 0) bump[s.actor] = e.amount;
    streetBets = bump;
  }
  if (phase === "answered" && chosenEdge !== null && round.q) {
    const n = flop.nodes[round.q.nodeId];
    const e = n.edges[chosenEdge];
    last[n.actor] = labelEdge(flop, n.id, chosenEdge);
    if (e.kind === 0) foldedP = n.actor;
    else {
      const bump = streetBets.slice() as [number, number];
      bump[n.actor] = e.amount;
      streetBets = bump;
    }
  }
  const extra = streetBets[0] - ctx.streetInv[0] + (streetBets[1] - ctx.streetInv[1]);
  const stacks: [number, number] = [round.flop.stack - node.inv[0] - streetBets[0] + ctx.streetInv[0], round.flop.stack - node.inv[1] - streetBets[1] + ctx.streetInv[1]];
  return { ctx, node, last, streetBets, foldedP, pot: ctx.pot + extra, nodeId, stacks };
}

describe("post-flop question: this combo's numbers", () => {
  it("are what the one-hand solution of the bars held (frequency and EV in single precision, weight, equity, no EQR)", () => {
    let checked = 0;
    for (const flop of FLOPS) {
      for (const node of flop.nodes) {
        const d = node.data;
        if (node.type !== "decision" || !d) continue;
        for (let j = 0; j < d.n; j += 37) {
          const q = buildPostQuestion(flop, node.id, d.hands[j], mulberry32(j), false);
          // the old barSol: Float32Array(na * 169) with this combo at class index 0
          const na = node.edges.length;
          const freq = new Float32Array(na);
          const ev = new Float32Array(na);
          for (let a = 0; a < na; a++) {
            freq[a] = d.freq[a * d.n + j];
            ev[a] = d.best[j] - d.loss[a * d.n + j];
          }
          expect(q.stats.map((s) => Math.fround(s.freq))).toEqual([...freq]);
          expect(q.stats.map((s) => Math.fround(s.ev))).toEqual([...ev]);
          // grading keeps the double-precision EV (as before)
          q.stats.forEach((s, a) => expect(s.ev).toBe(d.best[j] - d.loss[a * d.n + j]));
          expect(q.weight).toBe(new Float32Array([d.weight[j]])[0]);
          expect(q.equity).toBe(new Float32Array([d.eq[j]])[0]);
          expect(q.eqr).toBeNull();
          expect(q.sol.eqr).toBeNull(); // the chart never had one either: the EQR line stays hidden post-flop
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
  });
});

describe("pre-flop question: this hand's numbers", () => {
  it("are the solution's at the hand class (what the panel read from `sol` before)", () => {
    const m = loadManifest();
    for (const nodeId of [walk(m, ""), walk(m, "FFR"), walk(m, "R")]) {
      const sol = loadNode(m, nodeId);
      for (let h = 0; h < NUM_CLASSES; h += 7) {
        const q = buildQuestion(m, nodeId, sol, h, mulberry32(h), false);
        expect(q.weight).toBe(sol.weight[h]);
        expect(q.equity).toBe(sol.equity[h]);
        expect(q.eqr).toBe(sol.eqr ? sol.eqr[h] : null);
        q.stats.forEach((s, a) => {
          expect(s.freq).toBe(sol.freq[a * NUM_CLASSES + h]);
          expect(s.ev).toBe(sol.ev[a * NUM_CLASSES + h]);
          // single precision already: the panel's Math.fround changes nothing pre-flop
          expect(Math.fround(s.ev)).toBe(s.ev);
          expect(Math.fround(s.freq)).toBe(s.freq);
        });
      }
    }
  });
});

describe("post-flop drill: keys and the time limit", () => {
  it("the shortcuts of every decision are the ones the screen had", () => {
    const d = drill();
    const keys = ["f", "c", "r", "a", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "x", "enter"];
    for (const flop of FLOPS)
      for (const node of decisions(flop)) {
        const map = d.shortcuts({ flop, q: { nodeId: node.id } } as PostflopRound);
        for (const k of keys) expect(Object.hasOwn(map, k) ? map[k] : -1, `node ${node.id} key ${k}`).toBe(oldKey(node.edges, k));
      }
  });

  it("no question, no keys", () => {
    expect(drill().shortcuts({ flop: FLOPS[0], q: null } as PostflopRound)).toEqual({});
  });

  it("the time limit folds, else checks, else takes the first action", () => {
    const d = drill();
    const seen = { fold: 0, check: 0 };
    for (const flop of FLOPS)
      for (const node of decisions(flop)) {
        const fold = node.edges.findIndex((e) => e.kind === 0);
        const chk = node.edges.findIndex((e) => e.kind === 1);
        if (fold >= 0) seen.fold++;
        else seen.check++;
        expect(d.timeout({ flop, q: { nodeId: node.id } } as PostflopRound)).toBe(fold >= 0 ? fold : chk >= 0 ? chk : 0);
      }
    expect(seen.fold).toBeGreaterThan(0);
    expect(seen.check).toBeGreaterThan(0);
    // the data always offers a fold or a check: the last resort on a made-up decision (bet sizes only)
    const odd = { flop: { nodes: [{ edges: [{ kind: 2 }, { kind: 3 }, { kind: 1 }] }, { edges: [{ kind: 2 }, { kind: 3 }] }, { edges: [{ kind: 1 }, { kind: 0 }] }] } } as unknown as PostflopRound;
    expect(d.timeout({ ...odd, q: { nodeId: 0 } as Question })).toBe(2);
    expect(d.timeout({ ...odd, q: { nodeId: 1 } as Question })).toBe(0);
    expect(d.timeout({ ...odd, q: { nodeId: 2 } as Question })).toBe(1);
  });
});

describe("post-flop drill: answers", () => {
  const endKey = (code: number) => (code === -1 ? "pf.end.fold" : code === -3 ? "pf.end.showdown" : code === -4 ? "pf.end.allin" : code === -2 ? "pf.end.pruned" : null);

  it("an answer is judged and leads where the edge goes; only a play-through names how the hand ends", () => {
    const spot = drill();
    const through = drill({ kind: "through" });
    const ends = new Set<string | null>();
    for (const flop of FLOPS)
      for (const node of decisions(flop).filter((_, i) => i % 5 === 0)) {
        const r = roundAt(flop, node.id);
        node.edges.forEach((e, i) => {
          const o = spot.answer(r, i);
          expect(o.j).toEqual(judge(r.q!, i));
          expect(o.nextNode).toBe(e.code >= 0 ? e.code : null);
          expect(o.endKey).toBeNull();
          const t = through.answer(r, i);
          expect(t.j).toEqual(o.j);
          expect(t.nextNode).toBe(o.nextNode);
          expect(t.endKey).toBe(endKey(e.code));
          ends.add(t.endKey);
        });
      }
    expect(ends).toContain("pf.end.fold");
    expect(ends).toContain("pf.end.showdown");
    expect(ends).toContain(null);
  });

  it("the settled answer is saved with the score after the hint, the time and the flags", async () => {
    for (const kind of ["spot", "through"] as const) {
      const repo = new MemoryRepo();
      const d = drill({ kind }, 3, repo);
      const r = (await d.start())!;
      expect(r.q).not.toBeNull();
      const o = d.answer(r, 0);
      d.record(r, settle(o, { score: 12, ms: 4321, timeout: true, hint: true }));
      await new Promise((res) => setTimeout(res, 0));
      const [att] = await repo.allAttempts();
      expect(att).toMatchObject({ mode: kind === "spot" ? "postSpot" : "post", nodeId: r.q!.nodeId, hand: r.combo, chosen: 0, best: o.j.bestIndex, grade: o.j.grade, evLoss: o.j.evLoss, score: 12, ms: 4321, timeout: true, hint: true, rng: false, build: r.flop.build, ts: NOW });
      expect(att.sessionId).toMatch(/^p-/);
      expect(await repo.allSrs()).toHaveLength(1);
      // the same session id for the next answer
      d.record(r, settle(o));
      await new Promise((res) => setTimeout(res, 0));
      expect(new Set((await repo.allAttempts()).map((a) => a.sessionId)).size).toBe(1);
    }
  });
});

describe("post-flop drill: dealing", () => {
  const configs: Partial<PostConfig>[] = [
    {},
    { hero: 0, streets: [1] },
    { hero: 1, streets: [2], rng: true },
    { flop: 2, streets: [0] },
    { scenario: "3bp-btn-bb", streets: [0, 2] },
    { kind: "through" },
    { kind: "through", hero: 0, rng: true },
    { kind: "through", hero: 1, flop: 3 },
    { kind: "through", hero: 0, heroClass: classByName("98s") }, // continued from a pre-flop hand
    { kind: "through", hero: 0, heroClass: classByName("AA") }, // not in the big blind's flatting range: any combo of the range
    { kind: "through", scenario: "srp-co-bb" },
  ];

  it("deals what the screen dealt (the same random numbers in the same order)", async () => {
    let asked = 0;
    for (const [ci, c] of configs.entries())
      for (let seed = 1; seed <= 6; seed++) {
        const config = { ...CONFIG, ...c };
        const got = await drill(c, seed * 31 + ci).start();
        const want = oldStart(config, mulberry32(seed * 31 + ci));
        expect(got).toEqual(want);
        if (got?.q) asked++;
        if (got && config.heroClass === classByName("98s")) expect(classOfCards(COMBOS[got.combo].c1, COMBOS[got.combo].c2)).toBe(config.heroClass);
      }
    expect(asked).toBeGreaterThan(40);
  });

  it("a spot drill with no matching decision is empty; so is a missing index", async () => {
    expect(await drill({ streets: [] }).start()).toBeNull();
    const d = createPostflopDrill({ config: CONFIG, repo: new MemoryRepo(), rnd: mulberry32(1), index: () => Promise.reject(new Error("offline")), flop: async (s, f) => load(s, f) });
    expect(await d.start()).toBeNull();
  });

  it("a spot drill deals a new hand after an answer; a play-through goes on with the same hand", async () => {
    const spot = drill({}, 5);
    const r = (await spot.start())!;
    const goesOn = r.flop.nodes[r.q!.nodeId].edges.findIndex((e) => e.code >= 0);
    expect(await spot.next(r, settle(spot.answer(r, goesOn)))).toBeNull();

    let continued = 0;
    let ended = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const d = drill({ kind: "through" }, seed);
      let round = (await d.start())!;
      for (let street = 0; street < 6 && round.q; street++) {
        const edges = round.flop.nodes[round.q.nodeId].edges;
        const pick = seed % 2 ? edges.findIndex((e) => e.kind === 1) : edges.length - 1;
        const a = settle(d.answer(round, pick));
        if (a.nextNode === null) {
          expect(await d.next(round, a)).toBeNull();
          ended++;
          break;
        }
        // the same random numbers as the old screen used after the answer
        const probe = mulberry32(seed * 1000 + street);
        const d2 = createPostflopDrill({ config: { ...CONFIG, kind: "through" }, repo: new MemoryRepo(), rnd: probe, index: async () => PF_INDEX, flop: async (s, f) => load(s, f) });
        const got = (await d2.next(round, a))!;
        expect(got).toEqual(oldNext(round, a.nextNode, mulberry32(seed * 1000 + street), false));
        expect(got.combo).toBe(round.combo);
        expect(got.hero).toBe(round.hero);
        expect(got.flop).toBe(round.flop);
        // dealt cards never repeat the board or the hero's cards
        const board = contextAt(got.flop, a.nextNode).board;
        for (const s of got.steps) if (s.card !== null) expect([...board, COMBOS[got.combo].c1, COMBOS[got.combo].c2]).not.toContain(s.card);
        round = got;
        continued++;
      }
    }
    expect(continued).toBeGreaterThan(10);
    expect(ended).toBeGreaterThan(0);
  });
});

describe("post-flop drill: flops that cannot be loaded, and the next question made ready (REFACTOR_PLAN 6-3)", () => {
  /** a drill that has only the flops of `have`; `asked` collects the flops it asks for */
  const with_ = (have: number[], seed: number, config: Partial<PostConfig> = {}, asked: number[] = []) =>
    createPostflopDrill({
      config: { ...CONFIG, ...config },
      repo: new MemoryRepo(),
      rnd: mulberry32(seed),
      now: () => NOW,
      index: async () => PF_INDEX,
      flop: async (s, f) => {
        asked.push(f);
        if (!have.includes(f)) throw new Error("no connection");
        return load(s, f);
      },
    });

  it("without a connection the questions come from the flops this device has", async () => {
    for (const kind of ["spot", "through"] as const)
      for (let seed = 1; seed <= 12; seed++) {
        const asked: number[] = [];
        const r = await with_([3, 7], seed, { kind }, asked).start();
        expect([3, 7]).toContain(r!.flopIdx);
        expect(new Set(asked).size, "none is asked for twice").toBe(asked.length);
      }
  });

  it("with none to be had the start fails, so the screen can say so; the chosen flop is never replaced by another", async () => {
    await expect(with_([], 1).start()).rejects.toThrow("no connection");
    await expect(with_([3], 1, { flop: 5 }).start()).rejects.toThrow("no connection");
  });

  it("a question made ready ahead is the one that would have been dealt, and has nothing left to load", async () => {
    for (const config of [{}, { hero: 1, rng: true }, { kind: "through" }] as Partial<PostConfig>[])
      for (let seed = 1; seed <= 6; seed++) {
        const plain = with_([...PF_INDEX.flops.keys()], seed, config);
        const asked: number[] = [];
        const ahead = with_([...PF_INDEX.flops.keys()], seed, config, asked);
        expect(await ahead.start()).toEqual(await plain.start());
        ahead.prepare!();
        ahead.prepare!(); // asked again (the next street of the same hand): still that one
        await new Promise((r) => setTimeout(r, 0));
        const before = asked.length;
        expect(await ahead.start()).toEqual(await plain.start());
        expect(asked).toHaveLength(before);
      }
  });

  it("the hand of a question made ready is drawn when it is asked: the answers given meanwhile count", async () => {
    const config: Partial<PostConfig> = { flop: 0, streets: [0], hero: 0 };
    let changed = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const first = (await with_([0], seed, config).start())!;
      const at = postflopRef("srp-btn-bb", first.flop, first.q!.nodeId);
      // half of the range was missed and is due again
      const missed = first.flop.nodes[first.q!.nodeId].data!.hands.filter((h) => h % 2).values();
      const items = [...missed].map((h) => ({ ...updateSrs(undefined, at, first.q!.nodeId, h, "blunder", NOW - 1000), lapses: 3 }));
      const [known, later] = [with_([0], seed, config), with_([0], seed, config)];
      known.setSrs(items);
      later.prepare!();
      await new Promise((r) => setTimeout(r, 0));
      later.setSrs(items);
      const want = await known.start();
      expect(await later.start()).toEqual(want);
      changed += want!.combo !== first.combo ? 1 : 0;
    }
    expect(changed).toBeGreaterThan(0);
  });

  it("a question that could not be made ready is dealt again when it is asked for", async () => {
    let online = false;
    const d = createPostflopDrill({
      config: CONFIG,
      repo: new MemoryRepo(),
      rnd: mulberry32(4),
      index: async () => PF_INDEX,
      flop: async (s, f) => {
        if (!online) throw new Error("no connection");
        return load(s, f);
      },
    });
    d.prepare!();
    await new Promise((r) => setTimeout(r, 0));
    online = true;
    expect((await d.start())!.q).not.toBeNull();
  });
});

describe("post-flop drill: the table", () => {
  it("shows at every step what the screen showed", async () => {
    const phases: DrillPhase[] = ["animating", "asking", "answered", "handEnd", "loading"];
    let checked = 0;
    const rounds: PostflopRound[] = [];
    // a hand that goes on: the steps before it. The screen knew nothing of them and went back to the flop until its first
    // new step (6-8); it shows now what it showed when the same line was played in one go
    const before = new Map<PostflopRound, PStep[]>();
    for (let seed = 1; seed <= 8; seed++) {
      rounds.push((await drill({}, seed).start())!);
      const d = drill({ kind: "through" }, seed);
      const r = (await d.start())!;
      rounds.push(r);
      if (r.q) {
        const edges = r.flop.nodes[r.q.nodeId].edges;
        const a = settle(d.answer(r, edges.findIndex((e) => e.kind === 1)));
        if (a.nextNode !== null) {
          const on = (await d.next(r, a))!;
          rounds.push(on);
          before.set(on, pathSteps(on.flop, a.nextNode));
        }
      }
    }
    expect(before.size).toBeGreaterThan(3);
    for (const r of rounds)
      for (let shown = 0; shown <= r.steps.length; shown++)
        for (const phase of phases) {
          const chosen: (number | null)[] = phase === "answered" && r.q ? r.flop.nodes[r.q.nodeId].edges.map((_, i) => i) : [null];
          const past = before.get(r) ?? [];
          for (const c of chosen) {
            expect(postTableView(r, shown, phase, c)).toEqual(oldView({ ...r, steps: [...past, ...r.steps] }, past.length + shown, phase, c));
            checked++;
          }
        }
    expect(checked).toBeGreaterThan(200);
    // a fold ends a hand on the table: the folded player and the moves are shown
    const folds = rounds.filter((r) => r.steps.some((s: PStep) => s.label?.key === "fold"));
    for (const r of folds) expect(postTableView(r, r.steps.length, "handEnd", null).foldedP).not.toBeNull();
  });
});

describe("post-flop drill: a hand that goes on after an answer (REFACTOR_PLAN 6-8)", () => {
  it("starts from the table the answer left: the board, the pot, the chips and the last moves", async () => {
    const streets = new Map<number, number>();
    for (let seed = 1; seed <= 16; seed++) {
      const d = drill({ kind: "through" }, seed);
      for (let r = await d.start(); r?.q; ) {
        // bets where it can, so that there are chips and names to lose
        const edges = r.flop.nodes[r.q.nodeId].edges;
        const bet = edges.findIndex((e) => e.kind === 2 && e.code >= 0);
        const a = settle(d.answer(r, bet >= 0 && seed % 2 ? bet : edges.findIndex((e) => e.kind === 1)));
        if (a.nextNode === null) break;
        const left = postTableView(r, r.steps.length, "answered", a.action);
        r = await d.next(r, a);
        const { ctx, pot, stacks, streetBets, last, foldedP } = postTableView(r!, 0, "animating", null);
        expect({ board: ctx.board, pot, stacks, streetBets, last, foldedP }).toEqual({ board: left.ctx.board, pot: left.pot, stacks: left.stacks, streetBets: left.streetBets, last: left.last, foldedP: null });
        streets.set(ctx.board.length, (streets.get(ctx.board.length) ?? 0) + 1);
      }
    }
    expect(streets.get(3)).toBeGreaterThan(5);
    expect(streets.get(4)).toBeGreaterThan(2);
  });
});

describe("post-flop drill: the pace before a question, and what stays of the line (REFACTOR_PLAN 6-8)", () => {
  /** follow actions from the root: x check, b bet (the first size), r raise (the first), c call, d2 the third card */
  const at = (flop: PfFlop, moves: string) => {
    let id = 0;
    for (const x of moves.split(" ").filter(Boolean)) {
      const n = flop.nodes[id];
      const e = x[0] === "d" ? n.edges[Number(x.slice(1))] : n.edges.find((y) => y.kind === (x === "x" || x === "c" ? 1 : 2));
      if (!e || e.code < 0) throw new Error(`no ${x} at ${id} (${moves})`);
      id = e.code;
    }
    return id;
  };
  const [flop] = FLOPS;
  /** the past streets in short: who did what, "x" where both checked */
  const past = (f: PfFlop, moves: string) => {
    const name = (l: EdgeLabel) => (l.key === "bet" || l.key === "raise" ? `${l.key} ${Math.round(l.pct * 100)}%` : l.key);
    return pastStreets(f, at(f, moves)).map((s) => `${s.street}: ${s.moves.map((y) => `${y.actor} ${name(y.label)}`).join(", ") || "x"}`);
  };

  it("checks go by at once, chips and cards get the time to be seen", () => {
    const d = drill();
    const wait = (moves: string) => pathSteps(flop, at(flop, moves)).reduce((ms, s) => ms + d.pace(s), 0);
    expect(wait("x")).toBe(130);
    expect(wait("x b")).toBe(690);
    expect(wait("x x d0")).toBe(820); // a turn card after two checks (it was 1,680 ms)
    expect(wait("x b c d0")).toBe(1810);
  });

  it("names the streets that are over from their first bet on, and none while a street goes on", () => {
    expect(past(flop, "")).toEqual([]);
    expect(past(flop, "x b")).toEqual([]);
    expect(past(flop, "x b c")).toEqual([]); // the card has not come yet: the moves are still on the table
    expect(past(flop, "x b c d0")).toEqual(["0: 1 bet 32%, 0 call"]);
    expect(past(flop, "x x d0")).toEqual(["0: x"]);
    expect(past(flop, "x b r c d0 x")).toEqual([expect.stringMatching(/^0: 1 bet 32%, 0 raise \d+%, 1 call$/)]);
  });

  it("goes on over the turn to the river", () => {
    // (the v2 file has river nodes of its own)
    expect(past(FLOPS[3], "x x d2 b c d0")).toEqual(["0: x", expect.stringMatching(/^1: 0 bet \d+%, 1 call$/)]);
    expect(past(FLOPS[3], "x x d0 x x d1 x")).toEqual(["0: x", "1: x"]);
  });
});

describe("post-flop drill: the bet sizes answered together (REFACTOR_PLAN 5-2)", () => {
  /** decisions with two bets or raises or more, in the shipped flops */
  const multi = FLOPS.slice(0, 3).flatMap((flop) => decisions(flop).filter((n) => n.edges.filter((e) => e.kind >= 2).length >= 2).map((n) => ({ flop, n })));

  it("every decision with several sizes asks one bet (raise), graded on the sizes together", () => {
    // today's data: one or two sizes a street (more come with REFACTOR_PLAN 3-4)
    expect(multi.length).toBeGreaterThanOrEqual(10);
    const d = drill({ grouped: true });
    for (const { flop, n } of multi) {
      const plain = roundAt(flop, n.id);
      const r = { ...plain, q: groupQuestion(plain.q!, n.edges.map((e) => e.kind)) };
      const bets = n.edges.flatMap((e, i) => (e.kind >= 2 ? [i] : []));
      expect(r.q.stats).toHaveLength(n.edges.length - bets.length + 1);
      const g = r.q.grouped!.groups.findIndex((x) => x.length > 1);
      expect(r.q.grouped!.groups[g]).toEqual(bets);
      const o = d.answer(r, g);
      const best = bets.reduce((b, i) => (plain.q!.stats[i].ev > plain.q!.stats[b].ev + 1e-9 ? i : b));
      expect(o.action).toBe(best);
      expect(o.nextNode).toBe(n.edges[best].code >= 0 ? n.edges[best].code : null);
      expect(o.j.evLoss).toBeCloseTo(Math.max(0, Math.max(...plain.q!.stats.map((s) => s.ev)) - plain.q!.stats[best].ev), 9);
      expect(d.shortcuts(r).r).toBe(g);
      // the table shows the size the hand went on with
      expect(postTableView(r, r.steps.length, "answered", o.action).last[n.actor]).toEqual(labelEdge(flop, n.id, best));
    }
  });

  it("a dealt question is grouped, and the record says so", async () => {
    const repo = new MemoryRepo();
    const d = drill({ grouped: true }, 5, repo);
    let r = (await d.start())!;
    for (let i = 0; i < 30 && !r.q!.grouped; i++) r = (await d.start())!;
    expect(r.q!.grouped).toBeDefined();
    const g = r.q!.grouped!.groups.findIndex((x) => x.length > 1);
    const o = d.answer(r, g);
    d.record(r, settle(o));
    await new Promise((res) => setTimeout(res, 0));
    const [att] = await repo.allAttempts();
    expect(att).toMatchObject({ chosen: o.action, grouped: true });
    expect(r.flop.nodes[r.q!.nodeId].edges[att.chosen].kind).toBeGreaterThanOrEqual(2);
  });
});
