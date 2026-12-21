/**
 * A stored hand as a list of steps to play back one at a time (REFACTOR_PLAN 5-8, docs/17 G7): the blinds, every
 * action, each street's cards and the result, with the pot, the bets and the stacks after each step. Built from the
 * stored `NormHand` only, so hands imported before this screen existed replay too.
 *
 * Amounts are in big blinds. The small blind is taken as 0.5bb and antes are not stored, so a preflop pot can be off by
 * those; from the flop on, the pot and the stacks are the ones stored with the hand (`hand.flop`), which include them.
 */
import type { NormAction, NormHand } from "./normalize";

export type ReplayStepKind = "blinds" | "deal" | "action" | "end";

export interface ReplayStep {
  kind: ReplayStepKind;
  /** 0 preflop, 1 flop, 2 turn, 3 river */
  street: number;
  /** the action of this step ("action" steps only) */
  action: NormAction | null;
  /** board cards dealt so far */
  board: number[];
  /** everything in the middle, including this street's bets (bb) */
  pot: number;
  /** this street's bets by seat (bb) */
  bets: number[];
  /** chips behind by seat (bb) */
  stacks: number[];
  folded: boolean[];
  /** each seat's last action on this street (shown next to the seat) */
  last: (NormAction | null)[];
  /**
   * the hero's preflop action of this step, counted from 0 in the order of the hand: the graded decisions of the
   * analysis are in that order (`analysis.decisions[decision]`, when that many were graded)
   */
  decision: number | null;
}

const SB = 0.5;
const BOARD_AT = [0, 3, 4, 5];

export function replaySteps(hand: NormHand): ReplayStep[] {
  const seats = hand.names.length;
  const present = hand.names.map((n) => n !== null);
  const stacks = hand.stacks.map((s, i) => (present[i] ? s : 0));
  const bets = new Array<number>(seats).fill(0);
  const folded = present.map((p) => !p);
  let last: (NormAction | null)[] = new Array(seats).fill(null);
  let pot = 0;
  let street = 0;
  let heroPre = 0;
  const steps: ReplayStep[] = [];
  const push = (kind: ReplayStepKind, action: NormAction | null, decision: number | null = null) =>
    steps.push({ kind, street, action, board: hand.board.slice(0, Math.min(BOARD_AT[street], hand.board.length)), pot, bets: [...bets], stacks: [...stacks], folded: [...folded], last: [...last], decision });
  const put = (seat: number, chips: number) => {
    const c = Math.max(0, Math.min(chips, stacks[seat]));
    stacks[seat] -= c;
    bets[seat] += c;
    pot += c;
  };

  // the blinds: the last two seats of the hand's table (6 seats: 4 and 5; heads-up: 0 and 1. normalize.ts)
  if (present[seats - 2]) put(seats - 2, SB);
  if (present[seats - 1]) put(seats - 1, 1);
  push("blinds", null);

  const deal = (to: number) => {
    while (street < to && BOARD_AT[street + 1] <= hand.board.length) {
      street++;
      bets.fill(0);
      last = new Array(seats).fill(null);
      // the flop as stored with the hand: its pot and stacks include antes and the real small blind
      if (street === 1 && hand.flop) {
        pot = hand.flop.pot;
        hand.flop.stacks.forEach((s, i) => (stacks[i] = present[i] ? s : 0));
      }
      push("deal", null);
    }
  };

  for (const a of hand.actions) {
    if (a.street !== street) deal(a.street);
    if (a.seat < 0 || a.seat >= seats || !present[a.seat]) continue;
    if (a.kind === "fold") folded[a.seat] = true;
    else if (a.kind === "call") put(a.seat, a.bb);
    else if (a.kind === "bet" || a.kind === "raise") put(a.seat, a.bb - bets[a.seat]);
    last[a.seat] = a;
    const decision = a.street === 0 && a.seat === hand.heroSeat ? heroPre++ : null;
    push("action", a, decision);
  }
  // all-in or not, the rest of the board was dealt
  deal(3);
  push("end", null);
  return steps;
}

/** the address of a hand's replay (`#h=<hand id>`) */
export const replayHref = (id: string) => `/analyze/replay/#h=${encodeURIComponent(id)}`;

/** the hand id of a replay address, or null */
export function replayHandId(hash: string): string | null {
  const m = /(?:^#|&)h=([^&]+)/.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]) || null;
  } catch {
    return null;
  }
}
