/** the turn report (lib/postflop/turnReport.ts; REFACTOR_PLAN 5-5, docs/17 G4) */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mixOf, rangeCombos, rangeEquity } from "../postflop/aggregate";
import { NC } from "../postflop/combos";
import { decodeFlop, dense } from "../postflop/decode";
import type { PfFlop } from "../postflop/decode";
import { contextAt } from "../postflop/replay";
import { sortTurns, turnReport } from "../postflop/turnReport";
import type { TurnRow } from "../postflop/turnReport";

const DIR = path.resolve(__dirname, "../../../public/postflop");
const load = (s: string, f: number) => decodeFlop(new Uint8Array(gunzipSync(readFileSync(path.join(DIR, s, `${f}.bin.gz`)))));

/** the turn deals of a flop */
const turnDeals = (flop: PfFlop) => flop.nodes.filter((n) => n.type === "chance" && contextAt(flop, n.id).board.length === 3);

describe("the turn report of a flop's line", () => {
  const flops = [load("srp-btn-bb", 2), load("3bp-btn-bb", 0)];

  it("every turn card of the deal, each with the numbers Study shows when that turn is opened", () => {
    for (const flop of flops) {
      const deals = turnDeals(flop);
      expect(deals.length).toBeGreaterThan(0);
      for (const c of deals.slice(0, 3)) {
        const rep = turnReport(flop, c.id)!;
        // one row per stored turn: the deal has all 49 live turns, and a turn the line rarely reaches is not stored
        // (code -2, docs/03; its card button in Study is disabled)
        expect(c.edges).toHaveLength(49);
        const stored = c.edges.filter((e) => e.code >= 0);
        expect(rep.rows.map((r) => r.card)).toEqual(stored.map((e) => e.kind));
        expect(rep.rows.map((r) => r.node)).toEqual(stored.map((e) => e.code));
        expect(c.edges.filter((e) => e.code < 0).every((e) => e.code === -2)).toBe(true);
        for (const r of rep.rows) {
          const n = flop.nodes[r.node];
          expect(n.parent).toBe(c.id);
          // the turn is the fourth card of the board at its decision
          expect(contextAt(flop, r.node).board).toEqual([...flop.board, r.card]);
          const d = dense(n)!;
          expect(r.mix).toEqual(mixOf(d));
          expect(r.equity).toBe(rangeEquity(d));
          expect(r.combos).toBe(rangeCombos(d));
          expect(r.mix.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 5);
          expect(n.actor).toBe(rep.actor);
          expect(n.edges.map((e) => e.kind)).toEqual(flop.nodes[rep.sample].edges.map((e) => e.kind));
        }
      }
    }
  });

  it("a turn that is not stored has no row; the others are all there", () => {
    // 3-bet pot BTN vs BB on As 7d 2c: a deal of a line where three turns are rarely reached
    const flop = flops[1];
    const c = turnDeals(flop).find((n) => n.edges.some((e) => e.code < 0));
    expect(c).toBeDefined();
    const rep = turnReport(flop, c!.id)!;
    const missing = c!.edges.filter((e) => e.code < 0).map((e) => e.kind);
    expect(missing.length).toBeGreaterThan(0);
    expect(rep.rows.length).toBe(49 - missing.length);
    for (const k of missing) expect(rep.rows.some((r) => r.card === k)).toBe(false);
  });

  it("the equity is the range's weighted equity, the betting part the bets and raises of the mix", () => {
    const flop = flops[0];
    const rep = turnReport(flop, turnDeals(flop)[0].id)!;
    const r = rep.rows[0];
    const d = dense(flop.nodes[r.node])!;
    let w = 0;
    let acc = 0;
    for (let h = 0; h < NC; h++) {
      w += d.weight[h];
      acc += d.weight[h] * d.eq[h];
    }
    expect(r.equity).toBeCloseTo(acc / w, 9);
    const n = flop.nodes[r.node];
    expect(r.aggression).toBeCloseTo(
      n.edges.reduce((s, e, i) => s + (e.kind >= 2 ? r.mix[i] : 0), 0),
      9,
    );
    expect(r.aggression).toBeCloseTo(1 - r.mix[n.edges.findIndex((e) => e.kind === 1)] - (n.edges.some((e) => e.kind === 0) ? r.mix[0] : 0), 6);
  });

  it("not a turn deal: no report", () => {
    const flop = flops[0];
    expect(turnReport(flop, 0)).toBeNull();
    const river = flop.nodes.find((n) => n.type === "chance" && n.riverStart);
    if (river) expect(turnReport(flop, river.id)).toBeNull();
  });
});

describe("the order of the turns", () => {
  const row = (card: number, aggression: number, equity: number): TurnRow => ({ card, node: card, mix: [], equity, combos: 1, aggression });
  const rows = [row(0, 0.2, 0.5), row(51, 0.1, 0.4), row(30, 0.2, 0.6)];

  it("by card: the ace of spades first, the deuce of clubs last", () => {
    expect(sortTurns(rows, "card").map((r) => r.card)).toEqual([51, 30, 0]);
  });

  it("by betting or by equity: the most first, ties by card", () => {
    expect(sortTurns(rows, "aggression").map((r) => r.card)).toEqual([30, 0, 51]);
    expect(sortTurns(rows, "equity").map((r) => r.card)).toEqual([30, 0, 51]);
    // the rows given are not changed
    expect(rows.map((r) => r.card)).toEqual([0, 51, 30]);
  });
});
