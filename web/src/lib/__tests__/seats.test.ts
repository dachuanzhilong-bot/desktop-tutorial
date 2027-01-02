/**
 * Seats from the number of players (REFACTOR_PLAN step 2-5): the table state, spot types, action labels, the
 * post-flop order and the table layout follow manifest.players, with "the last two seats are the blinds (heads-up the
 * small blind is the button)". Small made-up manifests of 2 and 9 players; the shipped 6-max data keeps its meaning.
 */
import { describe, expect, it } from "vitest";
import { POSITIONS } from "../icm/model";
import { candidateNodes, DEFAULT_FILTER, pickNode } from "../practice/sampler";
import { allSeats, bbSeat, buttonSeat, postflopRank, sbSeat, seatNames, seatSpot, tableLayout } from "../solution/seats";
import { actionLabel, BB_SEAT, history, initialState, lineText, rfiNode, SB_SEAT, SEATS, spotType, stateAt } from "../solution/tree";
import { ActionKind, Terminal } from "../solution/types";
import type { ActionMeta, Manifest, NodeMeta } from "../solution/types";
import { NO_RAKE } from "../solution/rake";
import { loadManifest } from "./helpers";

const { Fold, Call, Raise, AllIn } = ActionKind;
type A = [kind: ActionKind, to: number, child: number, term?: Terminal];
const t = (k: string) => k;

/** a manifest from nodes given as [actor, actions]; parents are filled in from the children */
function fakeManifest(players: string[], spec: [actor: number, actions: A[]][]): Manifest {
  const nodes: NodeMeta[] = spec.map(([actor, acts], id) => ({
    id,
    actor,
    reach: 1,
    chunk: 0,
    parent: -1,
    parentAction: -1,
    actions: acts.map(([kind, to, child, term]): ActionMeta => ({ kind, to, child, term: term ?? (child >= 0 ? Terminal.None : Terminal.Fold) })),
  }));
  for (const n of nodes)
    n.actions.forEach((a, i) => {
      if (a.child >= 0) {
        nodes[a.child].parent = n.id;
        nodes[a.child].parentAction = i;
      }
    });
  return { format: 1, id: `fake-${players.length}`, players, stack: 100, blinds: [0.5, 1], rake: NO_RAKE, info: {}, chunks: [], nodes };
}

describe("seat names: the last two seats are the blinds, named from the back (BB, SB, BTN, CO, HJ, LJ), UTG first from six seats", () => {
  it("6 seats are the shipped table's: UTG HJ CO BTN SB BB, blinds 4 and 5, button 3", () => {
    const shipped = loadManifest();
    expect(seatNames(6)).toEqual(shipped.players);
    expect(seatNames(6)).toEqual(["UTG", "HJ", "CO", "BTN", "SB", "BB"]);
    expect([sbSeat(6), bbSeat(6), buttonSeat(6)]).toEqual([4, 5, 3]);
    // the 6-max defaults kept for places without a manifest are the same
    expect([...SEATS]).toEqual(shipped.players);
    expect([SB_SEAT, BB_SEAT]).toEqual([4, 5]);
  });

  it("2 seats: SB (also the button) and BB", () => {
    expect(seatNames(2)).toEqual(["SB", "BB"]);
    expect([sbSeat(2), bbSeat(2), buttonSeat(2)]).toEqual([0, 1, 0]);
  });

  it("9 seats: UTG UTG+1 UTG+2 LJ HJ CO BTN SB BB, blinds 7 and 8, button 6", () => {
    expect(seatNames(9)).toEqual(["UTG", "UTG+1", "UTG+2", "LJ", "HJ", "CO", "BTN", "SB", "BB"]);
    expect([sbSeat(9), bbSeat(9), buttonSeat(9)]).toEqual([7, 8, 6]);
  });

  it("every table size of 2 to 9 is named as the ICM screen names it", () => {
    for (let n = 2; n <= 9; n++) expect(seatNames(n), `${n} seats`).toEqual(POSITIONS[n]);
  });

  it("a table needs two seats", () => {
    expect(() => seatNames(1)).toThrow();
    expect(() => seatNames(2.5)).toThrow();
  });
});

