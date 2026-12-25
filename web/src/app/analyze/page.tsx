"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PlayingCard } from "@/components/PlayingCard";
import { ApproxNote } from "@/components/ApproxNote";
import { SolutionGate } from "@/components/SolutionGate";
import { ReviewTabs } from "@/components/analyze/ReviewTabs";
import { DecisionRow, useManifestOf } from "@/components/analyze/DecisionRow";
import { GradeBadge } from "@/components/practice/ResultPanel";
import { analyzeHand, effectiveStack, MAX_STACK, MIN_STACK } from "@/lib/analyze/match";
import { filterHands, HAND_MIN_LOSSES, HAND_PERIODS, HAND_STREETS, mistakeSolution, practiceItems, solutionOf, spotsIn, summarize, weakSpots } from "@/lib/analyze/aggregate";
import type { HandFilter, HandPeriod, HandStreet } from "@/lib/analyze/aggregate";
import { handSeatNames, normalizeHand, tableOfHand } from "@/lib/analyze/normalize";
import { tableName } from "@/lib/i18n/tables";
import { parseHandBlock, splitHandBlocks } from "@/lib/analyze/parse";
import { replayHref } from "@/lib/analyze/replay";
import type { ParsedHand } from "@/lib/analyze/parse";
import { reasonText } from "@/lib/analyze/reasons";
import type { Key } from "@/lib/i18n/ja";
import { cardOf } from "@/lib/postflop/combos";
import { currentPreflopNode } from "@/lib/practice/position";
import { preflopLink } from "@/lib/study/links";
import { saveDraft } from "@/lib/solve/draft";
import { newId } from "@/lib/util/id";
import { timeSlicer } from "@/lib/util/yield";
import { depthOf, nearestDepth } from "@/lib/solution/loader";
import { DEFAULT_GAME, DEFAULT_PLAYERS, gameOfId, playersOf, rakeOf } from "@/lib/solution/catalog";
import type { SolutionStore } from "@/lib/solution/loader";
import { useSolutionStore } from "@/lib/solution/context";
import { SPOT_TYPES } from "@/lib/solution/types";
import type { SpotType } from "@/lib/solution/types";
import { useSettings } from "@/lib/settings";
import { getRepo } from "@/lib/storage/idb";
import type { StoredHand } from "@/lib/storage/types";
import { emsOf } from "@/lib/util/emsOf";

interface Report {
  total: number;
  added: number;
  dup: number;
  skipped: Record<string, number>;
  /** names of picked files without a single hand block */
  emptyFiles: string[];
  cancelled: boolean;
}

const PAGE = 15;
/** larger files are refused before reading them (a real month of play is a few MB) */
const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** analysed hands are saved in batches, so stopping keeps what is done */
const SAVE_EVERY = 200;

/** the page frame is static HTML (painted at once); importing and grading wait for the solution data */
export default function AnalyzePage() {
  const { t } = useSettings();
  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-extrabold">{t("analyze.title")}</h1>
        <p className="text-sm text-muted">{t("analyze.subtitle")}</p>
      </header>
      <ReviewTabs />
      <SolutionGate grid={false}>{(store) => <Analyze store={store} />}</SolutionGate>
    </div>
  );
}

