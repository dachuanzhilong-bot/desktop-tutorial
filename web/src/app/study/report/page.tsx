"use client";
import { flopRootPos } from "@/lib/practice/position";
import { postflopLink } from "@/lib/study/links";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { PlayingCard } from "@/components/PlayingCard";
import { Skeleton } from "@/components/Skeleton";
import { StudyTabs } from "@/components/StudyTabs";
import { TableBox } from "@/components/TableBox";
import { ScenarioPicker } from "@/components/postflop/ScenarioPicker";
import { TextureQuiz } from "@/components/report/TextureQuiz";
import type { Key } from "@/lib/i18n/ja";
import { cardOf, parseBoard } from "@/lib/postflop/combos";
import { loadIndex, PfIndex } from "@/lib/postflop/loader";
import { textureOf } from "@/lib/postflop/texture";
import { filterActive, GROUPS, GroupBy, groupAverages, isSizeMetric, matchesFilter, Metric, metricOf, metricsFor, ORDER, potPct, sideOf, sizeOf, TexFilter } from "@/lib/postflop/report";
import { useSettings } from "@/lib/settings";

function Report({ index }: { index: PfIndex }) {
  const { t } = useSettings();
  const [scenario, setScenario] = useState(index.scenarios[0]?.id ?? "");
  const [group, setGroup] = useState<GroupBy>("high");
  const [picked, setMetric] = useState<Metric>("ipBet");
  // a combination of textures to keep (REFACTOR_PLAN 5-9, docs/17 G11)
  const [filter, setFilter] = useState<TexFilter>({});
  const sc = index.scenarios.find((s) => s.id === scenario)!;

  const all = useMemo(
    () =>
      index.flops.map((f, i) => {
        const board = parseBoard(f);
        return { i, text: f, board, tex: textureOf(board), stats: index.stats[`${scenario}/${i}`] };
      }),
    [index, scenario],
  );
  // the metrics of this scenario: its own bet sizes; a size of another scenario falls back to the IP bet frequency
  const metrics = useMemo(() => metricsFor(all.map((r) => r.stats), sc.pot), [all, sc.pot]);
  const metric: Metric = metrics.includes(picked) ? picked : "ipBet";
  const rows = useMemo(() => all.filter((r) => matchesFilter(filter, r.tex)), [all, filter]);
  const groups = useMemo(() => groupAverages(rows.map((r) => ({ tex: r.tex, v: metricOf(metric, r.stats, sc.pot) })), group), [rows, group, metric, sc.pot]);
  const labelOf = (g: GroupBy, k: string) => (g === "high" ? t(`rep.high.${k}` as Key) : g === "suit" ? t(`rep.suit.${k}` as Key) : g === "connect" ? t(`rep.connect.${k}` as Key) : t(`rep.paired.${k}` as Key));
  // the full name (above the bars) and the short one (the buttons, by side; the table)
  const metricLabel = (m: Metric) => {
    if (!isSizeMetric(m)) return t(`rep.m.${m}` as Key);
    const { side, amount } = sizeOf(m);
    return t(side === "oop" ? "rep.m.oopSize" : "rep.m.ipSize", { pct: potPct(amount, sc.pot) });
  };
  const chipLabel = (m: Metric) =>
    isSizeMetric(m)
      ? t("rep.c.size", { pct: potPct(sizeOf(m).amount, sc.pot) })
      : t(m === "oopCheck" ? "rep.c.check" : m === "ipBigBet" ? "rep.c.bigBet" : m === "eqOop" || m === "eqIp" ? "rep.c.eq" : "rep.c.bet");
  const shortLabel = (m: Metric) => `${t(sideOf(m) === "oop" ? "rep.side.oop" : "rep.side.ip")} ${chipLabel(m)}`;
  const overall = rows.map((r) => metricOf(metric, r.stats, sc.pot)).filter((v): v is number => v !== null);
  const mean = overall.length ? overall.reduce((a, b) => a + b, 0) / overall.length : 0;
  const [sort, setSort] = useState<"order" | "desc">("order");
  const table = useMemo(() => {
    const t0 = rows.map((r) => ({ ...r, v: metricOf(metric, r.stats, sc.pot) }));
    return sort === "desc" ? [...t0].sort((a, b) => (b.v ?? -1) - (a.v ?? -1)) : t0;
  }, [rows, metric, sc.pot, sort]);
  const narrowed = filterActive(filter);

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-extrabold">{t("rep.title")}</h1>
        <p className="text-sm text-muted">{t("rep.subtitle")}</p>
      </header>
      <StudyTabs />
      <TextureQuiz />

      <ScenarioPicker scenarios={index.scenarios} value={scenario} testid="rscenario" onChange={setScenario} />

      <section className="space-y-2 rounded-card border border-line bg-surface p-4" aria-labelledby="rep-filter-title" data-testid="rep-filter">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <h2 id="rep-filter-title" className="text-sm font-bold">
            {t("rep.filter")}
          </h2>
          <span className="text-xs text-muted" data-testid="rep-filter-count">
            {t("rep.filter.count", { n: rows.length, total: all.length })}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {GROUPS.map((g) => (
            <label key={g} className="text-xs font-bold text-muted">
              {t(`rep.by.${g}` as Key)}
              <select
                value={filter[g] ?? ""}
                onChange={(e) => setFilter({ ...filter, [g]: e.target.value || undefined })}
                data-testid={`rep-filter-${g}`}
                className="mt-0.5 block min-h-tap w-full rounded-control border border-line bg-surface-2 px-2 text-sm font-normal text-ink"
              >
                <option value="">{t("rep.filter.all")}</option>
                {ORDER[g].map((k) => (
                  <option key={k} value={k}>
                    {labelOf(g, k)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        {narrowed && (
          <button type="button" onClick={() => setFilter({})} className="min-h-tap rounded-full border border-line px-3 text-xs font-semibold text-muted" data-testid="rep-filter-clear">
            {t("rep.filter.clear")}
          </button>
        )}
      </section>

      <section className="space-y-3 rounded-card border border-line bg-surface p-4" aria-label={t("rep.by")}>
        <div>
          <p className="mb-1 text-xs font-bold text-muted">{t("rep.by")}</p>
          <div className="flex flex-wrap gap-1.5">
            {GROUPS.map((g) => (
              <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(g)} className={`min-h-tap rounded-full border px-3 text-sm font-semibold ${group === g ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface-2 text-muted"}`}>
                {t(`rep.by.${g}` as Key)}
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1 text-xs font-bold text-muted">{t("rep.metric")}</p>
          <div className="space-y-1.5">
            {(["oop", "ip"] as const).map((side) => (
              <div key={side} role="group" aria-labelledby={`rep-side-${side}`} className="grid grid-cols-[2.25rem_1fr] items-start gap-1.5">
                <span id={`rep-side-${side}`} className="flex min-h-tap items-center text-xs font-bold text-muted">
                  {t(side === "oop" ? "rep.side.oop" : "rep.side.ip")}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {metrics
                    .filter((m) => sideOf(m) === side)
                    .map((m) => (
                      <button key={m} type="button" aria-pressed={metric === m} onClick={() => setMetric(m)} data-testid={`rep-metric-${m}`} className={`min-h-tap rounded-full border px-3 text-sm font-semibold ${metric === m ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface-2 text-muted"}`}>
                        {chipLabel(m)}
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted">{t("rep.side.ipNote")}</p>
        </div>

        <h2 className="text-sm font-bold" data-testid="rep-metric-name">
          {metricLabel(metric)}
        </h2>

        {rows.length === 0 && (
          <p className="text-sm text-muted" data-testid="rep-none">
            {t("rep.filter.none")}
          </p>
        )}
        <ul className="space-y-2" aria-label={metricLabel(metric)} data-testid="rep-bars">
          {groups.map((g) => (
            <li key={g.key} className="grid grid-cols-[6.5rem_1fr_3.2rem] items-center gap-2 text-sm">
              <span className="font-semibold">
                {labelOf(group, g.key)} <span className="text-xs font-normal text-muted">({g.n})</span>
              </span>
              <span className="relative h-5 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`${(g.avg * 100).toFixed(0)}%`}>
                <span className="absolute inset-y-0 left-0 rounded-full bg-[var(--accent)]" style={{ width: `${Math.min(100, g.avg * 100)}%` }} />
                <span className="absolute inset-y-0 w-0.5 bg-ink/70" style={{ left: `${Math.min(100, mean * 100)}%` }} aria-hidden />
              </span>
              <span className="text-right font-extrabold tabular-nums">{(g.avg * 100).toFixed(0)}%</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">
          {t("rep.col.avg")} {(mean * 100).toFixed(0)}% · {t("rep.note", { n: index.flops.length })}
        </p>
      </section>

      <section className="rounded-card border border-line bg-surface p-4" aria-label={t("rep.table")}>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-bold">{t("rep.table")}</h2>
          <button type="button" onClick={() => setSort(sort === "order" ? "desc" : "order")} className="min-h-tap rounded-full border border-line px-3 text-xs font-semibold text-muted">
            {sort === "order" ? "↓ " : "# "}
            {shortLabel(metric)}
          </button>
        </div>
        <TableBox>
          <table className="w-full text-sm" data-testid="rep-table">
            <thead>
              <tr className="break-keep text-left text-xs text-muted">
                <th scope="col" className="pb-1 font-semibold">
                  {t("rep.col.board")}
                </th>
                <th scope="col" className="pb-1 text-right font-semibold">
                  {shortLabel(metric)}
                </th>
                <th scope="col" className="pb-1 text-right font-semibold">
                  {shortLabel("eqIp")}
                </th>
                <th scope="col" className="pb-1" />
              </tr>
            </thead>
            <tbody>
              {table.map((r) => (
                <tr key={r.i} className="border-t border-line">
                  <th scope="row" className="py-1.5 text-left">
                    <span className="inline-flex gap-0.5" aria-label={r.text}>
                      {r.board.map((c) => (
                        <PlayingCard key={c} card={cardOf(c)} size="sm" />
                      ))}
                    </span>
                  </th>
                  <td className="text-right font-bold tabular-nums">{r.v === null ? "–" : `${(r.v * 100).toFixed(0)}%`}</td>
                  <td className="text-right tabular-nums text-muted">{r.stats ? `${(r.stats.eqIp * 100).toFixed(0)}%` : "–"}</td>
                  <td className="text-right">
                    <Link href={postflopLink(scenario, flopRootPos(r.board))} aria-label={`${t("rep.open")}: ${r.text}`} className="inline-flex min-h-tap items-center whitespace-nowrap rounded-control border border-line px-3 text-xs font-semibold text-muted">
                      {t("rep.openShort")}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      </section>
    </div>
  );
}

export default function ReportPage() {
  const [index, setIndex] = useState<PfIndex | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { t } = useSettings();
  useEffect(() => {
    loadIndex().then(setIndex).catch((e) => setErr(String(e?.message ?? e)));
  }, []);
  if (err) return <p role="alert" className="rounded-card border border-line bg-surface p-4 text-sm">{t("pf.missing")} {err}</p>;
  if (!index)
    return (
      <div className="space-y-3">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  return <Report index={index} />;
}
