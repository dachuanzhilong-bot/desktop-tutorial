import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeFlop, PfFlop } from "../postflop/decode";
import { advance, buildPostQuestion, pathSteps, pickSpotNode, spotCandidates } from "../postflop/practice";
import { COMBOS, NC } from "../postflop/combos";
import { contextAt, labelEdge, lineReach } from "../postflop/replay";
import { metricOf } from "../postflop/report";
import { judge } from "../practice/engine";
import { mulberry32 } from "../util/rng";

const DIR = path.resolve(__dirname, "../../../public/postflop");
const index = JSON.parse(readFileSync(path.join(DIR, "index.json"), "utf8"));
const files: { scenario: string; flop: number }[] = [];
for (const sc of readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory())) {
  for (const f of readdirSync(path.join(DIR, sc.name)).filter((x) => x.endsWith(".bin.gz"))) files.push({ scenario: sc.name, flop: Number(f.split(".")[0]) });
}
const cache = new Map<string, PfFlop>();
const load = (scenario: string, flop: number) => {
  const k = `${scenario}/${flop}`;
  if (!cache.has(k)) cache.set(k, decodeFlop(new Uint8Array(gunzipSync(readFileSync(path.join(DIR, scenario, `${flop}.bin.gz`))))));
  return cache.get(k)!;
};
const scenarioOf = (id: string) => index.scenarios.find((s: { id: string }) => s.id === id);

