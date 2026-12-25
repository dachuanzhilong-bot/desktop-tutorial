"use client";
/**
 * The EV of each action of one hand next to the best (REFACTOR_PLAN 5-4, docs/17 G5): highest EV first, how much less
 * each action is than the best, and the grade the practice gives it (lib/study/evCompare.ts).
 */
import type { Key } from "@/lib/i18n/ja";
import type { ActionStat } from "@/lib/practice/grading";
import { useSettings } from "@/lib/settings";
import { evCompare } from "@/lib/study/evCompare";
import { GRADE_GLYPH, gradeColor } from "./grade";
import type { GridAction } from "./RangeGrid";
import { TableBox } from "./TableBox";
import { Term } from "./Term";

const signed = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(2)}`;

export function EvCompare({ stats, actions, title }: { stats: ActionStat[]; actions: GridAction[]; title?: string }) {
  const { t } = useSettings();
  const rows = evCompare(stats);
  return (
    <div className="mt-4" data-testid="ev-compare">
      <h4 className="text-sm font-bold">{title ?? t("evc.title")}</h4>
      <TableBox>
        <table className="mt-1 w-full whitespace-nowrap text-sm">
          <thead>
            <tr className="text-xs text-muted">
              <th scope="col" className="pb-1 text-left font-semibold">
                {t("evc.action")}
              </th>
              <th scope="col" className="pb-1 pl-2 text-right font-semibold">
                {t("study.evUnit")}
              </th>
              <th scope="col" className="pb-1 pl-2 text-right font-semibold">
                <Term id="evLoss">{t("evc.diff")}</Term>
              </th>
              <th scope="col" className="pb-1 pl-2 text-right font-semibold">
                {t("evc.grade")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.action} data-action={r.action} data-grade={r.grade} className="border-t border-line">
                <th scope="row" className="py-1.5 text-left font-semibold">
                  {actions[r.action]?.label}
                </th>
                <td className="pl-2 text-right tabular-nums">{signed(r.ev)}</td>
                <td className="pl-2 text-right tabular-nums">{r.loss < 0.0005 ? "–" : `−${r.loss.toFixed(2)}`}</td>
                <td className="pl-2 text-right font-bold" style={{ color: gradeColor(r.grade) }}>
                  <span aria-hidden>{GRADE_GLYPH[r.grade]} </span>
                  {t(`grade.${r.grade}` as Key)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableBox>
      <p className="mt-1 text-xs text-muted">{t("evc.hint")}</p>
    </div>
  );
}