describe("post-flop order: SB, BB, then seat 0 ... the button; heads-up the big blind first", () => {
  it("6 seats keep the order the hand analysis used (SB, BB, UTG, HJ, CO, BTN)", () => {
    expect(allSeats(6).map((s) => postflopRank(s, 6))).toEqual([2, 3, 4, 5, 0, 1]);
  });
  it("2 seats: BB acts first, SB (the button) last", () => {
    expect(allSeats(2).map((s) => postflopRank(s, 2))).toEqual([1, 0]);
  });
  it("9 seats: SB first, BTN last, and every seat has its own rank", () => {
    const r = allSeats(9).map((s) => postflopRank(s, 9));
    expect(r).toEqual([2, 3, 4, 5, 6, 7, 8, 0, 1]);
    expect(r[buttonSeat(9)]).toBe(8);
  });
});

describe("heads-up (2 players): SB = BTN acts first preflop, BB last", () => {
  // 0 SB: fold | limp -> 1 | open 2.5 -> 2
  // 1 BB after the limp: check (flop) | raise 4 -> 3
  // 2 BB vs the open: fold | call (flop) | 3-bet 9 -> 4
  // 3 SB vs the raise after its limp: fold | call
  // 4 SB vs the 3-bet: fold | call | 4-bet 22 -> 5
  // 5 BB vs the 4-bet: fold | all-in
  const m = fakeManifest(seatNames(2), [
    [0, [[Fold, 0, -1], [Call, 1, 1], [Raise, 2.5, 2]]],
    [1, [[Call, 1, -1, Terminal.Flop], [Raise, 4, 3]]],
    [1, [[Fold, 0, -1], [Call, 2.5, -1, Terminal.Flop], [Raise, 9, 4]]],
    [0, [[Fold, 0, -1], [Call, 4, -1, Terminal.Flop]]],
    [0, [[Fold, 0, -1], [Call, 9, -1, Terminal.Flop], [Raise, 22, 5]]],
    [1, [[Fold, 0, -1], [AllIn, 100, -1, Terminal.AllIn]]],
  ]);

  it("stateAt: the blinds are posted by seats 0 and 1, the state has two seats", () => {
    expect(initialState(m)).toEqual({ inv: [0.5, 1], folded: [false, false], pot: 1.5, cur: 1, level: 0, lastRaiser: null, callers: [], limped: false });
    expect(stateAt(m, 0)).toEqual(initialState(m));
    expect(stateAt(m, 1)).toMatchObject({ inv: [1, 1], pot: 2, cur: 1, level: 0, limped: true });
    expect(stateAt(m, 2)).toMatchObject({ inv: [2.5, 1], pot: 3.5, cur: 2.5, level: 1, lastRaiser: 0 });
    expect(stateAt(m, 5)).toMatchObject({ inv: [22, 9], pot: 31, cur: 22, level: 3, lastRaiser: 0 });
  });

  it("spotType: SB first in is RFI, BB after the limp is the limp spot, then vs open / 3-bet / 4-bet", () => {
    expect(m.nodes.map((n) => spotType(m, n.id))).toEqual(["rfi", "limp", "vsOpen", "vsOpen", "vs3bet", "vs4bet"]);
  });

  it("the big blind checks, the small blind limps; the line names the seats", () => {
    const call = m.nodes[1].actions[0];
    expect(actionLabel(call, 1, stateAt(m, 1), t)).toBe("act.check");
    expect(actionLabel(m.nodes[0].actions[1], 0, stateAt(m, 0), t)).toBe("act.limp");
    expect(lineText(m, 5, t)).toBe("SB act.raise 2.5 · BB act.raise 9 · SB act.raise 22");
    expect(rfiNode(m, 0)).toBe(0);
  });
});

