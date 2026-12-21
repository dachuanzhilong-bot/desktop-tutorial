import { describe, expect, it } from "vitest";
import { analyzeHand } from "../analyze/match";
import { normalizeHand, NormHand } from "../analyze/normalize";
import { parseHandHistory } from "../analyze/parse";
import { classByName } from "../poker/hands";
import { ActionKind } from "../solution/types";
import { parseRange, rangePercent } from "../ranges/range";
import { H_ALLIN, H_BAD_3BET, H_CO_OPEN, H_HEADS_UP, H_ODD_NAMES } from "./fixtures/hands";
import { loadManifest, loadNode, sourceFor } from "./helpers";

const m = loadManifest();
const src = { manifest: m, node: async (id: number) => loadNode(m, id) };
/** the 100bb solution of the hand's table: heads-up hands are graded on the heads-up solution (REFACTOR_PLAN 3-6) */
const srcOf = (h: NormHand) => (h.table === 2 ? sourceFor(2) : src);
const norm = (t: string): NormHand => {
  const r = parseHandHistory(t).hands[0];
  const n = normalizeHand(r);
  if ("reason" in n) throw new Error(n.reason);
  return n;
};

describe("analysing a hand against the preflop solution", () => {
  it("grades a clear mistake: 3-betting 72o over a UTG open", async () => {
    const a = await analyzeHand(src, norm(H_BAD_3BET));
    expect(a.status).toBe("ok");
    expect(a.decisions).toHaveLength(1);
    const d = a.decisions[0];
    expect(d.spot).toBe("vsOpen");
    expect(d.handClass).toBe(classByName("72o"));
    expect(d.chosenKind).toBe(ActionKind.Raise);
    expect(m.nodes[d.best].actions).toBeDefined();
    expect(m.nodes[d.nodeId].actions[d.best].kind).toBe(ActionKind.Fold);
    expect(d.grade).toBe("blunder");
    expect(d.evLoss).toBeGreaterThan(1);
    expect(a.evLoss).toBe(d.evLoss);
    expect(a.worst).toBe(d);
    // the real raise to 8bb is within the tolerance of the solution's 3-bet size
    expect(d.sizeNote === null || d.sizeNote.real === 8).toBe(true);
  });

  it("a 3-bet is matched to the nearer of the solution's two 3-bet sizes (REFACTOR_PLAN 3-4)", async () => {
    const sizeOf = async (text: string) => {
      const d = (await analyzeHand(src, norm(text))).decisions[0];
      return { to: m.nodes[d.nodeId].actions[d.chosen].to, note: d.sizeNote };
    };
    // the button over a UTG open: 6 or 7.5
    expect(await sizeOf(H_BAD_3BET)).toEqual({ to: 7.5, note: null });
    expect(await sizeOf(H_BAD_3BET.replace("raises $5.50 to $8", "raises $3.50 to $6"))).toEqual({ to: 6, note: null });
    expect(await sizeOf(H_BAD_3BET.replace("raises $5.50 to $8", "raises $4 to $6.50"))).toEqual({ to: 6, note: null });
    expect(await sizeOf(H_BAD_3BET.replace("raises $5.50 to $8", "raises $10.50 to $13"))).toEqual({ to: 7.5, note: { real: 13, tree: 7.5 } });
  });

  it("a standard CO open with AKo is fine and yields a heads-up flop link with real ranges", async () => {
    const a = await analyzeHand(src, norm(H_CO_OPEN));
    expect(a.status).toBe("ok");
    expect(a.decisions).toHaveLength(1);
    expect(["best", "correct"]).toContain(a.decisions[0].grade);
    expect(a.decisions[0].spot).toBe("rfi");
    const l = a.flopLink!;
    expect(l).not.toBeNull();
    expect(l.board).toHaveLength(3);
    expect(l.oopSeat).toBe(5); // BB acts first after the flop
    expect(l.ipSeat).toBe(2);
    expect(l.pot).toBeCloseTo(5.5);
    expect(l.stack).toBeCloseTo(95.5);
    // CO opens roughly a quarter of the hands, BB defends a third to a half of its range against it
    const ip = rangePercent(parseRange(l.ipText).range);
    const oop = rangePercent(parseRange(l.oopText).range);
    expect(ip).toBeGreaterThan(15);
    expect(ip).toBeLessThan(40);
    expect(oop).toBeGreaterThan(15);
    expect(oop).toBeLessThan(60);
  });

  it("a 100bb jam over a button open is matched to the 3-bet (the solution has no jam there) and flagged as an approximation", async () => {
    const a = await analyzeHand(src, norm(H_ALLIN));
    const hero = a.decisions[0];
    expect(hero.spot).toBe("vsOpen");
    expect(hero.chosenKind).toBe(ActionKind.Raise);
    expect(hero.sizeNote!.real).toBeCloseTo(100);
    expect(hero.sizeNote!.tree).toBeLessThan(20);
    expect(hero.handClass).toBe(classByName("AA"));
    expect(["best", "correct"]).toContain(hero.grade);
    expect(a.flopLink).toBeNull(); // called all-in: no postflop spot to solve (the board came out)
  });

  it("heads-up hands are graded on the heads-up solution; short-handed tables follow the tree through the empty seats", async () => {
    const hu = await analyzeHand(sourceFor(2), norm(H_HEADS_UP));
    expect(hu.status).toBe("ok");
    expect(hu.solution).toBe("cash2max-100bb");
    expect(hu.decisions).toHaveLength(1);
    expect(hu.decisions[0].seat).toBe(0);
    expect(hu.decisions[0].spot).toBe("rfi");
    // a raise to 3bb is the tree's 2.5bb open
    expect(hu.decisions[0].chosenKind).toBe(ActionKind.Raise);
    // on the 6-seat solution its seat ids would mean other seats: not graded there
    const wrong = await analyzeHand(src, norm(H_HEADS_UP));
    expect(wrong.status).toBe("skipped");
    expect(wrong.decisions).toEqual([]);
    const five = await analyzeHand(src, norm(H_ODD_NAMES));
    // BB flats a button open after a limp: the line has a limp the solution does not contain -> partial
    expect(["partial", "skipped", "ok"]).toContain(five.status);
  });

  it("does not grade stacks far from 100bb", async () => {
    const n = norm(H_CO_OPEN);
    n.stacks = n.stacks.map((x) => x / 10);
    const a = await analyzeHand(src, n);
    expect(a.status).toBe("skipped");
    expect(a.reason).toMatch(/outside/);
    expect(a.solution).toBe("cash6max-100bb");
  });
});

