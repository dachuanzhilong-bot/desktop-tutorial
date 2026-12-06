"use client";
import { useMemo } from "react";
import type { PfScenario } from "@/lib/postflop/loader";
import { groupKeyOf, groupScenarios, shortName } from "@/lib/postflop/scenarioGroups";
import type { ScenarioGroup } from "@/lib/postflop/scenarioGroups";
import { useSettings } from "@/lib/settings";

/**
 * Choosing a post-flop scenario in two steps (REFACTOR_PLAN 3-5, docs/14 §23-7): the kind of pot and depth
 * ("single raised", "3-bet", "40bb"), then the two seats ("BTN vs BB"). The chosen one is always on screen, however
 * many scenarios the data has. With a single group the first row is left out.
 * Each scenario's button has the test id `<testid>-<scenario id>`.
 */
export function ScenarioPicker({ scenarios, value, onChange, testid }: { scenarios: readonly PfScenario[]; value: string; onChange: (id: string) => void; testid: string }) {
  const { t } = useSettings();
  const groups = useMemo(() => groupScenarios(scenarios), [scenarios]);
  const current = groups.find((g) => g.key === groupKeyOf(groups, value)) ?? groups[0];
  if (!current) return null;
  const kind = (g: ScenarioGroup) =>
    g.raises === null ? t("pf.group.other") : g.raises === 0 ? t("pf.group.limp") : g.raises === 1 ? t("pf.group.srp") : t("pf.group.nbet", { n: g.raises + 1 });
  const label = (g: ScenarioGroup) => [g.showDepth ? `${g.depth}bb` : "", g.showKind ? kind(g) : ""].filter(Boolean).join(" · ");
  return (
    <div className="space-y-2">
      {groups.length > 1 && (
        <div role="group" aria-label={t("pf.group")} className="flex flex-wrap gap-1 rounded-control border border-line bg-surface-2 p-1">
          {groups.map((g) => (
            <button
              key={g.key}
              type="button"
              aria-pressed={g === current}
              data-testid={`group-${testid}-${g.key.replace("/", "-")}`}
              onClick={() => g !== current && onChange(g.scenarios[0].id)}
              className={`min-h-tap flex-1 whitespace-nowrap rounded-control px-3 text-sm font-bold transition-colors ${g === current ? "bg-surface text-ink shadow" : "text-muted hover:text-ink"}`}
            >
              {label(g)}
            </button>
          ))}
        </div>
      )}
      <div role="group" aria-label={label(current) || t("pf.scenario")} className="flex flex-wrap gap-1.5">
        {current.scenarios.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={s.id === value}
            data-testid={`${testid}-${s.id}`}
            onClick={() => onChange(s.id)}
            className={`min-h-tap whitespace-nowrap rounded-full border px-3.5 text-sm font-semibold transition-colors ${s.id === value ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-muted hover:text-ink"}`}
          >
            {shortName(s)}
          </button>
        ))}
      </div>
    </div>
  );
}