describe("9 players: seats 7 (SB) and 8 (BB) post the blinds", () => {
  // 0 UTG: fold -> 1 | open 2.5 -> 9
  // 1..6 fold to the next seat (6 = BTN: fold -> 7 | open 2.5 -> 12)
  // 7 SB: fold | limp -> 8
  // 8 BB after the limp: check (flop) | raise 4 (ends, for the test)
  // 9 UTG+1 vs the UTG open: fold | call -> 10
  // 10 UTG+2 after open and call: fold | squeeze 11 -> 11
  // 11 LJ vs the squeeze with a caller before it: fold
  // 12 SB vs the BTN open: fold
  const folds = (next: number): A => [Fold, 0, next];
  const m = fakeManifest(seatNames(9), [
    [0, [folds(1), [Raise, 2.5, 9]]],
    [1, [folds(2)]],
    [2, [folds(3)]],
    [3, [folds(4)]],
    [4, [folds(5)]],
    [5, [folds(6)]],
    [6, [folds(7), [Raise, 2.5, 12]]],
    [7, [[Fold, 0, -1], [Call, 1, 8]]],
    [8, [[Call, 1, -1, Terminal.Flop], [Raise, 4, -1, Terminal.Fold]]],
    [1, [[Fold, 0, -1], [Call, 2.5, 10]]],
    [2, [[Fold, 0, -1], [Raise, 11, 11]]],
    [3, [[Fold, 0, -1]]],
    [7, [[Fold, 0, -1]]],
  ]);

  it("stateAt: nine seats, the blinds at 7 and 8", () => {
    const s0 = initialState(m);
    expect(s0.inv).toEqual([0, 0, 0, 0, 0, 0, 0, 0.5, 1]);
    expect(s0.folded).toEqual(new Array(9).fill(false));
    expect(stateAt(m, 8)).toMatchObject({ inv: [0, 0, 0, 0, 0, 0, 0, 1, 1], pot: 2, level: 0, limped: true });
    expect(stateAt(m, 8).folded).toEqual([true, true, true, true, true, true, true, false, false]);
    expect(stateAt(m, 11)).toMatchObject({ inv: [2.5, 2.5, 11, 0, 0, 0, 0, 0.5, 1], pot: 17.5, cur: 11, level: 2, lastRaiser: 2 });
    expect(history(m, 12).map((h) => h.actor)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("spotType: RFI from every seat, the BB after a SB limp, vs open, squeeze and vs squeeze", () => {
    expect(allSeats(8).map((s) => spotType(m, rfiNode(m, s)!))).toEqual(new Array(8).fill("rfi"));
    expect(spotType(m, 8)).toBe("limp");
    expect(spotType(m, 9)).toBe("vsOpen");
    expect(spotType(m, 10)).toBe("squeeze");
    expect(spotType(m, 11)).toBe("vsSqueeze");
    expect(spotType(m, 12)).toBe("vsOpen");
  });

  it("the big blind (seat 8) checks after a limp, not seat 5", () => {
    expect(actionLabel(m.nodes[8].actions[0], 8, stateAt(m, 8), t)).toBe("act.check");
    expect(actionLabel(m.nodes[7].actions[1], 7, stateAt(m, 7), t)).toBe("act.limp");
    expect(lineText(m, 9, t)).toBe("UTG act.raise 2.5");
  });
});

describe("behind an open and a 3-bet: a decision of its own (REFACTOR_PLAN 6-11)", () => {
  // 0 UTG: open 2.5 -> 1
  // 1 HJ: 3-bet 7.5 -> 2 | call -> 7
  // 2 CO (has put nothing in): fold -> 3 | 4-bet 17.5
  // 3 BTN folds, 4 SB folds, 5 BB (only its blind): fold -> 6 | 4-bet
  // 6 UTG, which opened, against the 3-bet: fold | 4-bet
  // 7 CO after open and call: squeeze 12 -> 8
  // 8 BTN behind the squeeze: fold | raise
  const m = fakeManifest(seatNames(6), [
    [0, [[Raise, 2.5, 1]]],
    [1, [[Call, 2.5, 7], [Raise, 7.5, 2]]],
    [2, [[Fold, 0, 3], [Raise, 17.5, -1, Terminal.Fold]]],
    [3, [[Fold, 0, 4]]],
    [4, [[Fold, 0, 5]]],
    [5, [[Fold, 0, 6], [Raise, 17.5, -1, Terminal.Fold]]],
    [0, [[Fold, 0, -1], [Raise, 21, -1, Terminal.Fold]]],
    [2, [[Raise, 12, 8]]],
    [3, [[Fold, 0, -1], [Raise, 30, -1, Terminal.Fold]]],
  ]);

  it("spotType: who has only posted a blind or nothing is not the one that got 3-bet", () => {
    expect([2, 5].map((id) => spotType(m, id))).toEqual(["vs3betCold", "vs3betCold"]);
    expect(spotType(m, 6)).toBe("vs3bet");
    expect(spotType(m, 8), "a squeeze is a squeeze for everybody").toBe("vsSqueeze");
  });

  it("the free practice asks them a quarter as often as others that come up as often: nearly every hand folds", () => {
    const even = { ...m, nodes: m.nodes.map((n) => ({ ...n, reach: 0.01 })) };
    const nodes = candidateNodes(even, DEFAULT_FILTER);
    expect(nodes).toEqual([1, 2, 5, 6, 8]);
    // the picker's weights, from where the next node begins on [0, 1)
    const first = (f: typeof DEFAULT_FILTER, id: number) => {
      let n = 0;
      for (let i = 0; i < 1000; i++) if (pickNode(even, nodes, f, () => (i + 0.5) / 1000) === id) n++;
      return n / 1000;
    };
    expect(first(DEFAULT_FILTER, 2) / first(DEFAULT_FILTER, 6)).toBeCloseTo(0.25, 1);
    // but they are asked as they come when they are what one wants to practise
    const only = { ...DEFAULT_FILTER, spots: ["vs3betCold" as const] };
    expect(candidateNodes(even, only)).toEqual([2, 5]);
  });
});

describe("table layout (components/PokerTable.tsx): seats from their number, the hero at the bottom", () => {
  it("6 seats sit exactly where the 6-seat table put them (but for the hero's chips)", () => {
    const old = (k: number) => {
      const a = (90 + k * 60) * (Math.PI / 180);
      return { x: 50 + 41 * Math.cos(a), y: 44 + 33 * Math.sin(a) };
    };
    tableLayout(6).forEach((p, k) => {
      expect(p.x).toBe(old(k).x);
      expect(p.y).toBe(old(k).y);
      if (k === 0) expect([p.betX, p.betY]).toEqual([72, 86]); // beside its box; [72, 62] was on the box of seat 5
      // the seat across from the hero: its chips beside it (next test)
      else if (k === 3) expect([p.betX, p.betY]).toEqual([p.x + 17, p.y + 5]);
      else expect([p.betX, p.betY]).toEqual([50 + (p.x - 50) * 0.55, 42 + (p.y - 42) * 0.55]);
    });
  });

  it.each([2, 6])("%i seats: the chips of the seat across from the hero are beside its box, not under it where its last action is", (n) => {
    const p = tableLayout(n)[n / 2];
    expect(p.x).toBeCloseTo(50);
    expect(p.betX - p.x).toBeGreaterThanOrEqual(15); // right of the box (about 15% of the table wide)
    expect(Math.abs(p.betY - p.y)).toBeLessThanOrEqual(6); // at the height of the box
  });

  it.each([2, 8, 9, 10])("%i seats: one spot per seat, the hero at the bottom centre, the others clockwise and (but for 9 seats) evenly spaced", (n) => {
    const layout = tableLayout(n);
    expect(layout).toHaveLength(n);
    expect(layout[0].x).toBeCloseTo(50);
    expect(layout[0].y).toBeCloseTo(77);
    const angles = layout.map((p) => Math.atan2((p.y - 44) / 33, (p.x - 50) / 41));
    for (let k = 1; k < n; k++) {
      const step = (((angles[k] - angles[k - 1]) * 180) / Math.PI + 360) % 360;
      // 9 seats have spots of their own (next tests): clockwise, and none far from the even step of 40 degrees
      if (n === 9) expect(Math.abs(step - 40), `seat ${k}: ${step}`).toBeLessThan(30);
      else expect(step).toBeCloseTo(360 / n);
    }
    // no two seats on the same spot
    expect(new Set(layout.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`)).size).toBe(n);
  });

  it("9 seats: the two sides mirror each other", () => {
    const layout = tableLayout(9);
    for (let k = 1; k < 9; k++) expect([layout[9 - k].x, layout[9 - k].y, layout[9 - k].betX, layout[9 - k].betY]).toEqual([100 - layout[k].x, layout[k].y, 100 - layout[k].betX, layout[k].betY]);
  });

  /** what components/PokerTable.tsx draws, in px [width, height]; the last action with the space above it */
  const COMPACT = { backs: [42, 28], hero: [87, 59], box: [50, 32], said: [52, 12, 3.5], chips: [50, 20], pot: [52, 42, 0.4] };
  const REGULAR = { backs: [58, 40], hero: [87, 59], box: [58, 40], said: [56, 13, 3.5], chips: [59, 20], pot: [52, 42, 0.36] };
  /** above the result of an answer */
  const SMALL = { ...COMPACT, hero: [68, 48] };
  /**
   * What lies over what on a table: each seat has its card backs (none when it has folded), its box and perhaps its last
   * action, centred on its spot one above the other; the hero the hole cards instead of the backs; the chips lie on their
   * own spots; the pot is in the middle. At 2 and 6 seats the boxes are larger, and long chips may touch the edge of their
   * own seat's box or cards, not its texts.
   */
  it.each([
    [9, "an iPhone SE in Safari", 343, 267, COMPACT],
    [9, "iPhones 375px wide", 343, 300, COMPACT],
    [9, "iPhones 393px wide", 361, 316, COMPACT],
    [9, "phones 360px wide", 328, 287, COMPACT],
    ...[2, 6].flatMap(
      (n) =>
        [
          [n, "an iPhone SE in Safari", 343, 267, COMPACT],
          [n, "iPhones 375px wide", 343, 300, REGULAR],
          [n, "iPhones 393px wide", 361, 316, REGULAR],
          [n, "phones 360px wide", 328, 287, COMPACT],
          [n, "the result of an answer", 272, 238, SMALL],
        ] as [number, string, number, number, typeof COMPACT][],
    ),
  ])("%i seats on %s (a table of %i x %i): no box, card, last action or chips lie over another", (n, _, w, h, px) => {
    type Box = { what: string; l: number; t: number; r: number; b: number };
    const box = (what: string, cx: number, t: number, [bw, bh]: number[]): Box => ({ what, l: cx - bw / 2, r: cx + bw / 2, t, b: t + bh });
    const seat = (k: number, said: boolean, folded = false): Box[] => {
      const p = tableLayout(n)[k];
      const cx = (p.x / 100) * w;
      const [cards, gap] = k ? [px.backs, 2] : [px.hero, 4];
      const name = folded ? 0 : cards[1] + gap;
      const height = name + px.box[1] + (said ? px.said[1] + px.said[2] + 1.5 : 0);
      const t = (p.y / 100) * h - height / 2;
      return [
        ...(folded ? [] : [box(`cards of ${k}`, cx, t, cards)]),
        box(`box of ${k}`, cx, t + name, px.box),
        ...(said ? [box(`last action of ${k}`, cx, t + name + px.box[1] + px.said[2], px.said)] : []),
      ];
    };
    const chips = tableLayout(n).map((p, k) => box(`chips of ${k}`, (p.betX / 100) * w, (p.betY / 100) * h - px.chips[1] / 2, px.chips));
    const pot = box("pot", w / 2, px.pot[2] * h - px.pot[1] / 2, px.pot);
    const own = (a: Box, b: Box) => n < 9 && b.what === `chips of ${a.what.match(/\d$/)}` && !a.what.startsWith("last");
    const over = (a: Box, b: Box) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > (own(a, b) ? 8 : 2) && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 2;
    const faults = new Set<string>();
    const check = (as: Box[], bs: Box[]) => as.forEach((a) => bs.forEach((b) => over(a, b) && faults.add(`${a.what} / ${b.what}`)));
    // (a seat that has folded: its box and the word lie higher; the hero answers, so it has not)
    const looks = (k: number) => [seat(k, false), seat(k, true), ...(k ? [seat(k, false, true), seat(k, true, true)] : [])];
    for (let k = 0; k < n; k++)
      for (const a of looks(k)) {
        for (let j = k + 1; j < n; j++) for (const b of looks(j)) check(a, b);
        // (a seat's own chips are gone when it folds)
        check(a, [...chips.filter((_, j) => j !== k || a.some((x) => x.what.startsWith("cards"))), pot]);
        for (const b of a.filter((x) => !x.what.startsWith("cards"))) if (b.l < 0 || b.r > w || b.b > h) faults.add(`${b.what} leaves the table`);
      }
    chips.forEach((c, k) => check([c], [...chips.slice(k + 1), pot]));
    expect([...faults]).toEqual([]);
  });

  it("9 seats: the hero's chips sit between the hole cards and the pot, away from every other seat", () => {
    const layout = tableLayout(9);
    expect([layout[0].betX, layout[0].betY]).toEqual([50, 52.5]);
    // beside the hole cards is where the chips of the seat before the hero lie at 9 seats
    expect(Math.hypot(layout[8].betX - 72, layout[8].betY - 62)).toBeLessThan(10);
    for (const p of layout.slice(1)) expect(Math.hypot(p.x - layout[0].betX, p.y - layout[0].betY), `${p.x},${p.y}`).toBeGreaterThan(20);
  });

  it("heads-up the opponent sits opposite the hero, whichever seat the hero has", () => {
    const layout = tableLayout(2);
    for (const hero of [0, 1]) {
      expect(seatSpot(layout, hero, hero).y).toBeCloseTo(77);
      expect(seatSpot(layout, 1 - hero, hero).x).toBeCloseTo(50);
      expect(seatSpot(layout, 1 - hero, hero).y).toBeCloseTo(11);
    }
  });

  it("9 seats: the hero's spot is the bottom one, the seat after the hero is next clockwise", () => {
    const layout = tableLayout(9);
    for (const hero of allSeats(9)) {
      expect(seatSpot(layout, hero, hero)).toBe(layout[0]);
      expect(seatSpot(layout, (hero + 1) % 9, hero)).toBe(layout[1]);
      expect(seatSpot(layout, (hero + 8) % 9, hero)).toBe(layout[8]);
    }
  });
});