import { filterHands, HAND_MIN_LOSSES, lossOfPot, practiceItems, spotsIn, summarize, weakSpots } from "../analyze/aggregate";
import { SPOT_TYPES } from "../solution/types";
import { stateAt } from "../solution/tree";
import { currentPreflopNode } from "../practice/position";
import type { StoredHand } from "../storage/types";

describe("aggregation", () => {
  it("summarises, finds weak spots and builds practice sets", async () => {
    const texts = [H_CO_OPEN, H_BAD_3BET, H_ALLIN, H_HEADS_UP];
    const list: StoredHand[] = [];
    for (const t of texts) {
      const hand = norm(t);
      list.push({ id: hand.id, site: "pokerstars", ts: hand.ts, importedAt: 0, hand, analysis: await analyzeHand(srcOf(hand), hand) });
    }
    const s = summarize(list);
    expect(s.hands).toBe(4);
    expect(s.decisions).toBe(4);
    expect(s.byGrade.blunder).toBeGreaterThanOrEqual(1);
    expect(s.totalLoss).toBeGreaterThan(1);
    expect(s.lossPer100).toBeCloseTo((100 * s.totalLoss) / 4);

    const w = weakSpots(list);
    expect(w[0].spot).toBe("vsOpen");
    expect(w[0].seat).toBe(3);
    expect(w[0].table).toBe(6);
    expect(w[0].mistakes).toBeGreaterThanOrEqual(1);

    const items = practiceItems(list);
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0].hand).toBe(classByName("72o"));
    expect(practiceItems(list, 30, 0)).toEqual([]); // nothing wrong from UTG

    const worstFirst = filterHands(list, { seat: null, mistakesOnly: false, spot: null, sort: "loss" });
    expect(worstFirst[0].id).toBe("230000000002");
    expect(filterHands(list, { seat: null, mistakesOnly: true, spot: null, sort: "recent" }).every((h) => h.analysis.evLoss > 0)).toBe(true);
    // a seat is a seat of a table: the 6-seat SB, and the heads-up SB (seat 0 of the heads-up table; REFACTOR_PLAN 3-6)
    expect(filterHands(list, { seat: 4, mistakesOnly: false, spot: null, sort: "loss" }).map((h) => h.id).sort()).toEqual(["230000000003"]);
    expect(filterHands(list, { seat: 0, table: 2, mistakesOnly: false, spot: null, sort: "loss" }).map((h) => h.id)).toEqual(["230000000004"]);
  });

  it("filters by period, EV loss and street, and gives the EV loss as a part of the pot (REFACTOR_PLAN 5-6)", async () => {
    const list: StoredHand[] = [];
    for (const t of [H_CO_OPEN, H_BAD_3BET, H_ALLIN, H_HEADS_UP]) {
      const hand = norm(t);
      list.push({ id: hand.id, site: "pokerstars", ts: hand.ts, importedAt: 0, hand, analysis: await analyzeHand(srcOf(hand), hand) });
    }
    const all = { seat: null, mistakesOnly: false, spot: null, sort: "recent" as const };
    const ids = (f: Parameters<typeof filterHands>[1], now?: number) => filterHands(list, f, now).map((h) => h.id).sort();
    const everyId = list.map((h) => h.id).sort();
    // the filter without the new fields is the old one: every hand
    expect(ids(all)).toEqual(everyId);
    expect(ids({ ...all, period: "all", minLoss: 0, street: "any" })).toEqual(everyId);

    // period: counted back from `now`, by the time the hand was played
    const latest = Math.max(...list.map((h) => h.ts));
    const oldest = Math.min(...list.map((h) => h.ts));
    expect(ids({ ...all, period: "7d" }, latest + 6 * 86_400_000)).toEqual(everyId);
    expect(ids({ ...all, period: "7d" }, latest + 8 * 86_400_000)).toEqual([]);
    expect(ids({ ...all, period: "30d" }, oldest + 30 * 86_400_000)).toEqual(everyId);
    expect(ids({ ...all, period: "90d" }, latest + 91 * 86_400_000)).toEqual([]);

    // minimum EV loss over the hand, at each choice of the screen
    for (const min of HAND_MIN_LOSSES) {
      expect(ids({ ...all, minLoss: min })).toEqual(list.filter((h) => h.analysis.evLoss >= min).map((h) => h.id).sort());
    }
    expect(ids({ ...all, minLoss: 0.6 })).toContain("230000000002"); // the 72o 3-bet
    expect(ids({ ...all, minLoss: 0.6 }).length).toBeLessThan(list.length);

    // street: hands that reached it (the board dealt so far)
    expect(ids({ ...all, street: "flop" })).toEqual(list.filter((h) => h.hand.board.length >= 3).map((h) => h.id).sort());
    expect(ids({ ...all, street: "river" })).toEqual(list.filter((h) => h.hand.board.length >= 5).map((h) => h.id).sort());
    expect(ids({ ...all, street: "flop" })).not.toContain("230000000004"); // the heads-up hand ended preflop
    expect(ids({ ...all, street: "turn" })).toContain("230000000002"); // hero folded the 72o 3-bet on the turn
    expect(ids({ ...all, street: "river" })).not.toContain("230000000002");
    expect(ids({ ...all, street: "river" })).toContain("230000000001"); // the CO open went to the river

    // filters add up
    expect(ids({ ...all, minLoss: 0.6, street: "flop" })).toEqual(ids({ ...all, minLoss: 0.6 }).filter((id) => ids({ ...all, street: "flop" }).includes(id)));

    // the spot choices: the spots of the graded decisions, in the screen's order
    const spots = spotsIn(list, SPOT_TYPES);
    expect(spots).toContain("vsOpen");
    expect(spots).toEqual(SPOT_TYPES.filter((s) => list.some((h) => h.analysis.decisions.some((d) => d.spot === s))));
    for (const s of spots) expect(filterHands(list, { ...all, spot: s }).length).toBeGreaterThan(0);

    // EV loss as a part of the pot before the decision: the 72o 3-bet over a UTG open (pot 1.5 + the open)
    const d = list.find((h) => h.id === "230000000002")!.analysis.decisions[0];
    const node = currentPreflopNode(m, d)!;
    const pot = stateAt(m, node).pot;
    expect(pot).toBeGreaterThan(1.5);
    expect(lossOfPot(d.evLoss, pot)).toBeCloseTo(d.evLoss / pot, 10);
    expect(lossOfPot(1, null)).toBeNull();
    expect(lossOfPot(1, 0)).toBeNull();
  });
});
