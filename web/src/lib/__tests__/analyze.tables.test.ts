/**
 * Hand histories on their own tables (REFACTOR_PLAN 3-6): heads-up hands on the heads-up table, 3-6 players on 6 seats,
 * 7-9 on 9 seats, each graded on that table's solution. A 6-seat hand is stored as before (no `table` field), and hands
 * stored before (heads-up ones on the 6-seat ids) still read, filter and replay as 6-seat hands.
 */
import { describe, expect, it } from "vitest";
import { filterHands, mistakeSolution, practiceItems, weakSpots } from "../analyze/aggregate";
import { analyzeHand, MAX_DEPTH_RATIO } from "../analyze/match";
import { handSeatNames, normalizeHand, SEAT_NAMES, tableForPlayers, tableOfHand } from "../analyze/normalize";
import type { NormHand } from "../analyze/normalize";
import { parseHandHistory } from "../analyze/parse";
import { reasonText } from "../analyze/reasons";
import { replaySteps } from "../analyze/replay";
import { ja } from "../i18n/ja";
import type { Key } from "../i18n/ja";
import { classByName } from "../poker/hands";
import type { StoredHand } from "../storage/types";
import { H_CO_OPEN, H_HEADS_UP } from "./fixtures/hands";
import { sourceFor } from "./helpers";

/**
 * A PokerStars cash hand at $0.50/$1 with `n` players of `stack` dollars on seats 1..n, the button on seat n-2 (so the
 * blinds are the last two seats). The hero sits on seat `hero` with QQ: everyone before folds, the hero opens to $2.50
 * and everyone after folds.
 */
function ring(n: number, stack: number, hero: number, id: string): string {
  const name = (k: number) => (k === hero ? "Hero" : `P${k}`);
  // preflop order: from the seat after the big blind (seat 1) to the big blind (seat n)
  const order = Array.from({ length: n }, (_, i) => i + 1);
  const lines = [
    `PokerStars Hand #${id}:  Hold'em No Limit ($0.50/$1.00 USD) - 2024/03/07 20:15:01 ET`,
    `Table 'Nova' ${n}-max Seat #${n - 2} is the button`,
    ...order.map((k) => `Seat ${k}: ${name(k)} ($${stack} in chips)`),
    `${name(n - 1)}: posts small blind $0.50`,
    `${name(n)}: posts big blind $1`,
    "*** HOLE CARDS ***",
    "Dealt to Hero [Qs Qd]",
    ...order.map((k) => (k === hero ? "Hero: raises $1.50 to $2.50" : `${name(k)}: folds`)),
    "Uncalled bet ($1.50) returned to Hero",
    "Hero collected $2.50 from pot",
    "*** SUMMARY ***",
    "Total pot $2.50 | Rake $0",
  ];
  return lines.join("\n");
}

const norm = (t: string): NormHand => {
  const r = parseHandHistory(t);
  expect(r.hands).toHaveLength(1);
  const n = normalizeHand(r.hands[0]);
  if ("reason" in n) throw new Error(n.reason);
  return n;
};
const stored = async (hand: NormHand, src = sourceFor(tableOfHand(hand))): Promise<StoredHand> => ({ id: hand.id, site: "pokerstars", ts: hand.ts, importedAt: 0, hand, analysis: await analyzeHand(src, hand) });
const tja = (k: Key, p?: Record<string, string | number>) => ja[k].replace(/\{(\w+)\}/g, (_, x: string) => String(p?.[x]));

