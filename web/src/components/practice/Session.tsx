"use client";
import { useReducedMotion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import { ActionBar, BarAction } from "@/components/ActionBar";
import { PokerTable } from "@/components/PokerTable";
import type { LastAction } from "@/components/PokerTable";
import { GridAction, preflopGridActions } from "@/components/RangeGrid";
import { Skeleton } from "@/components/Skeleton";
import { PendingStep, shortcutFor } from "@/lib/practice/engine";
import type { DrillState } from "@/lib/practice/drill";
import { createPreflopDrill } from "@/lib/practice/preflopDrill";
import type { PreflopOutcome, PreflopRound } from "@/lib/practice/preflopDrill";
import { mergeAnswers } from "@/lib/practice/sizeGroups";
import { useDrillSession } from "@/lib/practice/useDrillSession";
import { useSettings } from "@/lib/settings";
import type { SolutionStore } from "@/lib/solution/loader";
import { actionLabel, fmtBB, initialState, spotType, stateAt } from "@/lib/solution/tree";
import { ActionKind, PublicState, Terminal } from "@/lib/solution/types";
import type { SpotType } from "@/lib/solution/types";
import type { Repo } from "@/lib/storage/types";
import { cryptoRandom } from "@/lib/util/rng";
import { haptic } from "@/lib/util/haptics";
import { ResultPanel } from "./ResultPanel";
import type { PostConfig } from "@/lib/postflop/types";
import { loadIndex } from "@/lib/postflop/loader";
import type { PfScenario } from "@/lib/postflop/loader";
import { postflopLink } from "@/lib/postflop/link";
import { DrillFailed, RngPanel, SessionTopBar, TimerBar } from "./SessionParts";
import { SessionSummary } from "./Summary";
import type { PracticeConfig } from "./types";
import type { Result } from "@/lib/practice/session";

/** a table among several at once (docs/17 G19): the screen around it shows the count and finishes; one table has the keyboard */
export interface TableSlot {
  keyboard: boolean;
  onChange: (s: { phase: string; results: Result[] }) => void;
}

const STEP_MS = 520;
/** the room of the table while a question is open (globals.css .play-table): 7/8 as tall as wide, 16rem at least */
const TABLE_ROOM = "play-table w-full [--least:16rem] [--tall:0.875]";

/** glossary entries shown with the explanation of a preflop question */
const SPOT_TERM: Partial<Record<SpotType, string>> = { rfi: "rfi", limp: "limp", vsOpen: "3bet", squeeze: "squeeze", vs3bet: "4bet", vsSqueeze: "squeeze", vs4bet: "4bet", vs5bet: "4bet" };
const termsFor = (spot: SpotType) => ["ev", "evLoss", "equity", ...(SPOT_TERM[spot] ? [SPOT_TERM[spot]!] : []), "mixed"];

/** the pre-flop drill: the session (lib/practice/useDrillSession.ts) runs the pre-flop game (lib/practice/preflopDrill.ts); this draws it */
export function Session({ store, repo, config, onExit, onPostflop, slot }: { store: SolutionStore; repo: Repo; config: PracticeConfig; onExit: () => void; onPostflop?: (c: PostConfig) => void; slot?: TableSlot }) {
  const { t } = useSettings();
  const reduce = useReducedMotion();
  const m = store.manifest;
  const [drill] = useState(() => createPreflopDrill({ store, repo, config, rnd: cryptoRandom }));
  const [scenarios, setScenarios] = useState<readonly PfScenario[]>([]);

  useEffect(() => {
    loadIndex()
      .then((ix) => setScenarios(ix.scenarios))
      .catch(() => {});
    repo
      .allSrs()
      .then((all) => drill.setSrs(all))
      .catch(() => {});
  }, [repo, drill]);

  // a heads-up flop that exists in the postflop solutions can be played on
  const flopLink = ({ phase, round, answer }: Pick<DrillState<PreflopRound, PendingStep, PreflopOutcome>, "phase" | "round" | "answer">) => {
    if (config.mode !== "hand" || !onPostflop || !round) return null;
    if (phase === "answered" && answer && answer.term === Terminal.Flop && round.q) return postflopLink(m, round.q.nodeId, answer.action, round.heroSeat, round.hand, scenarios, config.rng, config.timer, config.grouped);
    const last = round.queue[round.queue.length - 1];
    if (phase === "handEnd" && round.endedWith === Terminal.Flop && last) return postflopLink(m, last.node, last.actionIndex, round.heroSeat, round.hand, scenarios, config.rng, config.timer, config.grouped);
    return null;
  };
  const handOff = (st: Parameters<typeof flopLink>[0]) => {
    const l = flopLink(st);
    if (l && onPostflop) onPostflop(l);
    return !!l;
  };
  const ses = useDrillSession(drill, { timer: config.timer, stepMs: STEP_MS, reduceMotion: !!reduce, onExit, handOff, keyboard: slot ? slot.keyboard : true });
  const { phase, round, shown, answer, results, pane } = ses;
  const report = slot?.onChange;
  useEffect(() => {
    report?.({ phase, results });
  }, [report, phase, results]);
  const hintIdx = ses.hint.index;
  const link = flopLink(ses);

  const tableState: PublicState = useMemo(() => {
    if (!round) return initialState(m);
    if (phase === "answered" && answer) return answer.heroAfter;
    return shown === 0 ? round.startState : round.queue[shown - 1].after;
  }, [round, shown, phase, answer, m]);
  const lastAction = useMemo(() => {
    const out: (LastAction | null)[] = [null, null, null, null, null, null];
    if (!round) return out;
    for (let i = 0; i < Math.min(shown, round.queue.length); i++) {
      const s = round.queue[i];
      const amount = s.action.kind >= ActionKind.Raise || (s.action.kind === ActionKind.Call && s.before.level > 0);
      out[s.actor] = { name: actionLabel(s.action, s.actor, s.before, t), amount: amount ? fmtBB(s.action.to) : undefined };
    }
    if (phase === "answered" && answer && round.q) {
      const meta = m.nodes[round.q.nodeId];
      const a = meta.actions[answer.action];
      out[meta.actor] = { name: actionLabel(a, meta.actor, answer.before, t), amount: a.kind >= ActionKind.Raise ? fmtBB(a.to) : undefined };
    }
    return out;
  }, [round, shown, phase, answer, m, t]);

  // ---------------------------------------------------------------- the hero's decision
  // one entry per answer: per action, or with the sizes grouped (REFACTOR_PLAN 5-2) the raises as one "raise"
  const actions: GridAction[] = useMemo(() => {
    if (!round?.q) return [];
    const meta = m.nodes[round.q.nodeId];
    const st = stateAt(m, round.q.nodeId);
    return mergeAnswers(preflopGridActions(meta, st, t), round.q, (ms) => ({ ...ms[0], label: t("act.raise") }));
  }, [round, m, t]);

  const barActions: BarAction[] = useMemo(() => {
    if (!round?.q) return [];
    const meta = m.nodes[round.q.nodeId];
    const st = stateAt(m, round.q.nodeId);
    let raiseIdx = 0;
    const perAction = meta.actions.map((a, i) => ({
      kind: a.kind,
      // the bar writes the amount under the label
      label: actionLabel(a, meta.actor, st, t),
      to: a.to,
      key: shortcutFor(a, a.kind === ActionKind.Raise ? raiseIdx++ : 0, i),
    }));
    // a grouped answer has no amount; R (and A) choose it
    return mergeAnswers(perAction, round.q, (ms) => ({ ...ms[0], label: t("act.raise"), to: 0, key: "R" })).map((b, i) => ({
      ...b,
      tone: actions[i].tone,
      hint: hintIdx === i ? `${Math.round(round.q!.stats[i].freq * 100)}%` : null,
    }));
  }, [round, actions, m, hintIdx, t]);

  if (phase === "summary") return <SessionSummary results={results} onAgain={ses.again} onExit={onExit} />;

  if (phase === "empty")
    return (
      <div className="space-y-4 rounded-card border border-line bg-surface p-5 text-center">
        <p>{t("practice.noSpots")}</p>
        <button type="button" onClick={onExit} className="min-h-tap-lg rounded-control bg-accent px-6 font-bold text-accent-ink">
          {t("common.back")}
        </button>
      </div>
    );

  const asking = phase === "asking";
  const answered = phase === "answered" && answer && round?.q;
  const heroName = round ? m.players[round.heroSeat] : "";
  const potLabel = t("practice.pot");
  const toCall = round?.q ? Math.max(0, stateAt(m, round.q.nodeId).cur - stateAt(m, round.q.nodeId).inv[round.heroSeat]) : 0;

  return (
    <div className={`mx-auto flex w-full max-w-md flex-col gap-3 ${slot ? "" : "play flex-1"}`} data-phase={phase} data-testid="session">
      {/* top bar (with several tables, the screen around them has it) */}
      {!slot && <SessionTopBar results={results} onFinish={ses.finish} />}
      {!slot && config.title && (
        <p className="-mt-1 text-center text-xs font-semibold text-muted" data-testid="session-title">
          {config.title}
        </p>
      )}

      {/* time limit bar */}
      {config.timer > 0 && asking && <TimerBar seconds={config.timer} restart={round?.q?.nodeId + ":" + round?.hand + ":" + results.length} />}

      {/* table */}
      {phase === "failed" ? (
        <DrillFailed onRetry={ses.next} />
      ) : phase === "loading" || !round ? (
        <Skeleton className={`rounded-[2.8rem] ${slot ? "aspect-[4/3.5] w-full" : TABLE_ROOM}`} />
      ) : (
        <div className={answered ? "mx-auto w-full max-w-[17rem]" : slot ? "w-full" : TABLE_ROOM}>
          <PokerTable
            seats={m.players}
            hero={round.heroSeat}
            state={tableState}
            stack={m.stack}
            actor={asking ? round.heroSeat : phase === "animating" && shown < round.queue.length ? round.queue[shown].actor : null}
            lastAction={lastAction}
            heroCards={round.cards}
            potLabel={potLabel}
            small={Boolean(answered)}
            fill={!answered && !slot}
          />
        </div>
      )}

      {/* bottom area */}
      <div className={`mt-auto space-y-2.5 pb-1 ${answered || phase === "handEnd" ? "" : "play-answers"}`}>
        {phase === "animating" && round && shown < round.queue.length && (
          <p className="text-center text-sm font-semibold text-muted" role="status">
            {t("practice.opponentActs", { p: m.players[round.queue[shown].actor] })}
          </p>
        )}

        {asking && round?.q && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
              <span className="font-extrabold">
                {heroName} · {t("practice.yourTurn")}
              </span>
              <span className="text-muted">
                {potLabel} {fmtBB(tableState.pot)}bb{toCall > 0 ? ` · ${fmtBB(toCall)}bb` : ""}
              </span>
            </div>
            {round.q.roll !== null && <RngPanel q={round.q} metaActions={actions} actions={actions} />}
            <ActionBar
              actions={barActions}
              onChoose={(i) => {
                haptic.tap();
                ses.choose(i);
              }}
              onHint={(i) => {
                haptic.tap();
                ses.showHint(i);
              }}
            />
            {!slot && <p className="text-center text-xs text-muted">{t("practice.hint")}</p>}
          </>
        )}

        {answered && round?.q && answer && (
          <ResultPanel
            q={round.q}
            a={{ ...answer, endText: answer.endKey && t(answer.endKey) }}
            actions={actions}
            pane={pane}
            onNext={ses.next}
            onTogglePane={ses.togglePane}
            nextLabel={link ? t("practice.toFlop") : config.mode === "hand" && answer.nextNode !== null ? t("common.next") : t("practice.nextHand")}
            approx={t("approx.grading", { depth: m.stack })}
            terms={termsFor(spotType(m, round.q.nodeId))}
            focusNext={!slot}
          />
        )}

        {phase === "handEnd" && round && (
          <div className="rounded-sheet border border-line bg-surface p-4 text-center shadow-xl" data-testid="hand-end">
            <p className="mb-3 font-bold">
              {round.endedWith === Terminal.Fold ? t("term.fold") : round.endedWith === Terminal.Flop ? t("term.flop") : round.endedWith === Terminal.FlopMulti ? t("term.flopMulti") : round.endedWith === Terminal.AllIn ? t("term.allin") : t("term.pruned")}
            </p>
            {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the answer buttons this replaces are gone: move focus here instead of losing it (the result is announced by a live region) */}
            <button type="button" onClick={ses.next} autoFocus={!slot} data-testid="hand-end-next" className="min-h-cta w-full rounded-card bg-accent text-lg font-extrabold text-accent-ink">
              {link ? t("practice.toFlop") : t("practice.nextHand")}
            </button>
          </div>
        )}
      </div>
      <span className="sr-only-live" role="status" />
    </div>
  );
}
