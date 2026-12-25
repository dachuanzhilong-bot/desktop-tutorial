"use client";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { Card } from "@/lib/poker/hands";
import { buttonSeat, seatSpot, tableLayout } from "@/lib/solution/seats";
import { fmtBB } from "@/lib/solution/tree";
import type { PublicState } from "@/lib/solution/types";
import { FlippingCard } from "./FlippingCard";
import { CardBack, PlayingCard } from "./PlayingCard";

/** what a seat did last: "Raise" to "2.5"; without an amount for a check or a fold */
export interface LastAction {
  name: string;
  amount?: string;
}

interface Props {
  seats: readonly string[];
  hero: number;
  state: PublicState;
  stack: number;
  /** seat currently to act */
  actor: number | null;
  lastAction: (LastAction | null)[];
  heroCards: [Card, Card] | null;
  /** the button's seat; by default the one of a table of seats.length (lib/solution/seats.ts) */
  dealer?: number;
  potLabel: string;
  /** chips behind by seat, when the seats started with different stacks (the replay of a hand); default `stack` minus the bet */
  stacks?: number[];
  /** cards shown at showdown by seat */
  shown?: (readonly [Card, Card] | null)[];
  /** seats nobody sits on: not drawn */
  absent?: boolean[];
  /** the table is drawn small (above the result of an answer) */
  small?: boolean;
  /** as tall as its place (globals.css .play-table) instead of 7/8 of its width */
  fill?: boolean;
}