describe("the table a hand is placed on", () => {
  it("by the players dealt in: 2 heads-up, 3-6 six seats, 7-9 nine seats, none above", () => {
    expect([2, 3, 5, 6, 7, 8, 9, 10].map(tableForPlayers)).toEqual([2, 6, 6, 6, 9, 9, 9, null]);
  });

  it("a 6-seat hand is stored as before: no table field, the 6-seat ids", () => {
    const n = norm(H_CO_OPEN);
    expect("table" in n).toBe(false);
    expect(tableOfHand(n)).toBe(6);
    expect(handSeatNames(n)).toBe(SEAT_NAMES);
    expect(n.names).toHaveLength(6);
  });

  it("nine players: the 9-seat ids, graded on the 9-seat solution", async () => {
    const n = norm(ring(9, 100, 2, "240000000001"));
    expect(n.table).toBe(9);
    expect(n.names).toEqual(["P1", "Hero", "P3", "P4", "P5", "P6", "P7", "P8", "P9"]);
    expect(n.heroSeat).toBe(1);
    expect(handSeatNames(n)[n.heroSeat]).toBe("UTG+1");
    expect(n.heroClass).toBe(classByName("QQ"));
    expect(n.heroNet).toBeCloseTo(1.5);
    const a = await analyzeHand(sourceFor(9), n);
    expect(a.status).toBe("ok");
    expect(a.solution).toBe("cash9max-100bb");
    expect(a.decisions).toHaveLength(1);
    expect(a.decisions[0].seat).toBe(1);
    expect(a.decisions[0].spot).toBe("rfi");
    expect(["best", "correct"]).toContain(a.decisions[0].grade);
    // the replay posts the blinds on the 9-seat table's last two seats
    const s = replaySteps(n);
    expect(s[0].bets).toEqual([0, 0, 0, 0, 0, 0, 0, 0.5, 1]);
  });

  it("seven players: the early seats of the 9-seat table are empty and the tree is followed through them", async () => {
    const n = norm(ring(7, 100, 1, "240000000002"));
    expect(n.table).toBe(9);
    expect(n.names.slice(0, 2)).toEqual([null, null]);
    expect(n.heroSeat).toBe(2);
    expect(handSeatNames(n)[n.heroSeat]).toBe("UTG+2");
    const a = await analyzeHand(sourceFor(9), n);
    expect(a.status).toBe("ok");
    expect(a.decisions.map((d) => [d.seat, d.spot])).toEqual([[2, "rfi"]]);
  });

  it("ten players are not placed", () => {
    const r = parseHandHistory(ring(10, 100, 3, "240000000003")).hands[0];
    expect(normalizeHand(r)).toMatchObject({ reason: "more than nine players (up to 9-max is supported)" });
  });

  it("a 9-seat hand is graded at the depth nearest its stack", async () => {
    const a = await analyzeHand(sourceFor(9, 40), norm(ring(9, 40, 2, "240000000006")));
    expect(a.solution).toBe("cash9max-40bb");
    expect(a.status).toBe("ok");
    // seat 2 of the table is seat id 1 (UTG+1)
    expect(a.decisions.map((d) => [d.seat, d.spot])).toEqual([[1, "rfi"]]);
  });

  it("a hand far from the depth of the solution it is given is not graded, with a reason", async () => {
    expect(MAX_DEPTH_RATIO).toBe(1.5);
    const n = norm(ring(9, 40, 2, "240000000004"));
    const a = await analyzeHand(sourceFor(9), n);
    expect(a.status).toBe("skipped");
    expect(a.reason).toBe("no 9-seat solution near 40bb");
    expect(reasonText(a.reason!, tja)).toBe("9人の解には、有効スタック 40bb に近い深度がありません");
    // within 1.5 times of 100bb it is
    expect((await analyzeHand(sourceFor(9), norm(ring(9, 140, 2, "240000000005")))).status).toBe("ok");
  });

  it("heads-up hands are graded at the heads-up depth nearest their stack", async () => {
    const n = norm(H_HEADS_UP);
    expect(n.table).toBe(2);
    const a = await analyzeHand(sourceFor(2, 100), n);
    expect(a.solution).toBe("cash2max-100bb");
    expect(a.status).toBe("ok");
  });
});

describe("hands stored before the tables (REFACTOR_PLAN 3-6)", () => {
  /** a heads-up hand as it was stored before: on the 6-seat ids 4 (SB) and 5 (BB), without a table */
  function oldHeadsUp(): NormHand {
    const n = norm(H_HEADS_UP);
    const pad = <T,>(xs: T[], empty: T): T[] => [empty, empty, empty, empty, ...xs];
    const { table: _table, ...rest } = n;
    void _table;
    return {
      ...rest,
      heroSeat: n.heroSeat + 4,
      names: pad(n.names, null),
      stacks: pad(n.stacks, 0),
      actions: n.actions.map((a) => ({ ...a, seat: a.seat + 4 })),
      flop: null,
      shown: {},
    };
  }

  it("read as 6-seat hands: names, replay and grading on the 6-seat solution as before", async () => {
    const old = oldHeadsUp();
    expect(tableOfHand(old)).toBe(6);
    expect(handSeatNames(old)[old.heroSeat]).toBe("SB");
    expect(replaySteps(old)[0].bets).toEqual([0, 0, 0, 0, 0.5, 1]);
    const a = await analyzeHand(sourceFor(6), old);
    expect(a.solution).toBe("cash6max-100bb");
    expect(a.decisions.map((d) => [d.seat, d.spot])).toEqual([[4, "rfi"]]);
  });

  it("a seat is a seat of a table: the old 6-seat SB and the heads-up SB are told apart", async () => {
    // both opened; marked as mistakes here so that they count as weak spots and practice questions
    const missed = (h: StoredHand): StoredHand => ({ ...h, analysis: { ...h.analysis, decisions: h.analysis.decisions.map((d) => ({ ...d, evLoss: 0.5, grade: "mistake" as const })) } });
    const old = missed(await stored(oldHeadsUp(), sourceFor(6)));
    const hu = missed({ ...(await stored(norm(H_HEADS_UP))), id: "hu-new" });
    const list = [old, hu];
    expect(old.analysis.decisions).toHaveLength(1);
    expect(hu.analysis.decisions).toHaveLength(1);

    const all = { mistakesOnly: false, spot: null, sort: "recent" as const };
    expect(filterHands(list, { ...all, seat: 4 }).map((h) => h.id)).toEqual(["230000000004"]);
    expect(filterHands(list, { ...all, seat: 0, table: 2 }).map((h) => h.id)).toEqual(["hu-new"]);
    expect(filterHands(list, { ...all, seat: 0 }).map((h) => h.id)).toEqual([]);
    expect(filterHands(list, { ...all, seat: null }).map((h) => h.id).sort()).toEqual(["230000000004", "hu-new"]);

    expect(weakSpots(list, 10).map((w) => [w.table, w.seat, w.spot, w.n])).toEqual([
      [6, 4, "rfi", 1],
      [2, 0, "rfi", 1],
    ]);
    expect(mistakeSolution(list, 4)).toBe("cash6max-100bb");
    expect(mistakeSolution(list, 0, undefined, 2)).toBe("cash2max-100bb");
    expect(practiceItems(list, 30, 4).map((i) => i.pos)).toEqual([old.analysis.decisions[0].pos]);
    expect(practiceItems(list, 30, 0, undefined, undefined, 2).map((i) => i.pos)).toEqual([hu.analysis.decisions[0].pos]);
    expect(practiceItems(list, 30, 0)).toEqual([]);
  });
});