/** lets the test runner answer between files: a loop over every file that never yields blocks it longer than its 60 s report timeout on CI (252 files since REFACTOR_PLAN 3-5) */
const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("postflop solution files", () => {
  it("has the expected scenarios and a sensible number of flops", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
    expect(index.scenarios.length).toBeGreaterThanOrEqual(1);
    for (const sc of index.scenarios) expect(files.some((f) => f.scenario === sc.id)).toBe(true);
  });

  it("decodes into a consistent tree", async () => {
    for (const { scenario, flop } of files) {
      const f = load(scenario, flop);
      const sc = scenarioOf(scenario);
      expect(f.board).toHaveLength(3);
      expect(f.pot).toBeCloseTo(sc.pot, 5);
      expect(f.stack).toBeCloseTo(sc.stack, 5);
      const root = f.nodes[0];
      expect(root.type).toBe("decision");
      expect(root.actor).toBe(0); // the out-of-position player acts first
      expect(root.street).toBe(0);
      expect(root.reach).toBeCloseTo(1, 3);
      for (const n of f.nodes.slice(1)) {
        expect(n.parent).toBeGreaterThanOrEqual(0);
        expect(f.nodes[n.parent].edges[n.parentEdge].code).toBe(n.id);
        expect(n.street).toBeGreaterThanOrEqual(f.nodes[n.parent].street);
      }
      for (const n of f.nodes) {
        if (n.type === "chance") {
          const cards = n.edges.map((e) => e.kind);
          expect(new Set(cards).size).toBe(cards.length);
          for (const c of cards) expect(contextAt(f, n.id).board.includes(c)).toBe(false);
        }
      }
      await yieldNow();
    }
    // 252 files since REFACTOR_PLAN 3-5 (12 scenarios): the same checks on each, over the default 30s
  }, 240_000);

  it("strategies are proper distributions and ranges only shrink along a line", () => {
    const bad: string[] = [];
    for (const { scenario, flop } of files.slice(0, 6)) {
      const f = load(scenario, flop);
      for (const n of f.nodes) {
        const d = n.data;
        if (!d) continue;
        const na = n.edges.length;
        const board = contextAt(f, n.id).board;
        for (let j = 0; j < d.n; j++) {
          let s = 0;
          for (let a = 0; a < na; a++) {
            s += d.freq[a * d.n + j];
            if (d.loss[a * d.n + j] < 0) bad.push("negative loss");
          }
          if (Math.abs(s - 1) > 1e-3) bad.push(`freq sum ${s}`);
          if (!(d.weight[j] > 0 && d.weight[j] <= 1.0001)) bad.push(`weight ${d.weight[j]}`);
          if (!(d.eq[j] >= 0 && d.eq[j] <= 1)) bad.push(`eq ${d.eq[j]}`);
          if (j > 0 && d.hands[j] <= d.hands[j - 1]) bad.push("hands not sorted");
          const c = COMBOS[d.hands[j]];
          if (board.includes(c.c1) || board.includes(c.c2)) bad.push("combo collides with the board");
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it("books the chips correctly: folding loses exactly what is already in", () => {
    let checked = 0;
    for (const { scenario, flop } of files.slice(0, 6)) {
      const f = load(scenario, flop);
      for (const n of f.nodes) {
        const d = n.data;
        if (!d) continue;
        const fa = n.edges.findIndex((e) => e.kind === 0);
        if (fa < 0) continue;
        // facing a bet: there is something to call
        expect(contextAt(f, n.id).toCall).toBeGreaterThan(0);
        for (let j = 0; j < d.n; j++) {
          const loss = d.loss[fa * d.n + j];
          if (loss >= 3.1) continue; // coarse loss code beyond 3 bb
          const evFold = d.best[j] - loss;
          expect(evFold).toBeCloseTo(-n.inv[n.actor], 1);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("checking is only offered when there is nothing to call, and vice versa", () => {
    for (const { scenario, flop } of files.slice(0, 4)) {
      const f = load(scenario, flop);
      for (const n of f.nodes) {
        if (n.type !== "decision") continue;
        const ctx = contextAt(f, n.id);
        const keys = n.edges.map((_, i) => labelEdge(f, n.id, i).key);
        if (ctx.toCall > 0) {
          expect(keys).toContain("fold");
          expect(keys).toContain("call");
          expect(keys).not.toContain("check");
        } else {
          expect(keys).not.toContain("fold");
          expect(keys).toContain("check");
        }
      }
    }
  });

  it("is close to an equilibrium: played actions are nearly EV-optimal, tighter on the frequent lines", () => {
    // Tiered by how often the line occurs, and measured against the pot of the scenario (5.5 bb in a single-raised pot, 22.5 bb in
    // a 3-bet pot: the same loss in bb means four times less in the 3-bet pot).  The limits are in % of the pot.
    // Before REFACTOR_PLAN 3-3-7 (sampled river, 0.14 - 0.94% exploitability inside the sample) they were 0.3 / 0.5 / 0.8 bb for
    // every scenario (measured 0.23 / 0.44 / 0.55 bb).  The data of 3-3-7 (every turn and river card, all-card exploitability
    // <= 0.5% of the pot, docs/14 section 13, `scripts` `g1-summary`) measured, as the worst hand of any flop, in bb (and % of the pot):
    //   reach >= 0.2: 0.0625 (1.1%) srp-btn-bb, 0.0781 (1.4%) srp-co-bb, 0.3438 (1.5%) 3bp-btn-bb
    //   reach >= 0.1: 0.0781 (1.4%) srp-btn-bb, 0.0781 (1.4%) srp-co-bb, 0.5000 (2.2%) 3bp-btn-bb
    //   reach >= 0.05: 0.1094 (2.0%) srp-btn-bb, 0.1250 (2.3%) srp-co-bb, 0.7969 (3.5%) 3bp-btn-bb
    // so single-raised pots are now much tighter than the old limits (0.3 bb = 5.5% of the pot) and the 3-bet pot, the same in
    // % of the pot, is above them in bb only because its pot is four times as big.  The limits are those measured with about 30% room.
    const tiers = [
      { minReach: 0.2, max: 0.02 },
      { minReach: 0.1, max: 0.03 },
      { minReach: 0.05, max: 0.045 },
    ];
    for (const tier of tiers) {
      let worst = 0; // % of the pot
      let checked = 0;
      for (const { scenario, flop } of files) {
        const f = load(scenario, flop);
        for (const n of f.nodes) {
          // the reach first: a node's numbers are read from the file when they are asked for
          if (n.reach < tier.minReach) continue;
          const d = n.data;
          if (!d) continue;
          const na = n.edges.length;
          for (let j = 0; j < d.n; j++) {
            if (d.weight[j] < 0.1) continue;
            for (let a = 0; a < na; a++) {
              if (d.freq[a * d.n + j] < 0.3) continue;
              worst = Math.max(worst, d.loss[a * d.n + j] / f.pot);
              checked++;
            }
          }
        }
      }
      expect(checked, `reach>=${tier.minReach}`).toBeGreaterThan(500);
      expect(worst, `reach>=${tier.minReach}`).toBeLessThan(tier.max); // fraction of the pot
    }
  });

  it("the turn is close to an equilibrium too: tiered by how often the line is played on its board", async () => {
    // The test above compares `reach`, which has the chance of the turn card in it (1/49): since every turn card is in
    // the files (3-3-7) it looks at flop nodes only. Here the lines count as played on their board. Measured 2026-12-24
    // on the 252 files, the worst hand of any turn, in % of the pot: 4.8 / 5.1 / 8.8 (mean 0.02); more than 2% of the
    // pot: 59 of 7.9 M, 366 of 17 M, 1,977 of 28 M (hand, action) pairs. The limits leave about 30% room (the share: 3 times).
    const tiers = [
      { min: 0.2, max: 0.065, share: 2.5e-5 },
      { min: 0.1, max: 0.07, share: 6e-5 },
      { min: 0.05, max: 0.115, share: 2e-4 },
    ].map((t) => ({ ...t, worst: 0, checked: 0, over: 0 }));
    for (const { scenario, flop } of files) {
      const f = load(scenario, flop);
      for (const n of f.nodes) {
        if (n.type !== "decision" || n.street !== 1) continue;
        const line = lineReach(f, n.id);
        const at = tiers.filter((t) => line >= t.min);
        if (!at.length) continue;
        const d = n.data!;
        for (let j = 0; j < d.n; j++) {
          if (d.weight[j] < 0.1) continue;
          for (let a = 0; a < n.edges.length; a++) {
            if (d.freq[a * d.n + j] < 0.3) continue;
            const loss = d.loss[a * d.n + j] / f.pot;
            for (const t of at) {
              t.checked++;
              if (loss > 0.02) t.over++;
              if (loss > t.worst) t.worst = loss;
            }
          }
        }
      }
      await yieldNow();
    }
    for (const t of tiers) {
      expect(t.checked, `line >= ${t.min}`).toBeGreaterThan(1_000_000);
      expect(t.worst, `line >= ${t.min}`).toBeLessThan(t.max);
      expect(t.over / t.checked, `line >= ${t.min}`).toBeLessThan(t.share);
    }
  }, 120_000);

  it("solved flops converged (exploitability recorded per flop)", () => {
    for (const { scenario, flop } of files) {
      const s = index.stats[`${scenario}/${flop}`];
      if (!s) continue;
      expect(s.exploit).toBeLessThan(1.2); // % of the pot (measured: 0.16 - 0.83)
      expect(s.eqOop + s.eqIp).toBeGreaterThan(0.93);
      expect(s.eqOop + s.eqIp).toBeLessThan(1.07);
    }
  });
});

describe("postflop practice engine", () => {
  const { scenario, flop } = files[0];
  const f = load(scenario, flop);

  it("plays the opponent until the hero must act, never reusing hero or board cards", () => {
    const rnd = mulberry32(5);
    let reached = 0;
    for (let i = 0; i < 60; i++) {
      const hero = (i % 2) as 0 | 1;
      const first = f.nodes.find((n) => n.type === "decision" && n.actor === hero && n.data)!;
      const combo = first.data!.hands[Math.floor(rnd() * first.data!.hands.length)];
      const used = [...f.board, COMBOS[combo].c1, COMBOS[combo].c2];
      const out = advance(f, 0, hero, used, combo, rnd);
      for (const s of out.steps) if (s.card !== null) expect(used.includes(s.card)).toBe(false);
      if (out.heroNode !== null) {
        reached++;
        expect(f.nodes[out.heroNode].actor).toBe(hero);
        const q = buildPostQuestion(f, out.heroNode, combo, rnd, false);
        const sum = q.stats.reduce((a, s) => a + s.freq, 0);
        expect(sum).toBeCloseTo(1, 3);
        const best = q.stats.reduce((b, s, k) => (s.ev > q.stats[b].ev ? k : b), 0);
        expect(judge(q, best).grade).toBe("best");
      }
    }
    expect(reached).toBeGreaterThan(30);
  });

  it("every flop has spots to practise on every street, for either player (the reach counts once its cards are dealt)", async () => {
    // `reach` includes the chance of the dealt cards: with all 49 turn cards it is 1/49 of the line's own probability, and
    // compared with 1% it left no river spot in any of the 252 flops and a turn spot in 22 of them (found 2026-12-24)
    for (const { scenario, flop } of files) {
      const f = load(scenario, flop);
      for (const hero of [0, 1]) {
        for (const street of [0, 1]) expect(spotCandidates(f, { hero, streets: [street] }).length, `${scenario}/${flop} player ${hero} street ${street}`).toBeGreaterThan(0);
      }
      // the river is solved on the device: its river starts stand for it, where the caller can solve them
      const starts = spotCandidates(f, { hero: null, streets: [2], riverStarts: true });
      expect(starts.length, `${scenario}/${flop} river starts`).toBeGreaterThan(0);
      expect(starts.every((id) => !!f.nodes[id].riverStart)).toBe(true);
      expect(spotCandidates(f, { hero: null, streets: [2] })).toEqual([]);
      await yieldNow();
    }
  }, 120_000);

  it("the reach of a line on its board: the product of the frequencies played, whichever cards were dealt", () => {
    for (const { scenario, flop } of [files[0], files[30], files[90]]) {
      const f = load(scenario, flop);
      const played = (id: number, e: number) => {
        const d = f.nodes[id].data!;
        let w = 0;
        let x = 0;
        for (let j = 0; j < d.n; j++) {
          w += d.weight[j];
          x += d.weight[j] * d.freq[e * d.n + j];
        }
        return x / w;
      };
      expect(lineReach(f, 0)).toBeCloseTo(1, 3);
      const turns = f.nodes.filter((n) => n.type === "chance" && !n.riverStart);
      let checked = 0;
      for (const chance of turns) {
        let line = 1;
        for (let c = chance.id; f.nodes[c].parent >= 0; c = f.nodes[c].parent) line *= played(f.nodes[c].parent, f.nodes[c].parentEdge);
        if (line < 0.05) continue;
        const dealt = chance.edges.filter((e) => e.code >= 0).map((e) => lineReach(f, e.code));
        if (dealt.length < chance.edges.length) continue;
        checked++;
        // a card changes how often the players got here (it takes hands away from both): the mean over the cards is the line's own number
        const mean = dealt.reduce((a, b) => a + b) / dealt.length;
        expect(Math.abs(mean / line - 1), `${scenario}/${flop} node ${chance.id}: ${mean} vs ${line}`).toBeLessThan(0.05);
      }
      expect(checked).toBeGreaterThan(0);
    }
  });

  it("spot drills pick nodes of the requested street and replay the line", () => {
    const rnd = mulberry32(8);
    for (const street of [0, 1, 2]) {
      const nodes = spotCandidates(f, { hero: null, streets: [street], minReach: 0.005 });
      if (!nodes.length) continue;
      for (let i = 0; i < 20; i++) {
        const id = pickSpotNode(f, nodes, 0.5, rnd);
        expect(f.nodes[id].street).toBe(street);
        const steps = pathSteps(f, id);
        expect(steps.length).toBeGreaterThanOrEqual(street === 0 ? 0 : 1);
        if (steps.length) expect(steps[steps.length - 1].toNode).toBe(id);
      }
    }
  });

  it("report metrics exist for the solved flops", () => {
    const sc = scenarioOf(scenario);
    const s = index.stats[`${scenario}/${flop}`];
    if (!s) return;
    for (const m of ["oopCheck", "oopBet", "ipBet", "ipBigBet", "eqIp"] as const) {
      const v = metricOf(m, s, sc.pot);
      expect(v).not.toBeNull();
      expect(v!).toBeGreaterThanOrEqual(0);
      expect(v!).toBeLessThanOrEqual(1);
    }
    expect(NC).toBe(1326);
  });
});
