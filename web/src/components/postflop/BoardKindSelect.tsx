"use client";
import { useMemo } from "react";
import type { Key } from "@/lib/i18n/ja";
import { boardChoices } from "@/lib/postflop/boardFilter";
import type { BoardFilter } from "@/lib/postflop/boardFilter";
import { GROUPS } from "@/lib/postflop/report";
import { useSettings } from "@/lib/settings";

interface Props {
  /** the shipped flops, as text ("As 7d 2c") */
  flops: readonly string[];
  value: BoardFilter | null;
  onChange: (f: BoardFilter | null) => void;
  testid: string;
  className?: string;
}

/** Every flop, or the flops of one texture (lib/postflop/boardFilter.ts), with their numbers: practice setup and Study */
export function BoardKindSelect({ flops, value, onChange, testid, className = "" }: Props) {
  const { t } = useSettings();
  const choices = useMemo(() => boardChoices(flops), [flops]);
  const id = (f: BoardFilter) => `${f.by}.${f.key}`;
  return (
    <select
      data-testid={testid}
      value={value ? id(value) : ""}
      onChange={(e) => onChange(choices.find((c) => id(c.filter) === e.target.value)?.filter ?? null)}
      className={`min-h-tap rounded-control border border-line bg-surface px-3 text-sm ${className}`}
    >
      <option value="">{t("practice.boardAll", { n: flops.length })}</option>
      {GROUPS.map((by) => (
        <optgroup key={by} label={t(`rep.by.${by}` as Key)}>
          {choices
            .filter((c) => c.filter.by === by)
            .map((c) => (
              <option key={c.filter.key} value={id(c.filter)}>
                {t("practice.boardCount", { label: t(`rep.${by}.${c.filter.key}` as Key), n: c.n })}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}
