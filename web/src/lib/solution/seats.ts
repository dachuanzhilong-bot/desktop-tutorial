/**
 * Seats of a preflop solution, from its number of players (REFACTOR_PLAN step 2-5, ARCHITECTURE problem F).
 *
 * The rule, for any table size n = manifest.players.length:
 *   - seats are numbered in preflop acting order: seat 0 acts first, seat n-1 last;
 *   - the last two seats are the blinds: SB = n-2, BB = n-1;
 *   - the button sits just before the small blind (n-3); heads-up (n = 2) the small blind is the button (seat 0);
 *   - after the flop the small blind acts first and the button last; heads-up the big blind acts first.
 *
 * Seat names are counted from the back: BB, SB, BTN, CO, HJ, LJ; a table of six or more starts with UTG, and the seats
 * between UTG and the named ones are UTG+1, UTG+2, ... So 6 seats are UTG HJ CO BTN SB BB (the shipped solutions),
 * 2 are SB BB, 9 are UTG UTG+1 UTG+2 LJ HJ CO BTN SB BB. The screens show the manifest's own names (manifest.players);
 * these are for places that only know the number of seats.
 *
 * Seat numbers are what records store (Attempt.seat), so for 6 seats they keep their meaning: 0 = UTG ... 5 = BB.
 */

/** names of the seats from the back of the table, big blind first */
const FROM_BACK = ["BB", "SB", "BTN", "CO", "HJ", "LJ"] as const;

/** names of the seats of an n-player table, in preflop acting order (see the rule above) */
export function seatNames(n: number): string[] {
  if (!Number.isInteger(n) || n < 2) throw new Error(`a table has at least two seats, not ${n}`);
  if (n <= 5) return FROM_BACK.slice(0, n).reverse();
  // six or more: UTG first, then UTG+1 ... and at most the six named back seats (a 6-seat table has no LJ)
  const back = Math.min(FROM_BACK.length, n - 1);
  const front = Array.from({ length: n - back }, (_, i) => (i === 0 ? "UTG" : `UTG+${i}`));
  return [...front, ...FROM_BACK.slice(0, back).reverse()];
}

/** the small blind's seat: the second to last */
export const sbSeat = (n: number): number => n - 2;
/** the big blind's seat: the last */
export const bbSeat = (n: number): number => n - 1;
/** the button's seat: just before the small blind; heads-up the small blind itself */
export const buttonSeat = (n: number): number => (n === 2 ? 0 : n - 3);
/** every seat number of an n-player table, in acting order */
export const allSeats = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

/** order of acting after the flop (0 acts first): SB, BB, then seat 0 ... the button; heads-up BB, then SB (the button) */
export function postflopRank(seat: number, n: number): number {
  if (n === 2) return 1 - seat;
  return (seat - sbSeat(n) + n) % n;
}

/** where one seat sits on the table oval, in % of the table's box */
export interface SeatSpot {
  /** the seat's centre */
  x: number;
  y: number;
  /** where its bet chips sit, between the seat and the pot */
  betX: number;
  betY: number;
}

/** centre and radii (in %) of the oval the seats sit on */
const OVAL = { cx: 50, cy: 44, rx: 41, ry: 33 } as const;
/** centre the bets move towards, and how far from the seat towards it they go */
const BET = { cx: 50, cy: 42, pull: 0.55 } as const;
/**
 * the hero's chips go to the right of its box, like those of the seat across. Beside the hole cards they lay on the box of
 * the next seat (6 seats, on every phone), right under that seat's own chips
 */
const HERO_BET = { x: 72, y: 86 } as const;
/** eight or more seats: a seat sits beside the hole cards, so the hero's chips go between the hole cards and the pot */
const HERO_BET_CROWDED = { x: 50, y: 55 } as const;
/**
 * The 9-seat table: the hero and the seats 1 to 4 clockwise (5 to 8 mirror them): one seat at each side, four along the
 * top, two beside the hero. Evenly around the oval, like the other tables, the seats at the sides were so close on a phone
 * that the cards of one lay over the stack or the last action of the next. These spots came out of a search for the least
 * overlap of all that is drawn, at six table sizes (2026-12-24); seats.test.ts and e2e/fit.spec.ts watch it.
 */
const NINE: readonly SeatSpot[] = [
  { x: 50, y: 77, betX: 50, betY: 52.5 },
  { x: 26.5, y: 81, betX: 28, betY: 60 },
  { x: 9, y: 58, betX: 26, betY: 46.5 },
  { x: 13.5, y: 14, betX: 11.5, betY: 34.5 },
  { x: 36, y: 14, betX: 31, betY: 34.5 },
];
/**
 * the seat straight across from the hero (an even number of seats): its chips go to the right of its box, because
 * between it and the pot they covered the seat's last action ("Raise 2.5")
 */
const ACROSS_BET = { dx: 17, dy: 5 } as const;

/**
 * Seat spots of an n-seat table as seen by the hero: index k = k seats clockwise from the hero, the hero (k = 0) at the
 * bottom centre and the others evenly spaced around the oval (9 seats: NINE). Used by components/PokerTable.tsx.
 */
export function tableLayout(n: number): SeatSpot[] {
  if (n === 9) return Array.from({ length: 9 }, (_, k) => (k < 5 ? NINE[k] : { ...NINE[9 - k], x: 100 - NINE[9 - k].x, betX: 100 - NINE[9 - k].betX }));
  const step = 360 / n;
  return Array.from({ length: n }, (_, k) => {
    const a = (90 + k * step) * (Math.PI / 180);
    const x = OVAL.cx + OVAL.rx * Math.cos(a);
    const y = OVAL.cy + OVAL.ry * Math.sin(a);
    const across = n % 2 === 0 && k === n / 2;
    const bet =
      k === 0
        ? n >= 8
          ? { betX: HERO_BET_CROWDED.x, betY: HERO_BET_CROWDED.y }
          : { betX: HERO_BET.x, betY: HERO_BET.y }
        : across
          ? { betX: x + ACROSS_BET.dx, betY: y + ACROSS_BET.dy }
          : { betX: BET.cx + (x - BET.cx) * BET.pull, betY: BET.cy + (y - BET.cy) * BET.pull };
    return { x, y, ...bet };
  });
}

/** spot of seat `seat` on an n-seat table whose hero sits at seat `hero` */
export const seatSpot = (layout: readonly SeatSpot[], seat: number, hero: number): SeatSpot => layout[(seat - hero + layout.length) % layout.length];
