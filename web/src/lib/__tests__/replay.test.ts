/** a stored hand played back step by step (lib/analyze/replay.ts; REFACTOR_PLAN 5-8, docs/17 G7) */
import { describe, expect, it } from "vitest";
import { analyzeHand } from "../analyze/match";
import { normalizeHand } from "../analyze/normalize";
import type { NormHand } from "../analyze/normalize";
import { parseHandHistory } from "../analyze/parse";
import { replayHandId, replayHref, replaySteps } from "../analyze/replay";
import type { ReplayStep } from "../analyze/replay";
import { ActionKind } from "../solution/types";
import { H_ALLIN, H_BAD_3BET, H_CO_OPEN, H_HEADS_UP, H_ODD_NAMES } from "./fixtures/hands";
import { loadManifest, loadNode, sourceFor } from "./helpers";

const norm = (t: string): NormHand => {
  const n = normalizeHand(parseHandHistory(t).hands[0]);
  if ("reason" in n) throw new Error(n.reason);
  return n;
};
const kinds = (s: ReplayStep[]) => s.map((x) => (x.kind === "action" ? `${x.action!.seat}${x.action!.kind[0]}` : x.kind));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("replaying a hand", () => {
  it("the blinds, every action, each street's cards and the result, in order", () => {
    const h = norm(H_CO_OPEN);
    const s = replaySteps(h);
    // CO (seat 2) opens, the BB (5) calls; flop: check, bet, call; turn: two checks; river: check, bet, fold
    expect(kinds(s)).toEqual(["blinds", "0f", "1f", "2r", "3f", "4f", "5c", "deal", "5c", "2b", "5c", "deal", "5c", "2c", "deal", "5c", "2b", "5f", "end"]);
    expect(s.map((x) => x.board.length)).toEqual([0, 0, 0, 0, 0, 0, 0, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5, 5, 5]);
    expect(s.map((x) => x.street)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 3]);
    expect(s[s.length - 1].board).toEqual(h.board);
  });

  it("pot, bets and stacks follow the chips: blinds 0.5 + 1, a raise to 2.5, a call, the stored flop pot", () => {
    const h = norm(H_CO_OPEN);
    const s = replaySteps(h);
    expect(s[0].pot).toBe(1.5);
    expect(s[0].bets).toEqual([0, 0, 0, 0, 0.5, 1]);
    expect(s[0].stacks[4]).toBe(h.stacks[4] - 0.5);
    const open = s[3];
    expect(open.pot).toBe(4);
    expect(open.bets[2]).toBe(2.5);
    expect(open.stacks[2]).toBe(h.stacks[2] - 2.5);
    expect(open.last[2]?.kind).toBe("raise");
    const flop = s[7];
    expect(flop.pot).toBeCloseTo(h.flop!.pot, 9);
    expect(flop.pot).toBeCloseTo(5.5, 9);
    expect(flop.bets).toEqual([0, 0, 0, 0, 0, 0]);
    expect(flop.last.every((a) => a === null)).toBe(true); // a new street clears what was said
    expect(flop.stacks).toEqual(h.flop!.stacks);
    // a bet of 3 and a call of 3 on the flop
    expect(s[10].pot).toBeCloseTo(11.5, 9);
    expect(s[10].bets[2]).toBe(3);
    expect(s[10].bets[5]).toBe(3);
    // chips are only moved: the pot plus the stacks stay the same from step to step within a street
    for (let i = 1; i < s.length; i++) {
      if (s[i].kind === "deal") continue;
      expect(s[i].pot + sum(s[i].stacks)).toBeCloseTo(s[i - 1].pot + sum(s[i - 1].stacks), 9);
    }
    // folded players stay folded
    expect(s[s.length - 1].folded).toEqual([true, true, false, true, true, true]);
  });

  it("the hero's preflop actions are numbered in the order the analysis grades them", async () => {
    const m = loadManifest();
    const src = { manifest: m, node: async (id: number) => loadNode(m, id) };
    for (const text of [H_CO_OPEN, H_BAD_3BET, H_ALLIN, H_HEADS_UP, H_ODD_NAMES]) {
      const h = norm(text);
      // a heads-up hand is graded on the heads-up solution (REFACTOR_PLAN 3-6)
      const a = await analyzeHand(h.table === 2 ? sourceFor(2) : src, h);
      const mine = replaySteps(h).filter((x) => x.decision !== null);
      expect(mine.map((x) => x.decision)).toEqual(mine.map((_, i) => i));
      expect(mine.every((x) => x.action!.seat === h.heroSeat && x.street === 0)).toBe(true);
      // every graded decision has its step, with the same action
      expect(a.decisions.length).toBeLessThanOrEqual(mine.length);
      // (the solution's "call" is also the big blind's check)
      const solutionKind = { fold: [ActionKind.Fold], check: [ActionKind.Call], call: [ActionKind.Call], bet: [ActionKind.Raise, ActionKind.AllIn], raise: [ActionKind.Raise, ActionKind.AllIn] };
      a.decisions.forEach((d, i) => expect(solutionKind[mine[i].action!.kind]).toContain(d.chosenKind));
    }
    // the hero's actions after the flop are not graded
    expect(replaySteps(norm(H_CO_OPEN)).filter((x) => x.street > 0 && x.action?.seat === 2).every((x) => x.decision === null)).toBe(true);
  });

  it("an all-in before the flop: the board is dealt to the end with no more actions", () => {
    const h = norm(H_ALLIN);
    const s = replaySteps(h);
    const shove = s.find((x) => x.action?.allIn)!;
    expect(shove.action!.seat).toBe(h.heroSeat);
    expect(shove.stacks[h.heroSeat]).toBe(0);
    expect(kinds(s).slice(-4)).toEqual(["deal", "deal", "deal", "end"]);
    expect(s[s.length - 1].board).toHaveLength(5);
  });

  it("heads-up, ended before the flop: no cards are dealt; the heads-up table has two seats, the blinds 0 and 1 (REFACTOR_PLAN 3-6)", () => {
    const h = norm(H_HEADS_UP);
    const s = replaySteps(h);
    expect(kinds(s)).toEqual(["blinds", "0r", "1f", "end"]);
    expect(s.every((x) => x.board.length === 0)).toBe(true);
    expect(s[0].folded).toEqual([false, false]);
    expect(s[0].bets).toEqual([0.5, 1]);
    expect(s[0].pot).toBe(1.5);
  });

  it("empty seats are out of the hand (five players on the 6-seat table)", () => {
    const h = norm(H_ODD_NAMES);
    const s = replaySteps(h);
    expect(h.names[0]).toBeNull();
    expect(s[0].folded[0]).toBe(true);
    expect(s[0].stacks[0]).toBe(0);
    expect(s[0].bets).toEqual([0, 0, 0, 0, 0.5, 1]);
  });

  it("a limp, an iso-raise and a three-way flop with a check-raise", () => {
    const h = norm(H_ODD_NAMES);
    const s = replaySteps(h);
    const flop = s.find((x) => x.kind === "deal")!;
    expect(flop.pot).toBeCloseTo(h.flop!.pot, 9);
    const raise = s.find((x) => x.street === 1 && x.action?.kind === "raise")!;
    expect(raise.action!.seat).toBe(h.heroSeat);
    // a raise to 10 (20bb at $0.50) after a bet of 2.50 (5bb): the hero puts in 20bb
    expect(raise.bets[h.heroSeat]).toBe(20);
  });
});

describe("the replay's address", () => {
  it("names the hand by its id, whatever characters the id has", () => {
    for (const id of ["230000000001", "HD2300000009", "a b&c#d/é"]) {
      const href = replayHref(id);
      expect(href.startsWith("/analyze/replay/#h=")).toBe(true);
      expect(replayHandId(href.slice(href.indexOf("#")))).toBe(id);
    }
  });

  it("an address without a hand, or a broken one, names none", () => {
    for (const hash of ["", "#", "#h=", "#x=1", "#h=%E0%A4%A"]) expect(replayHandId(hash)).toBeNull();
    expect(replayHandId("#x=1&h=42")).toBe("42");
  });
});
