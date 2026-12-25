"use client";
import { ReviewTabs } from "@/components/analyze/ReviewTabs";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LineChart, Ring } from "@/components/Charts";
import { IconFlame } from "@/components/icons";
import { Skeleton } from "@/components/Skeleton";
import { useSettings } from "@/lib/settings";
import { useNow } from "@/lib/util/hooks";
import { SEATS } from "@/lib/solution/tree";
import { ALL_SPOT_COLUMNS } from "@/lib/solution/types";
import { getRepo } from "@/lib/storage/idb";
import { readIcmLog, summarizeIcm } from "@/lib/storage/icmLog";
import { handLabel, resolveStudyHref, seatLabel } from "@/lib/storage/mistakes";
import type { StudySources } from "@/lib/storage/mistakes";
import { decodeFlop } from "@/lib/postflop/decode";
import { loadFlop, PF_INDEX } from "@/lib/postflop/loader";
import { riverLayer } from "@/lib/postflop/riverSolver";
import { useSolutionStore } from "@/lib/solution/context";
import type { IcmLogEntry } from "@/lib/storage/icmLog";
import { RATING_SETTLE, ratingChange, ratingSeries } from "@/lib/storage/rating";
import { emptyStats, loadStats, statsHeatmap, statsMistakes, statsRating, statsSeries, statsStreak, statsSummary, statsToday, statsWeakSpots } from "@/lib/storage/statsCache";
import type { StatsCache } from "@/lib/storage/statsCache";
import type { Attempt } from "@/lib/storage/types";
import { GRADES } from "@/lib/practice/grading";
import { GRADE_GLYPH, gradeColor } from "@/components/practice/ResultPanel";
import type { Key } from "@/lib/i18n/ja";
import { tableTagOf } from "@/lib/i18n/tables";
import { emsOf } from "@/lib/util/emsOf";

function lossColor(loss: number): string {
  const t = Math.min(1, loss / 0.5);
  return `color-mix(in oklab, var(--g-blunder) ${Math.round(t * 70)}%, var(--surface-2))`;
}

/** before the totals are read (only the skeleton shows then) */
const EMPTY = emptyStats();