function Analyze({ store }: { store: SolutionStore }) {
  const { t } = useSettings();
  const router = useRouter();
  const { getStore } = useSolutionStore();
  const [hands, setHands] = useState<StoredHand[] | null>(null);
  const [busy, setBusy] = useState<{ stage: "read" | "analyze"; done: number; total: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const cancelled = useRef(false);
  const [report, setReport] = useState<Report | null>(null);
  const [paste, setPaste] = useState("");
  const [filter, setFilter] = useState<HandFilter>({ seat: null, mistakesOnly: true, spot: null, sort: "loss", period: "all", minLoss: 0, street: "any" });
  const [shown, setShown] = useState(PAGE);
  const [note, setNote] = useState("");

  const refresh = useCallback(() => {
    getRepo()
      .listHands()
      .then(setHands)
      .catch(() => setHands([]));
  }, []);
  useEffect(refresh, [refresh]);

  /**
   * Reads, grades and saves hand histories without freezing the screen: the work runs in ~12 ms slices,
   * shows progress, can be stopped, and one broken hand never aborts the rest.
   */
  const importTexts = async (files: { name: string; text: string }[], refused: string[] = []) => {
    cancelled.current = false;
    setFailure(null);
    setReport(null);
    const rep: Report = { total: 0, added: 0, dup: 0, skipped: {}, emptyFiles: [], cancelled: false };
    const skip = (reason: string) => (rep.skipped[reason] = (rep.skipped[reason] ?? 0) + 1);
    refused.forEach(() => skip("file too large"));
    const tick = timeSlicer();
    try {
      const repo = getRepo();
      // the stored hands and their times. One without a time (ts 0: hands before 10:00 were read that way until
      // 2026-12-21) is imported again when the file gives its time
      const have = new Map((await repo.listHands()).map((h) => [h.id, h.ts]));
      const blocks: string[] = [];
      for (const f of files) {
        const b = splitHandBlocks(f.text);
        if (!b.length && f.name) rep.emptyFiles.push(f.name);
        blocks.push(...b);
      }
      rep.total = blocks.length;

      // 1. parse
      const todo: ParsedHand[] = [];
      for (let i = 0; i < blocks.length && !cancelled.current; i++) {
        const h = parseHandBlock(blocks[i]);
        if ("reason" in h) skip(h.reason);
        else if (have.has(h.id) && (have.get(h.id) || !h.ts)) rep.dup++;
        else {
          have.set(h.id, h.ts);
          todo.push(h);
        }
        if (i % 50 === 0) setBusy({ stage: "read", done: i, total: blocks.length });
        await tick();
      }

      // 2. grade against the solution nearest to each hand's effective stack, saving in batches. A hand is placed on its
      // own table (normalize.ts: heads-up, 6 or 9 seats) and graded on that table's solution, whichever table is
      // selected (REFACTOR_PLAN 3-6)
      const rake = rakeOf(store.manifest.id);
      const home = playersOf(store.manifest.id) === DEFAULT_PLAYERS && gameOfId(store.manifest.id) === DEFAULT_GAME ? store : await getStore(nearestDepth(depthOf(store.manifest.id)), rake, DEFAULT_PLAYERS);
      let batch: StoredHand[] = [];
      const flush = async () => {
        if (!batch.length) return;
        await repo.putHands(batch);
        rep.added += batch.length;
        batch = [];
      };
      for (let i = 0; i < todo.length && !cancelled.current; i++) {
        try {
          const n = normalizeHand(todo[i]);
          if ("reason" in n) skip(n.reason);
          else {
            const eff = effectiveStack(n);
            const table = tableOfHand(n);
            const src =
              table !== DEFAULT_PLAYERS
                ? await getStore(nearestDepth(eff, table), rake, table)
                : eff >= MIN_STACK && eff <= MAX_STACK
                  ? await getStore(nearestDepth(eff), rake, DEFAULT_PLAYERS).catch(() => home)
                  : home;
            batch.push({ id: n.id, site: todo[i].site, ts: n.ts, importedAt: Date.now(), hand: n, analysis: await analyzeHand(src, n) });
          }
        } catch (e) {
          skip(`internal error (${e instanceof Error ? e.message : String(e)})`);
        }
        if (batch.length >= SAVE_EVERY) await flush();
        if (i % 20 === 0) setBusy({ stage: "analyze", done: i, total: todo.length });
        await tick();
      }
      await flush();
      rep.cancelled = cancelled.current;
      setReport(rep);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      setShown(PAGE);
      refresh();
    }
  };

  const onFiles = async (picked: FileList | null) => {
    if (!picked?.length) return;
    const all = [...picked];
    const ok = all.filter((f) => f.size <= MAX_FILE_BYTES);
    const refused = all.filter((f) => f.size > MAX_FILE_BYTES).map((f) => f.name);
    setBusy({ stage: "read", done: 0, total: 0 });
    let texts: { name: string; text: string }[];
    try {
      texts = await Promise.all(ok.map(async (f) => ({ name: f.name, text: await f.text() })));
    } catch (e) {
      setBusy(null);
      setFailure(e instanceof Error ? e.message : String(e));
      return;
    }
    await importTexts(texts, refused);
  };

  const list = useMemo(() => hands ?? [], [hands]);
  const summary = useMemo(() => summarize(list), [list]);
  const weak = useMemo(() => weakSpots(list), [list]);
  const view = useMemo(() => filterHands(list, filter), [list, filter]);
  const spots = useMemo(() => spotsIn(list, SPOT_TYPES), [list]);
  // the tables the hands were placed on (6 seats first, as it always was the only one)
  const tables = useMemo(() => [DEFAULT_PLAYERS, ...[...new Set(list.map((h) => tableOfHand(h.hand)))].filter((x) => x !== DEFAULT_PLAYERS).sort((a, b) => a - b)], [list]);
  /** a seat of a table as the screen names it: "BTN", "ヘッズアップ SB", "9-max UTG+1" */
  const seatText = (table: number, seat: number) => `${table === DEFAULT_PLAYERS ? "" : `${tableName(t, table)} `}${handSeatNames({ table })[seat]}`;

  const makeSet = async (seat?: number, spot?: SpotType, table = DEFAULT_PLAYERS) => {
    // one solution (table and stack depth) per set: the one with the most mistakes
    const solution = mistakeSolution(list, seat, spot, table);
    const items = solution ? practiceItems(list, 30, seat, spot, solution, table) : [];
    if (!solution || !items.length) {
      setNote(t("analyze.setNone"));
      return;
    }
    const id = newId("a");
    const players = playersOf(solution);
    const where = `${players === DEFAULT_PLAYERS ? "" : `${tableName(t, players)} `}${depthOf(solution)}bb`;
    await getRepo().setMeta(`practiceSet:${id}`, { title: `${t("analyze.setTitle")} · ${where}`, solution, items });
    router.push(`/practice/#set=${id}`);
  };

  return (
    <div className="space-y-5">
      {/* import */}
      <section className="space-y-3 rounded-card border border-line bg-surface p-4" aria-label={t("analyze.import")}>
        <h2 className="font-bold">{t("analyze.import")}</h2>
        <label className="flex min-h-tap-lg cursor-pointer items-center justify-center rounded-control bg-accent px-4 font-bold text-accent-ink focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--focus)]">
          {t("analyze.pickFiles")}
          <input
            type="file"
            multiple
            accept=".txt,text/plain"
            data-testid="hh-file"
            className="sr-only"
            onChange={(e) => {
              void onFiles(e.target.files);
              e.target.value = ""; // the same file chosen again (it grows while playing) is a change only then
            }}
            disabled={!!busy}
          />
        </label>
        <details>
          <summary className="min-h-tap cursor-pointer text-sm font-semibold">{t("analyze.paste")}</summary>
          <textarea
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            data-testid="hh-paste"
            rows={5}
            spellCheck={false}
            placeholder={t("analyze.pasteHint")}
            className="mt-2 w-full rounded-control border border-line bg-surface-2 p-2 font-mono text-xs"
          />
          <button type="button" data-testid="hh-run" disabled={!paste.trim() || !!busy} onClick={() => importTexts([{ name: "", text: paste }]).then(() => setPaste(""))} className="mt-2 min-h-tap rounded-control border border-accent px-4 font-bold text-accent-text disabled:opacity-50">
            {t("analyze.run")}
          </button>
        </details>
        <p className="text-xs text-muted">{t("analyze.privacy")}</p>
        <p className="text-xs text-muted">{t("analyze.limits")}</p>
        <ApproxNote>{t("approx.analyze")}</ApproxNote>
        {busy && (
          <div role="status" data-testid="hh-busy" className="space-y-2">
            <div className="flex items-center gap-3">
              <p className="flex-1 text-sm font-semibold">{t(busy.stage === "read" ? "analyze.reading" : "analyze.working", { done: busy.done, total: busy.total || "…" })}</p>
              <button type="button" data-testid="hh-cancel" onClick={() => (cancelled.current = true)} className="min-h-tap rounded-control border border-line px-4 text-sm font-semibold">
                {t("analyze.cancel")}
              </button>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={t("analyze.import")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={busy.total ? Math.round((100 * busy.done) / busy.total) : 0}>
              <div className="h-full bg-accent transition-[width]" style={{ width: `${busy.total ? (100 * busy.done) / busy.total : 0}%` }} />
            </div>
          </div>
        )}
        {failure && (
          <p role="alert" className="text-sm text-[color:var(--g-blunder)]" data-testid="hh-failed">
            {t("analyze.failed", { msg: failure })}
          </p>
        )}
        {report && (
          <div role="status" data-testid="hh-report" className="space-y-1 text-sm">
            <p className="font-semibold">{report.total === 0 ? t("analyze.noHands") : t("analyze.result", { total: report.total, added: report.added, dup: report.dup, skipped: Object.values(report.skipped).reduce((a, b) => a + b, 0) })}</p>
            {report.cancelled && <p>{t("analyze.cancelled")}</p>}
            {report.emptyFiles.length > 0 && <p className="text-muted">{t("analyze.emptyFiles", { names: report.emptyFiles.join(", ") })}</p>}
            {Object.keys(report.skipped).length > 0 && (
              <details>
                <summary className="cursor-pointer text-muted">{t("analyze.skipList")}</summary>
                <ul className="mt-1 list-disc pl-5 text-muted">
                  {Object.entries(report.skipped).map(([reason, n]) => (
                    <li key={reason}>
                      {reasonText(reason, t)} × {n}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </section>

      {hands === null ? null : list.length === 0 ? (
        <p className="rounded-card border border-dashed border-line p-6 text-center text-sm text-muted">{t("analyze.empty")}</p>
      ) : (
        <>
          {/* summary */}
          <section aria-label={t("analyze.summary")} className="space-y-3">
            <h2 className="font-bold">{t("analyze.summary")}</h2>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="hh-summary">
              {(
                [
                  [t("analyze.sum.hands"), String(summary.hands)],
                  [t("analyze.sum.decisions"), String(summary.decisions)],
                  [t("analyze.sum.loss"), `−${summary.lossPer100.toFixed(1)}bb`],
                  [t("analyze.sum.net"), `${summary.netPer100 >= 0 ? "+" : "−"}${Math.abs(summary.netPer100).toFixed(1)}bb`],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="@container rounded-card border border-line bg-surface p-3">
                  <dt className="text-xs text-muted">{k}</dt>
                  <dd className="fit-number font-extrabold leading-7 tabular-nums [--size:1.25rem]" style={emsOf(v)}>
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-1.5" aria-label="grades">
              {(["best", "correct", "inaccurate", "mistake", "blunder"] as const).map((g) => (
                <span key={g} className="flex items-center gap-1 text-sm">
                  <GradeBadge grade={g} />
                  <b className="tabular-nums">{summary.byGrade[g]}</b>
                </span>
              ))}
            </div>
          </section>

          {/* weak spots */}
          <section className="space-y-2" aria-label={t("analyze.weak")}>
            <h2 className="font-bold">{t("analyze.weak")}</h2>
            {weak.length === 0 ? (
              <p className="text-sm text-muted">{t("stats.weakNone")}</p>
            ) : (
              <ul className="space-y-2" data-testid="hh-weak">
                {weak.map((w) => (
                  <li key={`${w.table}:${w.seat}:${w.spot}`} className="flex items-center gap-3 rounded-card border border-line bg-surface p-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold">
                        {seatText(w.table, w.seat)} · {t(`spot.${w.spot}` as Key)}
                      </p>
                      <p className="text-xs text-muted">{t("analyze.weak.row", { n: w.n, avg: w.avgLoss.toFixed(2), total: w.totalLoss.toFixed(1) })}</p>
                    </div>
                    <button type="button" onClick={() => makeSet(w.seat, w.spot, w.table)} className="min-h-tap rounded-control border border-accent px-3 text-sm font-bold text-accent-text">
                      {t("analyze.weak.practice")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" data-testid="hh-make-set" onClick={() => makeSet()} className="min-h-tap-lg w-full rounded-card bg-accent font-bold text-accent-ink">
              {t("analyze.makeSet")}
            </button>
            {note && (
              <p role="status" className="text-sm text-muted">
                {note}
              </p>
            )}
          </section>

          {/* list */}
          <section className="space-y-3" aria-label={t("analyze.hands")}>
            <h2 className="font-bold">{t("analyze.hands")}</h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" aria-pressed={filter.mistakesOnly} onClick={() => setFilter({ ...filter, mistakesOnly: !filter.mistakesOnly })} className={`min-h-tap rounded-full border px-3 text-sm font-semibold ${filter.mistakesOnly ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-muted"}`}>
                {t("analyze.f.mistakes")}
              </button>
              <select
                aria-label={t("analyze.f.seat")}
                data-testid="hh-f-seat"
                value={filter.seat === null ? "" : `${filter.table ?? DEFAULT_PLAYERS}:${filter.seat}`}
                onChange={(e) => {
                  const [table, seat] = e.target.value.split(":").map(Number);
                  setFilter({ ...filter, seat: e.target.value === "" ? null : seat, table: e.target.value === "" ? undefined : table });
                }}
                className="min-h-tap rounded-full border border-line bg-surface px-3 text-sm"
              >
                <option value="">{t("analyze.f.seat")}: {t("analyze.f.all")}</option>
                {/* the seats of the 6-seat table always, and of the other tables when hands were placed on them */}
                {tables.map((table) =>
                  handSeatNames({ table }).map((_, i) => (
                    <option key={`${table}:${i}`} value={`${table}:${i}`}>
                      {seatText(table, i)}
                    </option>
                  )),
                )}
              </select>
              <select aria-label={t("analyze.f.spot")} data-testid="hh-f-spot" value={filter.spot ?? ""} onChange={(e) => setFilter({ ...filter, spot: e.target.value === "" ? null : (e.target.value as SpotType) })} className="min-h-tap rounded-full border border-line bg-surface px-3 text-sm">
                <option value="">
                  {t("analyze.f.spot")}: {t("analyze.f.all")}
                </option>
                {spots.map((s) => (
                  <option key={s} value={s}>
                    {t(`spot.${s}` as Key)}
                  </option>
                ))}
              </select>
              <select aria-label={t("analyze.f.street")} data-testid="hh-f-street" value={filter.street ?? "any"} onChange={(e) => setFilter({ ...filter, street: e.target.value as HandStreet })} className="min-h-tap rounded-full border border-line bg-surface px-3 text-sm">
                {HAND_STREETS.map((s) => (
                  <option key={s} value={s}>
                    {s === "any" ? `${t("analyze.f.street")}: ${t("analyze.f.all")}` : t(`analyze.f.street.${s}` as Key)}
                  </option>
                ))}
              </select>
              <select aria-label={t("analyze.f.minLoss")} data-testid="hh-f-loss" value={filter.minLoss ?? 0} onChange={(e) => setFilter({ ...filter, minLoss: Number(e.target.value) })} className="min-h-tap rounded-full border border-line bg-surface px-3 text-sm">
                {HAND_MIN_LOSSES.map((x) => (
                  <option key={x} value={x}>
                    {t("analyze.f.minLoss")}: {x === 0 ? t("analyze.f.all") : t("analyze.f.minLossAt", { n: x })}
                  </option>
                ))}
              </select>
              <select aria-label={t("analyze.f.period")} data-testid="hh-f-period" value={filter.period ?? "all"} onChange={(e) => setFilter({ ...filter, period: e.target.value as HandPeriod })} className="min-h-tap rounded-full border border-line bg-surface px-3 text-sm">
                {HAND_PERIODS.map((p) => (
                  <option key={p} value={p}>
                    {t("analyze.f.period")}: {p === "all" ? t("analyze.f.all") : t(`analyze.f.period.${p}` as Key)}
                  </option>
                ))}
              </select>
              <select aria-label="sort" value={filter.sort} onChange={(e) => setFilter({ ...filter, sort: e.target.value as HandFilter["sort"] })} className="min-h-tap rounded-full border border-line bg-surface px-3 text-sm">
                <option value="loss">{t("analyze.sort.loss")}</option>
                <option value="recent">{t("analyze.sort.recent")}</option>
              </select>
            </div>
            <p className="text-sm text-muted" data-testid="hh-count" aria-live="polite">
              {view.length === 0 ? t("analyze.f.none") : t("analyze.f.count", { n: view.length })}
            </p>
            <ul className="space-y-3" data-testid="hh-list">
              {view.slice(0, shown).map((h) => (
                <HandCard key={h.id} h={h} onChange={refresh} />
              ))}
            </ul>
            {view.length > shown && (
              <button type="button" onClick={() => setShown(shown + PAGE)} className="min-h-tap w-full rounded-control border border-line font-semibold">
                {t("analyze.more")}
              </button>
            )}
          </section>
          <button
            type="button"
            onClick={async () => {
              if (confirm(t("analyze.clearAsk"))) {
                await getRepo().clearHands();
                setReport(null);
                refresh();
              }
            }}
            className="min-h-tap text-sm text-muted underline"
          >
            {t("analyze.clear")}
          </button>
        </>
      )}
    </div>
  );
}

function HandCard({ h, onChange }: { h: StoredHand; onChange: () => void }) {
  const { t } = useSettings();
  const router = useRouter();
  const m = useManifestOf(solutionOf(h));
  const a = h.analysis;
  // the worst decision gets a Study link when today's data has its position: looked up from its position key;
  // no link until the manifest is there
  const worstPos = a.worst && m && currentPreflopNode(m, a.worst) !== null ? a.worst.pos : null;
  const [c1, c2] = h.hand.heroCards;
  const net = h.hand.heroNet;
  const table = tableOfHand(h.hand);
  const names = handSeatNames(h.hand);
  const openSolve = () => {
    const l = a.flopLink!;
    saveDraft({ board: l.board, oopText: l.oopText, ipText: l.ipText, oopName: names[l.oopSeat], ipName: names[l.ipSeat], pot: l.pot, stack: l.stack });
    router.push("/solve/");
  };
  return (
    <li className="space-y-2 rounded-card border border-line bg-surface p-3" data-testid="hh-hand">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex shrink-0 gap-0.5">
          <PlayingCard card={cardOf(c1)} size="sm" />
          <PlayingCard card={cardOf(c2)} size="sm" />
        </span>
        <div className="min-w-0 flex-1 basis-28">
          <p className="font-bold">
            {table === DEFAULT_PLAYERS ? "" : `${tableName(t, table)} `}
            {names[h.hand.heroSeat]} <span className="text-xs font-semibold text-muted">· {t("analyze.stackNote", { n: Math.round(h.hand.stacks[h.hand.heroSeat]) })}</span>
          </p>
          <p className="text-xs text-muted">
            {new Date(h.ts).toLocaleDateString()} · {t("analyze.result.net", { n: `${net >= 0 ? "+" : "−"}${Math.abs(net).toFixed(1)}` })}
          </p>
        </div>
        {a.evLoss > 0.005 && <span className="ml-auto text-lg font-extrabold tabular-nums text-[color:var(--g-blunder)]">{t("analyze.loss", { n: a.evLoss.toFixed(2) })}</span>}
      </div>

      {a.status === "skipped" && <p className="text-sm text-muted">{t("analyze.skipped", { reason: reasonText(a.reason ?? "", t) })}</p>}
      {a.status === "partial" && <p className="text-xs text-muted">{t("analyze.partial", { reason: reasonText(a.reason ?? "", t) })}</p>}

      <ul className="space-y-1.5">
        {a.decisions.map((d, i) => (
          <DecisionRow key={i} d={d} m={m} />
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {worstPos !== null && (
          <Link href={preflopLink(depthOf(a.solution), worstPos, null, playersOf(a.solution))} className="min-h-tap rounded-control border border-line px-3 py-2 text-sm font-semibold">
            {t("analyze.openStudy")}
          </Link>
        )}
        <Link href={replayHref(h.id)} data-testid="hh-replay" className="min-h-tap rounded-control border border-line px-3 py-2 text-sm font-semibold">
          {t("analyze.replay")}
        </Link>
        {a.flopLink && (
          <button type="button" data-testid="hh-solve" onClick={openSolve} title={t("analyze.solveHint", { pot: a.flopLink.pot, stack: a.flopLink.stack })} className="min-h-tap rounded-control border border-accent px-3 text-sm font-bold text-accent-text">
            {t("analyze.openSolve")}
          </button>
        )}
        <button
          type="button"
          onClick={async () => {
            await getRepo().deleteHand(h.id);
            onChange();
          }}
          className="ml-auto min-h-tap px-2 text-sm text-muted"
        >
          {t("analyze.delete")}
        </button>
      </div>
      {!a.flopLink && h.hand.board.length >= 3 && <p className="text-xs text-muted">{t("analyze.noPostflop")}</p>}
    </li>
  );
}
