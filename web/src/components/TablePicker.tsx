"use client";
import { tablesFor } from "@/lib/solution/catalog";
import { useSolutionStore } from "@/lib/solution/context";
import { useSettings } from "@/lib/settings";

/**
 * The table size of the preflop solution (REFACTOR_PLAN 3-6): 6 seats, or another shipped table (2, 9). Shown only when
 * two or more tables of the game are shipped (a tournament has one, REFACTOR_PLAN 5-13).
 */
export function TablePicker({ className = "", onPick }: { className?: string; /** after the user picks another table */ onPick?: (players: number) => void }) {
  const { t } = useSettings();
  const { players, game, setTable } = useSolutionStore();
  const tables = tablesFor(game);
  if (tables.length < 2) return null;
  return (
    <div className={className}>
      <p className="mb-1 text-sm font-semibold text-muted" id="table-label">
        {t("table.label")}
      </p>
      <div role="radiogroup" aria-labelledby="table-label" className="flex gap-1 rounded-card bg-surface p-1" data-testid="table-picker">
        {tables.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={players === n} data-testid={`table-${n}`} onClick={() => {
              if (n === players) return;
              setTable(n, game);
              onPick?.(n);
            }} className={`min-h-tap flex-1 rounded-control px-2 text-sm font-bold ${players === n ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}>
            {n === 2 ? t("table.headsUp") : t("table.option", { n })}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted">{t("table.hint")}</p>
    </div>
  );
}