export default function StatsPage() {
  const { t, settings } = useSettings();
  // the totals kept up to date in meta (lib/storage/statsCache.ts), not every record (REFACTOR_PLAN step 2-7)
  const [stats, setStats] = useState<StatsCache | null>(null);
  const [icmLog, setIcmLog] = useState<IcmLogEntry[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    // the ICM drill log first, so it is there when the records appear
    readIcmLog(getRepo())
      .catch(() => [])
      .then((icm) => {
        setIcmLog(icm);
        return loadStats(getRepo());
      })
      .then(setStats)
      .catch(() => setStats(emptyStats()));
  }, []);
  useEffect(load, [load]);

  const now = useNow();
  const cur = stats ?? EMPTY;
  const sum = useMemo(() => statsSummary(cur), [cur]);
  const series = useMemo(() => statsSeries(cur, 30, now), [cur, now]);
  const heat = useMemo(() => statsHeatmap(cur), [cur]);
  const weak = useMemo(() => statsWeakSpots(cur, 3, 5), [cur]);
  const streak = statsStreak(cur, now);
  const today = statsToday(cur, now);
  const notebook = useMemo(() => statsMistakes(cur), [cur]);
  const rating = statsRating(cur);
  const ratingDays = useMemo(() => ratingSeries(rating, 30, now), [rating, now]);
  const ratingMove = ratingChange(rating, 7, now);
  // Study links of the notebook: each record's position key is looked up in today's data, which needs the manifest
  // or the flop file; until then, and when the position is not there any more, the row has no link
  const { storeFor } = useSolutionStore();
  const sources = useMemo<StudySources>(
    () => ({
      manifest: async (id) => {
        const m = (await storeFor(id)).manifest;
        if (m.id !== id) throw new Error(`no solution ${id}`);
        return m;
      },
      flops: PF_INDEX.flops,
      flop: loadFlop,
      river: riverLayer(),
      // a record of practice on a saved solve opens that solve (REFACTOR_PLAN 5-10)
      solve: async (id) => {
        const s = await getRepo().getSolve(id);
        return s ? decodeFlop(s.bytes) : undefined;
      },
    }),
    [storeFor],
  );
  const [links, setLinks] = useState<{ of: Attempt[]; hrefs: (string | null)[] } | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all(notebook.map((a) => resolveStudyHref(a, sources))).then((hrefs) => alive && setLinks({ of: notebook, hrefs }));
    return () => {
      alive = false;
    };
  }, [notebook, sources]);
  const icm = useMemo(() => (icmLog.length ? summarizeIcm(icmLog) : null), [icmLog]);
  const byGrade = cur.grades;

  const exportData = async () => {
    const blob = new Blob([JSON.stringify(await getRepo().exportAll())], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `tessera-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const importData = async (f: File) => {
    try {
      const { dropped } = await getRepo().importAll(JSON.parse(await f.text()));
      setNote(dropped > 0 ? t("stats.importedDropped", { n: dropped }) : t("stats.imported"));
      load();
    } catch (e) {
      setNote(String(e));
    }
  };

  // backup / restore does not depend on the records: part of the static HTML as well
  const backup = (
        <section className="rounded-card border border-line bg-surface p-4">
          <h2 className="font-bold">{t("stats.sync")}</h2>
          <p className="mb-3 mt-1 text-sm text-muted">{t("stats.syncDesc")}</p>
          <div className="flex gap-2">
            <button type="button" onClick={exportData} className="min-h-tap flex-1 rounded-control border border-line font-semibold">
              {t("stats.export")}
            </button>
            <button type="button" onClick={() => fileRef.current?.click()} className="min-h-tap flex-1 rounded-control border border-line font-semibold">
              {t("stats.import")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // the same file chosen again is a change only then
                if (file) void importData(file);
              }}
            />
          </div>
          {note && (
            <p role="status" className="mt-2 text-sm text-accent-text">
              {note}
            </p>
          )}
        </section>
  );

  // the title and tabs are static HTML; the records (IndexedDB) fill in below
  const frame = (
    <>
      <header>
        <h1 className="text-2xl font-extrabold">{t("stats.title")}</h1>
        <p className="text-sm text-muted">{t("stats.subtitle")}</p>
      </header>
      <ReviewTabs />
    </>
  );
  if (!stats)
    return (
      <div className="space-y-5">
        {frame}
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
        {backup}
      </div>
    );

  return (
    <div className="space-y-5">
      {frame}

      <section className="grid grid-cols-[auto_1fr] items-center gap-4 rounded-sheet border border-line bg-surface p-4">
        <Ring value={today} max={settings.dailyGoal} label={t("stats.goalHands", { n: today, goal: settings.dailyGoal })}>
          <div className="text-2xl font-black" data-testid="today-count">
            {today}
          </div>
          <div className="text-[0.65rem] text-muted">/ {settings.dailyGoal}</div>
        </Ring>
        <div className="space-y-2">
          <p className="text-sm font-bold">{t("stats.goal")}</p>
          <p className="flex items-center gap-1.5 text-lg font-extrabold text-accent-text">
            <IconFlame width={22} height={22} />
            <span data-testid="streak-days">{t("stats.days", { n: streak })}</span>
          </p>
          <p className="text-xs text-muted">{t("stats.streakDays")}</p>
        </div>
      </section>

      {sum.n === 0 ? (
        <div className="rounded-card border border-dashed border-line p-6 text-center">
          <p className="text-muted">{t("stats.empty")}</p>
          <Link href="/practice/" className="mt-3 inline-grid min-h-tap-lg place-items-center rounded-control bg-accent px-6 font-bold text-accent-ink">
            {t("home.continue")}
          </Link>
        </div>
      ) : (
        <>
          <RatingCard r={rating.r} n={rating.n} move={ratingMove} days={ratingDays} labels={[series[0].date.slice(5), series[series.length - 1].date.slice(5)]} />

          <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              [t("stats.attempts"), String(sum.n)],
              [t("stats.accuracy"), `${Math.round(sum.accuracy * 100)}%`],
              [t("stats.avgLoss"), `${sum.avgLoss.toFixed(2)}bb`],
              [t("stats.avgScore"), sum.avgScore.toFixed(0)],
            ].map(([k, v]) => (
              <div key={k} className="@container rounded-card bg-surface p-3 text-center">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="fit-number font-black leading-8 [--size:1.5rem]" style={emsOf(v)}>
                  {v}
                </dd>
              </div>
            ))}
          </dl>

          <section className="rounded-card border border-line bg-surface p-4">
            <h2 className="mb-2 font-bold">{t("stats.trend")}</h2>
            <LineChart label={t("stats.trend")} values={series.map((d) => (d.n ? Math.round(d.avgScore) : null))} labels={[series[0].date.slice(5), series[series.length - 1].date.slice(5)]} />
          </section>

          <section className="rounded-card border border-line bg-surface p-4">
            <h2 className="mb-2 font-bold">{t("stats.gradeDist")}</h2>
            <div className="flex h-4 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={t("stats.gradeDist")}>
              {GRADES.map((g) => (
                <span key={g} style={{ width: `${(byGrade[g] / sum.n) * 100}%`, background: gradeColor(g) }} />
              ))}
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {GRADES.map((g) => (
                <li key={g} style={{ color: gradeColor(g) }} className="font-semibold">
                  {GRADE_GLYPH[g]} {t(`grade.${g}` as Key)} {byGrade[g]}
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-card border border-line bg-surface p-4">
            <h2 className="font-bold">{t("stats.heatmap")}</h2>
            <p className="mb-2 text-xs text-muted">{t("stats.heatmapHint")}</p>
            <div className="-mx-1 overflow-x-auto px-1">
              <table className="w-full min-w-[46rem] border-separate border-spacing-1 text-center text-xs" data-testid="heatmap">
                <thead>
                  <tr>
                    <th scope="col" className="sticky left-0 bg-surface" />
                    {ALL_SPOT_COLUMNS.map((s) => (
                      <th key={s} scope="col" className="whitespace-nowrap px-1 pb-1 font-semibold text-muted">
                        <abbr title={t(`spot.${s}` as Key)} className="no-underline">
                          {t(`spotShort.${s}` as Key)}
                        </abbr>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {SEATS.map((seat, si) => (
                    <tr key={seat}>
                      <th scope="row" className="sticky left-0 whitespace-nowrap bg-surface pr-1 text-left font-bold">
                        {seat}
                      </th>
                      {ALL_SPOT_COLUMNS.map((s) => {
                        const c = heat.find((h) => h.seat === si && h.spot === s);
                        return (
                          <td key={s} className="h-9 rounded-md" style={{ background: c ? lossColor(c.avgLoss) : "var(--surface-2)", opacity: c ? 1 : 0.5 }} title={c ? `${c.avgLoss.toFixed(2)}bb · ${c.n}` : t("stats.noDataCell")}>
                            {c ? <span className="font-bold">{c.avgLoss.toFixed(2)}</span> : <span className="text-muted">–</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-card border border-line bg-surface p-4">
            <h2 className="mb-2 font-bold">{t("stats.weak")}</h2>
            {weak.length === 0 ? (
              <p className="text-sm text-muted">{t("stats.weakNone")}</p>
            ) : (
              <ul className="space-y-2">
                {weak.map((w) => (
                  <li key={`${w.seat}-${w.spot}`} className="flex items-center justify-between gap-2 rounded-control bg-surface-2 p-3">
                    <span>
                      <b>{SEATS[w.seat]}</b> · {t(`spot.${w.spot}` as Key)}
                      <span className="block text-xs text-muted">
                        {t("stats.avgLoss")} {w.avgLoss.toFixed(2)}bb · {t("stats.nSamples", { n: w.n })}
                      </span>
                    </span>
                    <Link href={`/practice/#seat=${w.seat}&spot=${w.spot}`} className="min-h-tap shrink-0 rounded-control bg-accent px-3 py-2 text-sm font-bold text-accent-ink">
                      {t("stats.makeSet")}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-card border border-line bg-surface p-4" aria-label={t("stats.notebook")} data-testid="notebook">
            <h2 className="font-bold">{t("stats.notebook")}</h2>
            <p className="mb-2 text-xs text-muted">{t("stats.notebookDesc")}</p>
            {notebook.length === 0 ? (
              <p className="text-sm text-muted">{t("stats.notebookNone")}</p>
            ) : (
              <ul className="space-y-2">
                {notebook.map((a, i) => {
                  const href = links?.of === notebook ? links.hrefs[i] : null;
                  const body = (
                    <>
                      <span>
                        {tableTagOf(t, a.solution) && `${tableTagOf(t, a.solution)} `}
                        <b>{seatLabel(a)}</b> · {t(`spot.${a.spot}` as Key)} · <b>{handLabel(a)}</b>
                        <span className="block text-xs text-muted">
                          {t("stats.notebookRow", { grade: `${GRADE_GLYPH[a.grade]} ${t(`grade.${a.grade}` as Key)}`, loss: `${a.evLoss.toFixed(2)}bb` })}
                        </span>
                      </span>
                      {href && (
                        <span aria-hidden className="text-lg text-muted">
                          ›
                        </span>
                      )}
                    </>
                  );
                  return (
                    <li key={`${a.solution}:${a.pos}:${a.hand}`}>
                      {href ? (
                        <Link href={href} className="flex min-h-tap-lg items-center justify-between gap-2 rounded-control bg-surface-2 px-3 py-2">
                          {body}
                        </Link>
                      ) : (
                        <div className="flex min-h-tap-lg items-center justify-between gap-2 rounded-control bg-surface-2 px-3 py-2">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      {icm && (
        <section className="rounded-card border border-line bg-surface p-4" data-testid="icm-record">
          <h2 className="font-bold">{t("stats.icm")}</h2>
          <p className="mb-3 mt-1 text-xs text-muted">{t("stats.icmDesc")}</p>
          <dl className="grid upto-cols-3 gap-2 text-center">
            {[
              [t("stats.attempts"), String(icm.n)],
              [t("stats.accuracy"), `${Math.round(icm.accuracy * 100)}%`],
              [t("stats.avgLoss"), `${icm.avgLoss.toFixed(2)}%`],
            ].map(([k, v]) => (
              <div key={k} className="@container rounded-control bg-surface-2 p-2">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="fit-number font-black leading-7 [--size:1.25rem]" style={emsOf(v)}>
                  {v}
                </dd>
              </div>
            ))}
          </dl>
          <h3 className="mb-1 mt-3 text-sm font-bold">{t("stats.icmWorst")}</h3>
          <ul className="space-y-1 text-sm">
            {icm.byPos.slice(0, 3).map((r) => (
              <li key={r.pos} className="flex justify-between gap-2">
                <b>{r.pos}</b>
                <span className="text-muted">
                  {r.avgLoss.toFixed(2)}% · {t("stats.nSamples", { n: r.n })}
                </span>
              </li>
            ))}
          </ul>
          <Link href="/icm/" className="mt-3 inline-flex min-h-tap items-center rounded-full border border-accent px-4 text-sm font-bold text-accent-text">
            {t("stats.icmMore")}
          </Link>
        </section>
      )}

      {backup}
    </div>
  );
}

/** the rating (lib/storage/rating.ts; REFACTOR_PLAN 5-9, docs/17 G9): the number, its move in 7 days and 30 days of it */
function RatingCard({ r, n, move, days, labels }: { r: number; n: number; move: number | null; days: (number | null)[]; labels: string[] }) {
  const { t } = useSettings();
  const shown = days.map((v) => (v === null ? null : Math.round(v)));
  const have = shown.filter((v): v is number => v !== null);
  // a range that holds the line, in steps of 50, at least 100 high
  const lo = Math.floor((Math.min(...have, r) - 10) / 50) * 50;
  const hi = Math.max(lo + 100, Math.ceil((Math.max(...have, r) + 10) / 50) * 50);
  const m = move === null ? null : Math.round(move);
  const signed = m === null ? "" : m > 0 ? `+${m}` : m < 0 ? `−${-m}` : "±0";
  return (
    <section className="rounded-card border border-line bg-surface p-4" aria-labelledby="rating-title" data-testid="rating">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="rating-title" className="font-bold">
          {t("stats.rating")}
        </h2>
        <span className="text-xs text-muted">{t("stats.ratingCount", { n })}</span>
      </div>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-3">
        <span className="text-4xl font-black tabular-nums" data-testid="rating-value">
          {Math.round(r)}
        </span>
        {m !== null && (
          <span className={`text-sm font-bold tabular-nums ${m > 0 ? "text-[color:var(--g-correct)]" : m < 0 ? "text-[color:var(--g-blunder)]" : "text-muted"}`} data-testid="rating-change">
            {t("stats.ratingChange", { n: signed })}
          </span>
        )}
      </p>
      {n < RATING_SETTLE && <p className="text-xs text-muted">{t("stats.ratingSettling", { n: RATING_SETTLE - n })}</p>}
      {have.length > 0 && (
        <div className="mt-2">
          <LineChart label={t("stats.ratingTrend")} values={shown} min={lo} max={hi} labels={labels} />
        </div>
      )}
      <p className="mt-2 text-xs text-muted">{t("stats.ratingNote")}</p>
    </section>
  );
}
