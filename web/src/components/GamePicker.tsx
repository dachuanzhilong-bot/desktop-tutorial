"use client";
import { GAMES, tableOf } from "@/lib/solution/catalog";
import { useSolutionStore } from "@/lib/solution/context";
import { useSettings } from "@/lib/settings";

/**
 * The game of the preflop solution (REFACTOR_PLAN 5-13): cash games, or a tournament hand with antes. Shown only when
 * solutions of both are shipped.
 */
export function GamePicker({ className = "", onPick }: { className?: string; /** after the user picks another game: the table it is played at */ onPick?: (players: number) => void }) {
  const { t, settings } = useSettings();
  const { game, setGame } = useSolutionStore();
  if (GAMES.length < 2) return null;
  return (
    <div className={className}>
      <p className="mb-1 text-sm font-semibold text-muted" id="game-label">
        {t("game.label")}
      </p>
      <div role="radiogroup" aria-labelledby="game-label" className="flex gap-1 rounded-card bg-surface p-1" data-testid="game-picker">
        {GAMES.map((g) => (
          <button key={g} type="button" role="radio" aria-checked={game === g} data-testid={`game-${g}`} onClick={() => {
              if (g === game) return;
              setGame(g);
              onPick?.(tableOf(settings.players, g));
            }} className={`min-h-tap flex-1 rounded-control px-2 text-sm font-bold ${game === g ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}>
            {t(g === "mtt" ? "game.mtt" : "game.cash")}
          </button>
        ))}
      </div>
      {game === "mtt" && <p className="mt-1 text-xs text-muted">{t("game.mttHint")}</p>}
    </div>
  );
}
