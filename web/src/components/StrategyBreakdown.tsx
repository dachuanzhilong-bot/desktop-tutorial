"use client";
/**
 * The strategy by kind of hand (REFACTOR_PLAN 5-3, docs/17 G3): per kind its part of the range and a bar of how its
 * hands play. The rows come from lib/study/breakdown.ts (pre-flop) or lib/postflop/breakdown.ts (post-flop).
 */
import type { BreakdownRow } from "@/lib/study/breakdown";
import { useSettings } from "@/lib/settings";
import type { GridAction } from "./RangeGrid";

/** an action's share shown in the text line under the bar (below: left out) */
const SHOWN = 0.005;

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

export function StrategyBreakdown<T extends string>({ rows, actions, label, hint }: { rows: BreakdownRow<T>[]; actions: GridAction[]; label: (id: T) => string; hint?: string }) {
  const { t } = useSettings();
  if (rows.length === 0) return null;
  return (
    <section className="rounded-card border border-line bg-surface p-4" aria-label={t("bd.title")} data-testid="breakdown">
      <h3 className="font-bold">{t("bd.title")}</h3>
      <p className="mt-0.5 text-xs text-muted">{t("bd.hint")}</p>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
      <ul className="mt-3 space-y-3">
        {rows.map((r) => {
          const name = label(r.id);
          const plays = actions.flatMap((a, i) => (r.mix[i] >= SHOWN ? [`${pct(r.mix[i])} ${a.label}`] : [])).join(" · ");
          return (
            <li key={r.id} data-kind={r.id} data-share={r.share.toFixed(4)}>
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="font-semibold">{name}</span>
                <span className="shrink-0 font-extrabold tabular-nums">{(r.share * 100).toFixed(1)}%</span>
              </div>
              <div className="mt-1 flex h-3 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`${name}: ${plays}`}>
                {actions.map((a, i) => (
                  <span key={i} className="seg block h-full" data-k={a.tone} style={{ width: `${r.mix[i] * 100}%` }} />
                ))}
              </div>
              <p className="mt-0.5 text-xs text-muted" aria-hidden="true">
                {plays}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
