"use client";
import { depthsFor } from "@/lib/solution/catalog";
import { useSolutionStore } from "@/lib/solution/context";
import { useSettings } from "@/lib/settings";
import { GamePicker } from "./GamePicker";
import { RakePicker } from "./RakePicker";
import { TablePicker } from "./TablePicker";

/** the game and the table size of the preflop solution where there is a choice, its effective stack (the depths shipped for
 *  that table: 20 / 40 / 60 / 100 / 200 bb at every cash table), and its rake where there is a choice */
export function DepthPicker({ className = "", onTable }: { className?: string; /** after the user picks another table */ onTable?: (players: number) => void }) {
  const { t } = useSettings();
  const { depth, players, game, setDepth, loading } = useSolutionStore();
  const depths = depthsFor(players, game);
  return (
    <div className={className}>
      <GamePicker className="mb-3" onPick={onTable} />
      <TablePicker className="mb-3" onPick={onTable} />
      <p className="mb-1 text-sm font-semibold text-muted" id="depth-label">
        {t("depth.label")}
        {loading ? <span className="ml-2 text-xs font-normal" role="status">{t("depth.loading")}</span> : null}
      </p>
      <div role="radiogroup" aria-labelledby="depth-label" className={`grid gap-1 rounded-card bg-surface p-1 ${depths.length > 5 ? "grid-cols-3" : "grid-cols-5"}`} data-testid="depth-picker">
        {depths.map((d) => (
          <button key={d} type="button" role="radio" aria-checked={depth === d} data-testid={`depth-${d}`} onClick={() => setDepth(d)} className={`min-h-tap rounded-control text-sm font-bold ${depth === d ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}>
            {t("depth.option", { n: d })}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted">{t("depth.hint")}</p>
      {/* only where the depth has solutions with two or more rakes (none today) */}
      <RakePicker className="mt-3" />
    </div>
  );
}
