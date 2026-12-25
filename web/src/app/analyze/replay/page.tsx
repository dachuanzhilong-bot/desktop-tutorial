"use client";
/**
 * The replay of one imported hand (REFACTOR_PLAN 5-8, docs/17 G7): step through the blinds, every action and each
 * street's cards; at each of the hero's graded preflop decisions, the solution's numbers for the hand. The hand is
 * named in the address (`#h=<hand id>`) and read from this device's database.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PlayingCard } from "@/components/PlayingCard";
import { PokerTable } from "@/components/PokerTable";
import type { LastAction } from "@/components/PokerTable";
import { DecisionRow, useManifestOf } from "@/components/analyze/DecisionRow";
import { solutionOf } from "@/lib/analyze/aggregate";
import { handSeatNames } from "@/lib/analyze/normalize";
import { buttonSeat, sbSeat } from "@/lib/solution/seats";
import type { NormAction } from "@/lib/analyze/normalize";
import { replayHandId, replaySteps } from "@/lib/analyze/replay";
import type { ReplayStep } from "@/lib/analyze/replay";
import type { Key } from "@/lib/i18n/ja";
import { cardOf } from "@/lib/postflop/combos";
import { fmtBB } from "@/lib/solution/tree";
import type { PublicState } from "@/lib/solution/types";
import { useSettings } from "@/lib/settings";
import { getRepo } from "@/lib/storage/idb";
import type { StoredHand } from "@/lib/storage/types";

export default function ReplayPage() {
  const { t } = useSettings();
  // undefined: still reading; null: not on this device
  const [hand, setHand] = useState<StoredHand | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    // the hand of the address; again when only the address's hand changes (the page stays)
    const read = () => {
      const id = replayHandId(location.hash);
      (id ? getRepo().listHands() : Promise.resolve([] as StoredHand[]))
        .then((list) => alive && setHand(list.find((h) => h.id === id) ?? null))
        .catch(() => alive && setHand(null));
    };
    read();
    window.addEventListener("hashchange", read);
    return () => {
      alive = false;
      window.removeEventListener("hashchange", read);
    };
  }, []);

  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <Link href="/analyze/" className="inline-flex min-h-tap items-center text-sm font-semibold text-muted">
          ← {t("replay.back")}
        </Link>
        <h1 className="text-2xl font-extrabold">{t("replay.title")}</h1>
      </header>
      {hand === undefined && <p className="text-sm text-muted">…</p>}
      {hand === null && (
        <p className="rounded-card border border-line bg-surface p-4 text-sm" data-testid="replay-missing">
          {t("replay.missing")}
        </p>
      )}
      {hand && <Replay key={hand.id} h={hand} />}
    </div>
  );
}

function Replay({ h }: { h: StoredHand }) {
  const { t } = useSettings();
  const steps = useMemo(() => replaySteps(h.hand), [h]);
  const [i, setI] = useState(0);
  const m = useManifestOf(solutionOf(h));
  const step = steps[i];
  const hero = h.hand.heroSeat;
  // the seat names of the hand's table (REFACTOR_PLAN 3-6: heads-up and 9-seat hands are placed on their own tables)
  const names = handSeatNames(h.hand);
  const n = names.length;
  const go = useCallback((n: number) => setI(Math.max(0, Math.min(steps.length - 1, n))), [steps.length]);
  // the next step where the hero acts (preflop or later)
  const nextMine = steps.findIndex((s, k) => k > i && s.action?.seat === hero);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, summary")) return;
      if (e.key === "ArrowRight") go(i + 1);
      else if (e.key === "ArrowLeft") go(i - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, i]);

  const said = (a: NormAction): LastAction => ({
    name: a.allIn ? t("act.allin") : a.kind === "bet" ? t("pf.bet") : t(`act.${a.kind}` as Key),
    amount: a.kind === "bet" || a.kind === "raise" || a.kind === "call" ? fmtBB(a.bb) : undefined,
  });
  const actText = (a: NormAction) => {
    const { name, amount } = said(a);
    return amount ? `${name} ${amount}` : name;
  };
  const state: PublicState = { inv: step.bets, folded: step.folded, pot: step.pot, cur: Math.max(...step.bets), level: 0, lastRaiser: null, callers: [], limped: false };
  const isEnd = step.kind === "end";
  const shown = isEnd ? names.map((_, s) => (s !== hero && h.hand.shown[s] ? ([cardOf(h.hand.shown[s][0]), cardOf(h.hand.shown[s][1])] as const) : null)) : undefined;
  const decision = step.decision !== null ? (h.analysis.decisions[step.decision] ?? null) : null;
  const net = h.hand.heroNet;

  return (
    <div className="space-y-3" data-testid="replay">
      <p className="text-sm text-muted">
        <b className="text-ink">{names[hero]}</b> · {t("analyze.stackNote", { n: Math.round(h.hand.stacks[hero]) })} · {new Date(h.ts).toLocaleDateString()} ·{" "}
        {t("analyze.result.net", { n: `${net >= 0 ? "+" : "−"}${Math.abs(net).toFixed(1)}` })}
      </p>
      <PokerTable
        seats={names}
        hero={hero}
        state={state}
        stack={0}
        stacks={step.stacks}
        actor={step.action ? step.action.seat : null}
        lastAction={step.last.map((a) => (a ? said(a) : null))}
        heroCards={[cardOf(h.hand.heroCards[0]), cardOf(h.hand.heroCards[1])]}
        dealer={h.hand.names[buttonSeat(n)] ? buttonSeat(n) : sbSeat(n)}
        potLabel={t("practice.pot")}
        shown={shown}
        absent={h.hand.names.map((n) => n === null)}
      />

      {/* the board under the table: in the middle it would sit under the bets of the seats across */}
      <div className="flex min-h-[3.7rem] items-center justify-center gap-1" aria-label="board" data-testid="table-board">
        {step.board.map((c, k) => (
          <span key={c} className={k === 3 || k === 4 ? "ml-1" : ""}>
            <PlayingCard card={cardOf(c)} size="tbl" />
          </span>
        ))}
      </div>
      <p className="min-h-tap text-center font-bold" role="status" data-testid="replay-caption">
        {caption(step, hero, names, actText, t)}
      </p>

      <div className="flex items-center justify-between gap-2" role="group" aria-label={t("replay.controls")}>
        <button type="button" onClick={() => go(0)} disabled={i === 0} aria-label={t("replay.first")} className="grid h-tap w-tap place-items-center rounded-full border border-line bg-surface text-lg disabled:opacity-40">
          ⏮
        </button>
        <button type="button" onClick={() => go(i - 1)} disabled={i === 0} aria-label={t("replay.prev")} data-testid="replay-prev" className="grid h-tap w-tap place-items-center rounded-full border border-line bg-surface text-lg disabled:opacity-40">
          ◀
        </button>
        <span className="tabular-nums text-sm font-semibold text-muted" data-testid="replay-pos">
          {t("replay.pos", { i: i + 1, n: steps.length })}
        </span>
        <button type="button" onClick={() => go(i + 1)} disabled={i === steps.length - 1} aria-label={t("replay.next")} data-testid="replay-next" className="grid h-tap w-tap place-items-center rounded-full bg-accent text-lg text-accent-ink disabled:opacity-40">
          ▶
        </button>
        <button type="button" onClick={() => go(steps.length - 1)} disabled={i === steps.length - 1} aria-label={t("replay.last")} data-testid="replay-last" className="grid h-tap w-tap place-items-center rounded-full border border-line bg-surface text-lg disabled:opacity-40">
          ⏭
        </button>
      </div>
      <button
        type="button"
        onClick={() => go(nextMine)}
        disabled={nextMine < 0}
        data-testid="replay-mine"
        className="min-h-tap w-full rounded-control border border-accent text-sm font-bold text-accent-text disabled:border-line disabled:text-muted"
      >
        {t("replay.nextMine")}
      </button>

      {step.decision !== null &&
        (decision ? (
          <ul data-testid="replay-decision">
            <DecisionRow d={decision} m={m} open />
          </ul>
        ) : (
          <p className="text-sm text-muted" data-testid="replay-note">
            {t("replay.offTree")}
          </p>
        ))}
      {step.kind === "action" && step.action?.seat === hero && step.street > 0 && (
        <p className="text-sm text-muted" data-testid="replay-note">
          {t("replay.postflop")}
        </p>
      )}
    </div>
  );
}

function caption(step: ReplayStep, hero: number, names: readonly string[], actText: (a: NormAction) => string, t: ReturnType<typeof useSettings>["t"]): string {
  if (step.kind === "blinds") return t("replay.blinds");
  if (step.kind === "deal") return t(`pf.street.${step.street - 1}` as Key);
  if (step.kind === "end") return t("replay.end");
  const a = step.action!;
  const who = a.seat === hero ? t("replay.you", { seat: names[a.seat] }) : names[a.seat];
  return `${who}: ${actText(a)}`;
}
