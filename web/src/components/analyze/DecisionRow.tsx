"use client";
/** a graded preflop decision of a stored hand, shown in the hand list and in the replay (REFACTOR_PLAN 5-8) */
import { useEffect, useState } from "react";
import { GradeBadge } from "@/components/practice/ResultPanel";
import { lossOfPot } from "@/lib/analyze/aggregate";
import type { DecisionInfo } from "@/lib/analyze/match";
import type { Key } from "@/lib/i18n/ja";
import { currentPreflopNode } from "@/lib/practice/position";
import { DEFAULT_SOLUTION, isPreflopSolution } from "@/lib/solution/catalog";
import { useSolutionStore } from "@/lib/solution/context";
import { actionLabel, fmtBB, stateAt } from "@/lib/solution/tree";
import { ActionKind } from "@/lib/solution/types";
import type { Manifest } from "@/lib/solution/types";
import { useSettings } from "@/lib/settings";

/** the manifest of the solution a stored hand was graded against (needed for action names; a solution that is not
 *  shipped any more: the default one's) */
export function useManifestOf(solution: string): Manifest | null {
  const { storeFor } = useSolutionStore();
  const [m, setM] = useState<Manifest | null>(null);
  useEffect(() => {
    let alive = true;
    storeFor(isPreflopSolution(solution) ? solution : DEFAULT_SOLUTION)
      .then((s) => alive && setM(s.manifest))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [solution, storeFor]);
  return m;
}

export function actionText(m: Manifest, nodeId: number, idx: number, t: (k: Key) => string): string {
  const node = m.nodes[nodeId];
  const a = node.actions[idx];
  const base = actionLabel(a, node.actor, stateAt(m, nodeId), t);
  return a.kind >= ActionKind.Raise ? `${base} ${fmtBB(a.to)}` : base;
}

/** one graded preflop decision: the grade, the hero's action and the solution's, the loss; the numbers of every action in a table (open from the start when `open`) */
export function DecisionRow({ d, m, open = false }: { d: DecisionInfo; m: Manifest | null; open?: boolean }) {
  const { t } = useSettings();
  const tt = t as (k: Key) => string;
  if (!m) return <li className="rounded-control bg-surface-2 p-2 text-sm text-muted">…</li>;
  // the decision's node in today's data, by its position key
  const nodeId = currentPreflopNode(m, d);
  // today's data does not have this decision: the grade and the loss still count, the action names cannot be shown
  if (nodeId === null || !m.nodes[nodeId] || m.nodes[nodeId].actions.length !== d.stats.length)
    return (
      <li className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control bg-surface-2 p-2">
        <GradeBadge grade={d.grade} />
        <span className="text-sm text-muted">{t(`spot.${d.spot}` as Key)}</span>
        {d.evLoss > 0.005 && <span className="ml-auto font-bold tabular-nums">{t("analyze.loss", { n: d.evLoss.toFixed(2) })}</span>}
      </li>
    );
  const acts = m.nodes[nodeId].actions;
  return (
    <li className="rounded-control bg-surface-2 p-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <GradeBadge grade={d.grade} />
        <span className="text-sm">
          <span className="text-muted">{t(`spot.${d.spot}` as Key)} · </span>
          {t("analyze.you")}: <b>{actionText(m, nodeId, d.chosen, tt)}</b> ({Math.round(d.stats[d.chosen].freq * 100)}%)
          {d.best !== d.chosen && (
            <>
              {" · "}
              {t("analyze.solution")}: <b>{actionText(m, nodeId, d.best, tt)}</b> ({Math.round(d.stats[d.best].freq * 100)}%)
            </>
          )}
        </span>
        {d.evLoss > 0.005 && <LossOfPot evLoss={d.evLoss} pot={stateAt(m, nodeId).pot} />}
      </div>
      {d.sizeNote && <p className="mt-1 text-xs text-muted">{t("analyze.sizeNote", { real: fmtBB(d.sizeNote.real), tree: fmtBB(d.sizeNote.tree) })}</p>}
      <details className="mt-1" open={open}>
        <summary className="min-h-tap cursor-pointer text-xs font-semibold text-muted">{t("analyze.details")}</summary>
        <table className="mt-1 w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th scope="col" className="font-semibold">
                {t("analyze.col.action")}
              </th>
              <th scope="col" className="text-right font-semibold">
                {t("analyze.col.freq")}
              </th>
              <th scope="col" className="text-right font-semibold">
                {t("analyze.col.ev")}
              </th>
            </tr>
          </thead>
          <tbody>
            {acts.map((_, i) => (
              <tr key={i} className={i === d.chosen ? "font-bold" : ""}>
                <th scope="row" className="py-0.5 text-left font-inherit">
                  {actionText(m, nodeId, i, tt)}
                  {i === d.chosen ? " ◀" : ""}
                </th>
                <td className="text-right tabular-nums">{Math.round(d.stats[i].freq * 100)}%</td>
                <td className="text-right tabular-nums">{d.stats[i].ev.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </li>
  );
}

/** the EV loss in bb and as a part of the pot before the decision (REFACTOR_PLAN 5-6) */
export function LossOfPot({ evLoss, pot }: { evLoss: number; pot: number }) {
  const { t } = useSettings();
  const share = lossOfPot(evLoss, pot);
  return (
    <span className="ml-auto text-right tabular-nums" data-testid="hh-loss" data-pot={pot}>
      <b>{t("analyze.loss", { n: evLoss.toFixed(2) })}</b>
      {share !== null && <span className="ml-1 text-xs text-muted">{t("analyze.lossPot", { n: Math.round(share * 100) })}</span>}
    </span>
  );
}