export function PokerTable({ seats, hero, state, stack, actor, lastAction, heroCards, dealer, potLabel, stacks, shown, absent, small = false, fill = false }: Props) {
  const reduce = useReducedMotion();
  const n = seats.length;
  // where each seat and its bet sit: from the number of seats, the hero at the bottom (lib/solution/seats.ts)
  const layout = tableLayout(n);
  const button = dealer ?? buttonSeat(n);
  // eight or more seats (the 9-seat table, REFACTOR_PLAN 3-6) and those of a small table sit closer together: smaller
  // boxes, card backs and labels; so do those of a table on a low screen (`short:`, globals.css)
  const compact = n >= 8 || small;
  return (
    <div className={`felt relative mx-auto w-full max-w-md rounded-[2.8rem] [container:preflop-table/size] ${fill ? "" : "aspect-[4/3.5]"}`} role="group" aria-label={`Table, ${potLabel} ${fmtBB(state.pot)}bb`}>
      {/* pot; a little lower at eight or more seats, so the chips of the two top seats do not cover its label, and
          heads-up, where the opponent sits straight across with its cards and its last action over the pot */}
      <div className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 text-center ${compact || n === 2 ? "top-[40%]" : "top-[36%] short:top-[40%]"}`}>
        <div className="text-[0.7rem] font-semibold tracking-wide text-white/70">{potLabel}</div>
        <motion.div key={state.pot} initial={reduce ? false : { scale: 1.25 }} animate={{ scale: 1 }} className="text-xl font-extrabold text-white" aria-live="polite">
          {fmtBB(state.pot)}
          <span className="text-xs font-semibold"> bb</span>
        </motion.div>
      </div>

      {Array.from({ length: n }, (_, i) => {
        if (absent?.[i]) return null;
        const p = seatSpot(layout, i, hero);
        const bet = state.inv[i];
        const folded = state.folded[i];
        const isHero = i === hero;
        const said = lastAction[i];
        // bets sit between the seat and the pot; the hero's chips go beside the hole cards
        const toCenter = { x: p.betX, y: p.betY };
        return (
          <div key={i}>
            {/* bet chips, over the boxes: a long amount ("13.5") reaches the edge of the next seat */}
            <AnimatePresence>
              {bet > 0 && !folded && (
                <motion.div
                  key={`bet-${i}-${bet}`}
                  data-testid={`bet-${i}`}
                  className={`absolute flex -translate-x-1/2 -translate-y-1/2 z-30 items-center gap-1 whitespace-nowrap rounded-full bg-black/55 py-0.5 font-bold text-white ${compact ? "px-1.5 text-[0.65rem]" : "px-2 text-xs short:px-1.5 short:text-[0.65rem]"}`}
                  initial={reduce ? false : { left: `${p.x}%`, top: `${p.y}%`, opacity: 0, scale: 0.6 }}
                  animate={{ left: `${toCenter.x}%`, top: `${toCenter.y}%`, opacity: 1, scale: 1 }}
                  exit={reduce ? undefined : { opacity: 0, scale: 0.6 }}
                  transition={{ type: "spring", stiffness: 260, damping: 24 }}
                >
                  <span aria-hidden className="inline-block h-3 w-3 shrink-0 rounded-full border-2 border-dashed border-white bg-accent" />
                  {fmtBB(bet)}
                </motion.div>
              )}
            </AnimatePresence>
            {/* seat */}
            <div className="absolute z-20 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap text-center" style={{ left: `${p.x}%`, top: `${p.y}%` }}>
              {!isHero && shown?.[i] ? (
                <div className="mb-0.5 flex justify-center gap-0.5">
                  <PlayingCard card={shown[i]![0]} size="sm" />
                  <PlayingCard card={shown[i]![1]} size="sm" />
                </div>
              ) : (
                !isHero &&
                !folded && (
                  <div className="mb-0.5 flex justify-center gap-0.5" aria-hidden>
                    <CardBack size={compact ? "xs" : "sm"} />
                    <CardBack size={compact ? "xs" : "sm"} />
                  </div>
                )
              )}
              {isHero && heroCards && (
                <div className="mb-1 flex justify-center gap-1">
                  <FlippingCard card={heroCards[0]} size={small ? "sm" : "tbl"} delay={0.05} />
                  <FlippingCard card={heroCards[1]} size={small ? "sm" : "tbl"} delay={0.16} />
                </div>
              )}
              <div
                className={`relative mx-auto inline-block rounded-control border leading-tight shadow ${compact ? "min-w-[3rem] px-1 py-0.5" : "min-w-[3.6rem] px-2 py-1 short:min-w-[3rem] short:px-1 short:py-0.5"} ${
                  actor === i ? "border-accent bg-surface text-ink ring-2 ring-accent" : "border-white/20 bg-black/55 text-white"
                } ${folded ? "opacity-40" : ""}`}
              >
                <div className={`font-extrabold ${compact ? "text-[0.68rem]" : "text-xs short:text-[0.68rem]"}`}>{seats[i]}</div>
                <div className={`font-semibold opacity-85 ${compact ? "text-[0.62rem]" : "text-[0.68rem] short:text-[0.62rem]"}`}>{fmtBB(Math.max(0, stacks ? stacks[i] : stack - bet))}</div>
                {i === button && (
                  <span aria-label="Dealer" className="absolute -right-2 -top-2 grid h-5 w-5 place-items-center rounded-full bg-white text-[0.65rem] font-extrabold text-black shadow">
                    D
                  </span>
                )}
              </div>
              <AnimatePresence mode="wait">
                {/* on a crowded table there is no room for more than a word: the chips beside the seat show the amount, and
                    the dimmed box a fold */}
                {said && !(compact && folded) && (
                  <motion.div
                    key={`${said.name} ${said.amount ?? ""}`}
                    initial={reduce ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduce ? undefined : { opacity: 0 }}
                    className={`mt-0.5 font-bold text-white drop-shadow ${compact ? "text-[0.62rem]" : `text-[0.68rem] short:text-[0.62rem] ${folded ? "short:hidden" : ""}`}`}
                  >
                    {said.name}
                    {said.amount && !(compact && bet > 0) && <span className={bet > 0 ? "short:hidden" : ""}> {said.amount}</span>}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        );
      })}
    </div>
  );
}
