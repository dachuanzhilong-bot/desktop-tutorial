"use client";
/**
 * The turn report (REFACTOR_PLAN 5-5, docs/17 G4): at a turn deal, every turn card with the strategy of the first
 * decision after it and the acting range's equity (lib/postflop/turnReport.ts). A row opens its turn in Study.
 */
import { useMemo, useState } from "react";
import { PlayingCard } from "@/components/PlayingCard";
import { ActionLegend } from "@/components/RangeGrid";
import type { GridAction } from "@/components/RangeGrid";
import type { Key } from "@/lib/i18n/ja";
import { cardOf, cardText } from "@/lib/postflop/combos";
import type { PfFlop } from "@/lib/postflop/decode";
import { labelEdge } from "@/lib/postflop/replay";
import { sortTurns, TURN_SORTS, turnReport } from "@/lib/postflop/turnReport";
import type { TurnSort } from "@/lib/postflop/turnReport";
import { useSettings } from "@/lib/settings";
import { edgeTone, KIND_ACTION, useEdgeText } from "./edge";

/** an action's share named in a row (below: left out of the text, still in the bar) */
const SHOWN = 0.005;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function TurnReport({ flop, chanceId, seat, go }: { flop: PfFlop; chanceId: number; seat: (actor: number) => string; go: (id: number) => void }) {
  const { t } = useSettings();
  const edgeText = useEdgeText();
  const rep = useMemo(() => turnReport(flop, chanceId), [flop, chanceId]);
  const [by, setBy] = useState<TurnSort>("card");
  const actions: GridAction[] = useMemo(() => {
    if (!rep) return [];
    const n = flop.nodes[rep.sample];
    return n.edges.map((e, i) => {
      const l = labelEdge(flop, n.id, i);
      return { kind: KIND_ACTION[e.kind], tone: edgeTone(l), label: edgeText(l) };
    });
  }, [flop, rep, edgeText]);
  const rows = useMemo(() => (rep ? sortTurns(rep.rows, by) : []), [rep, by]);
  if (!rep) return null;
  return (
    <section aria-label={t("tr.title")} className="space-y-2 rounded-card border border-line bg-surface p-3" data-testid="turn-report">
      <h2 className="font-bold">{t("tr.title")}</h2>
      <p className="text-xs text-muted">{t("tr.hint", { seat: seat(rep.actor), n: rep.rows.length })}</p>
      <div role="radiogroup" aria-label={t("tr.sort")} className="flex flex-wrap gap-1.5">
        {TURN_SORTS.map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={by === s}
            onClick={() => setBy(s)}
            data-testid={`turn-sort-${s}`}
            className={`min-h-tap rounded-full border px-3 text-sm font-semibold ${by === s ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-muted"}`}
          >
            {t(`tr.sort.${s}` as Key)}
          </button>
        ))}
      </div>
      <ActionLegend actions={actions} />
      <div className="flex justify-between px-2 text-xs text-muted" aria-hidden="true">
        <span>
          {t("tr.turn")} · {t("tr.strategy")}
        </span>
        <span>{t("study.equity")}</span>
      </div>
      <ul className="space-y-1.5">
        {rows.map((r) => {
          const plays = actions.flatMap((a, i) => (r.mix[i] >= SHOWN ? [`${pct(r.mix[i])} ${a.label}`] : [])).join(" · ");
          return (
            <li key={r.card}>
              <button
                type="button"
                onClick={() => go(r.node)}
                data-testid="turn-row"
                data-card={r.card}
                data-node={r.node}
                data-equity={r.equity.toFixed(4)}
                data-aggression={r.aggression.toFixed(4)}
                aria-label={`${cardText(r.card)}: ${plays}. ${t("study.equity")} ${pct(r.equity)}`}
                className="flex min-h-tap w-full items-center gap-2.5 rounded-control border border-line bg-surface-2 px-2 py-1.5 text-left"
              >
                <PlayingCard card={cardOf(r.card)} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="flex h-3 overflow-hidden rounded-full bg-surface">
                    {actions.map((a, i) => (
                      <span key={i} className="seg block h-full" data-k={a.tone} style={{ width: `${r.mix[i] * 100}%` }} />
                    ))}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted">{plays}</span>
                </span>
                <span className="w-11 shrink-0 text-right font-extrabold tabular-nums">{pct(r.equity)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
