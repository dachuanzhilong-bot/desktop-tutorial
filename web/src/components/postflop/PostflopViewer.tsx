"use client";
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { PlayingCard } from "@/components/PlayingCard";
import { ApproxNote } from "@/components/ApproxNote";
import { ActionLegend, GridAction, GridMode, RangeGrid } from "@/components/RangeGrid";
import { Skeleton, GridSkeleton } from "@/components/Skeleton";
import { edgeTone, KIND_ACTION, useEdgeText } from "@/components/postflop/edge";
import { TurnReport } from "@/components/postflop/TurnReport";
import { CurveChart, Histogram } from "@/components/Charts";
import { EvCompare } from "@/components/EvCompare";
import { TableBox } from "@/components/TableBox";
import { Term } from "@/components/Term";
import { StrategyBreakdown } from "@/components/StrategyBreakdown";
import { classInfo } from "@/lib/poker/hands";
import type { Key } from "@/lib/i18n/ja";
import { useSettings } from "@/lib/settings";
import { toClassSolution, mixOf, rangeCombos } from "@/lib/postflop/aggregate";
import { postflopBreakdown } from "@/lib/postflop/breakdown";
import { CATEGORY_IDS, CategoryId, classify, matchesCategory } from "@/lib/postflop/categories";
import { COMBOS, COMBOS_OF_CLASS, NC, cardOf, cardText, comboCards } from "@/lib/postflop/combos";
import { dense, DenseNode, PfFlop, PfNode } from "@/lib/postflop/decode";
import { EQ_BANDS, equityHistogram, evCurve, inEqBand } from "@/lib/postflop/distribution";
import { comboStats } from "@/lib/postflop/practice";
import { cardsNote, contextAt, EdgeLabel, labelEdge, lineReach, stepsTo } from "@/lib/postflop/replay";
import { RIVER_ITERATIONS, riverCards } from "@/lib/postflop/river";
import type { RiverSource } from "@/lib/postflop/river";
import { fmtBB } from "@/lib/solution/tree";
import { haptic } from "@/lib/util/haptics";
import { barItemStyle, barLayout, barProps } from "@/lib/util/barLayout";

const MODES: GridMode[] = ["strategy", "ev", "equity", "weight"];

export function BoardCards({ board, size = "sm" }: { board: number[]; size?: "sm" | "tbl" }) {
  return (
    <div className="flex items-center gap-1.5" aria-label="board" role="group">
      {board.map((c, i) => (
        <span key={i} className={i === 3 || i === 4 ? "ml-1" : ""}>
          <PlayingCard card={cardOf(c)} size={size} />
        </span>
      ))}
    </div>
  );
}

export interface ViewerExtraArgs {
  node: PfNode;
  d: DenseNode;
  actions: GridAction[];
  /** selected chart cell (hand class) or null */
  selected: number | null;
  /** is this combo shown under the current category / blocker filter */
  inFilter: (h: number) => boolean;
  board: number[];
  seat: string;
}

export interface ViewerProps {
  flop: PfFlop;
  oopName: string;
  ipName: string;
  /** shown under the chart: exploitability of the solution, % of the pot */
  exploit: number;
  nodeId: number;
  onNode: (id: number) => void;
  /** rendered under the hand panel of every decision node (the node-lock panel of the Solve screen) */
  extra?: (a: ViewerExtraArgs) => ReactNode;
  /** a v3 flop: the river is solved on the device when a card is picked at a river start (lib/postflop/river.ts) */
  river?: RiverControls;
}

/** the river of a v3 flop, as the screen that owns the flop runs it */
export interface RiverControls {
  /** a card picked at a river start whose river is not in the flop yet */
  onDeal: (node: number, card: number) => void;
  /** a river start is on screen: the solver may get ready */
  onShow?: () => void;
  /** the river being solved */
  busy: { node: number; card: number; done: number; total: number } | null;
  /** how the last river was opened; `computed` = rivers solved by this device's layer so far */
  last: { source: RiverSource; ms: number; solveMs?: number; computed: number } | null;
  error: boolean;
}

/** The Study chart for one solved postflop tree: board, line, next-action buttons, 13x13 chart, filters. */
export function PostflopViewer({ flop, oopName, ipName, exploit, nodeId, onNode, extra, river }: ViewerProps) {
  const { t, settings } = useSettings();
  const edgeText = useEdgeText();
  const [mode, setMode] = useState<GridMode>("strategy");
  const gridMode = useDeferredValue(mode);
  const [selected, setSelected] = useState<number | null>(null);
  const [category, setCategory] = useState<CategoryId>("all");
  const [blocker, setBlocker] = useState<number | null>(null);
  // an equity band of the filter (EQ_BANDS; REFACTOR_PLAN 5-10, docs/17 G13)
  const [band, setBand] = useState<number | null>(null);
  const node: PfNode = flop.nodes[Math.min(nodeId, flop.nodes.length - 1)];
  const ctx = useMemo(() => (flop && node ? contextAt(flop, node.id) : null), [flop, node]);
  const steps = useMemo(() => (flop && node ? stepsTo(flop, node.id) : []), [flop, node]);
  const reach = lineReach(flop, node.id);
  const d: DenseNode | null = useMemo(() => (node ? dense(node) : null), [node]);
  const sol = useMemo(() => (node && d ? toClassSolution(node.id, d) : null), [node, d]);

  const labels: EdgeLabel[] = useMemo(() => (flop && node && node.type === "decision" ? node.edges.map((_, i) => labelEdge(flop, node.id, i)) : []), [flop, node]);
  const bar = barLayout(node && node.type === "decision" ? node.edges.length : 0);
  const actions: GridAction[] = useMemo(() => labels.map((l, i) => ({ kind: KIND_ACTION[node?.edges[i].kind ?? 1], tone: edgeTone(l), label: edgeText(l) })), [labels, node, edgeText]);

  // hand categories per combo for the current board
  const info = useMemo(() => (ctx ? COMBOS.map((c) => (ctx.board.includes(c.c1) || ctx.board.includes(c.c2) ? null : classify(ctx.board, c.c1, c.c2))) : []), [ctx]);
  const mix = useMemo(() => (d ? mixOf(d) : []), [d]);
  const kinds = useMemo(() => (d && ctx ? postflopBreakdown(d, ctx.board) : []), [d, ctx]);
  const eqBins = useMemo(() => (d ? equityHistogram(d) : null), [d]);
  const evLine = useMemo(() => (d ? evCurve(d) : null), [d]);


  const inFilter = useCallback(
    (h: number) => {
      const inf = info[h];
      if (!inf || !d || d.weight[h] <= 0) return false;
      if (category !== "all" && !matchesCategory(inf, category)) return false;
      if (band !== null && !inEqBand(d.eq[h], band)) return false;
      if (blocker !== null) {
        const [c1, c2] = [COMBOS[h].c1 >> 2, COMBOS[h].c2 >> 2];
        if (12 - c1 !== blocker && 12 - c2 !== blocker) return false;
      }
      return true;
    },
    [info, d, category, blocker, band],
  );

  const gridFilter = useMemo(() => {
    if (category === "all" && blocker === null && band === null) return undefined;
    return (cls: number) => COMBOS_OF_CLASS[cls].some(inFilter);
  }, [category, blocker, band, inFilter]);

  const go = useCallback((id: number) => {
    haptic.tap();
    onNode(id);
    setSelected(null);
  }, [onNode]);


  const note = cardsNote(flop);
  const seatName = (a: number) => (a === 0 ? oopName : ipName);
  const nodeEnded = (code: number) => (code === -1 ? t("pf.end.fold") : code === -3 ? t("pf.end.showdown") : code === -4 ? t("pf.end.allin") : t("pf.end.pruned"));

  if (!ctx) return (
    <div className="space-y-3">
      <Skeleton className="h-16 w-full" />
      <GridSkeleton />
    </div>
  );

  return (
    <>
          {/* board + line */}
          <section className="rounded-card border border-line bg-surface p-3" aria-label={t("pf.board")}>
            <div className="flex items-center justify-between gap-3">
              <BoardCards board={ctx.board} size="tbl" />
              <div className="text-right text-sm">
                <p className="font-extrabold" data-testid="pf-pot">
                  {fmtBB(ctx.pot)} <span className="text-xs font-semibold text-muted">bb</span>
                </p>
                <p className="text-xs text-muted">{t(`pf.street.${node.street}` as Key)}</p>
              </div>
            </div>
            <ol className="no-scrollbar -mx-1 mt-2 flex gap-1.5 overflow-x-auto px-1 pb-0.5" aria-label={t("study.line")}>
              <li>
                <button type="button" onClick={() => go(0)} className="min-h-tap whitespace-nowrap rounded-full border border-line px-3 text-sm font-semibold text-muted">
                  {t("study.root")}
                </button>
              </li>
              {steps.map((s, i) => {
                const isCard = s.node.type === "chance";
                const lab = !isCard ? labelEdge(flop, s.node.id, s.edgeIndex) : null;
                return (
                  <li key={i}>
                    <button
                      type="button"
                      onClick={() => go(flop.nodes[s.node.id].id)}
                      className={`${isCard ? "border border-line bg-surface-2" : "seg"} flex min-h-tap items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-bold ${isCard ? "text-ink" : "text-white"}`}
                      data-k={lab ? edgeTone(lab) : undefined}
                    >
                      {isCard ? <span>{cardText(s.edge.kind)}</span> : <><span>{seatName(s.node.actor)}</span><span className="opacity-90">{edgeText(lab!)}</span></>}
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* next step */}
          {node.riverStart ? (
            <RiverDeal flop={flop} node={node} river={river} go={go} />
          ) : node.type === "chance" ? (
            <section aria-label={t("pf.deal")} className="space-y-2">
              <h2 className="text-sm font-bold text-muted">{t("pf.deal")}</h2>
              <p className="text-xs text-muted">{t(flop.version === 3 ? "pf.dealAll" : "pf.dealHint")}</p>
              <div className="flex flex-wrap gap-2">
                {node.edges.map((e, i) => (
                  <button key={i} type="button" disabled={e.code < 0} data-testid="deal-card" onClick={() => e.code >= 0 && go(e.code)} className="rounded-control border border-line bg-surface p-1.5 disabled:opacity-40" aria-label={cardText(e.kind)}>
                    <PlayingCard card={cardOf(e.kind)} size="tbl" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          {node.type === "chance" && !node.riverStart && <TurnReport flop={flop} chanceId={node.id} seat={seatName} go={go} />}
          {node.riverStart || node.type === "chance" ? null : (
            <section aria-label={t("study.next")} className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <h2 className="text-sm font-bold text-muted" data-testid="pf-actor">
                  {seatName(node.actor)} · {t(node.actor === 0 ? "pf.oop" : "pf.ip")}
                  {ctx.toCall > 0 ? ` · ${t("pf.toCall", { n: fmtBB(ctx.toCall) })}` : ""}
                </h2>
                <span className="text-xs text-muted" data-testid="pf-reach">
                  {t("study.reach")} {(reach * 100).toFixed(reach < 0.01 ? 2 : 1)}%
                </span>
              </div>
              <div className="action-bar gap-2" {...barProps(bar)}>
                {node.edges.map((e, i) => {
                  const can = e.code >= 0;
                  return (
                    <button
                      key={i}
                      type="button"
                      disabled={!can}
                      data-testid={`pf-next-${e.kind}`}
                      style={barItemStyle(bar, i)}
                      onClick={() => can && go(e.code)}
                      className="seg flex min-h-cta flex-col items-center justify-center rounded-card px-1 py-1.5 text-white shadow transition-transform active:scale-[0.97] disabled:opacity-60"
                      data-k={actions[i]?.tone}
                    >
                      <span className="break-keep text-sm font-extrabold">{actions[i]?.label}</span>
                      <span className="text-xs font-semibold opacity-95">{mix[i] !== undefined ? `${(mix[i] * 100).toFixed(1)}%` : "…"}</span>
                      {!can && <span className="text-[0.62rem] opacity-90">{nodeEnded(e.code)}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {node.type === "decision" && sol && d && (
            <>
              <div role="tablist" aria-label={t("study.modeLabel")} className="grid even-cols-4 gap-1 rounded-card bg-surface p-1">
                {MODES.map((md) => (
                  <button key={md} role="tab" type="button" aria-selected={mode === md} onClick={() => setMode(md)} className={`min-h-tap rounded-control text-sm font-bold ${mode === md ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}>
                    {t(`study.mode.${md}` as Key)}
                  </button>
                ))}
              </div>
              <RangeGrid sol={sol} actions={actions} mode={gridMode} selected={selected} onSelect={(c) => { haptic.tap(); setSelected(c); }} filter={gridFilter} showNumbers={settings.labels} ariaLabel={`${seatName(node.actor)}`} />
              <div className="flex items-center justify-between gap-3">
                <ActionLegend actions={actions} />
                <span className="shrink-0 whitespace-nowrap text-xs text-muted" data-testid="pf-exploit">{t("pf.exploit", { n: exploit.toFixed(1) })}</span>
              </div>

              {selected !== null ? <ComboPanel cls={selected} node={node} d={d} actions={actions} board={ctx.board} /> : <p className="rounded-card border border-dashed border-line p-4 text-center text-sm text-muted">{t("study.selectHand")}</p>}
              {extra?.({ node, d, actions, selected, inFilter, board: ctx.board, seat: seatName(node.actor) })}

              <section className="rounded-card border border-line bg-surface p-4" aria-label={t("study.actionMix")}>
                <div className="mb-2 flex items-baseline justify-between">
                  <h3 className="font-bold">
                    <Term id="range">{t("study.rangeWidth")}</Term>
                  </h3>
                  <span className="text-lg font-extrabold" data-testid="pf-combos">
                    {rangeCombos(d).toFixed(0)} {t("common.combos")}
                  </span>
                </div>
                <div className="flex h-4 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={t("study.actionMix")}>
                  {actions.map((a, i) => (
                    <span key={i} className="seg block h-full" data-k={a.tone} style={{ width: `${(mix[i] ?? 0) * 100}%` }} />
                  ))}
                </div>
                <ul className="mt-2 grid gap-2 text-center text-sm" style={{ gridTemplateColumns: `repeat(${actions.length}, minmax(0, 1fr))` }}>
                  {actions.map((a, i) => (
                    <li key={i} className="rounded-control bg-surface-2 py-1.5">
                      <div className="text-xs text-muted">{a.label}</div>
                      <div className="font-extrabold">{((mix[i] ?? 0) * 100).toFixed(1)}%</div>
                    </li>
                  ))}
                </ul>
              </section>

              <StrategyBreakdown rows={kinds} actions={actions} label={(k) => t(`pf.cat.${k}` as Key)} hint={t("bd.hintPost")} />

              <section className="space-y-2" aria-label={t("pf.category")}>
                <h3 className="text-sm font-bold text-muted">{t("pf.category")}</h3>
                <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
                  {CATEGORY_IDS.map((c) => (
                    <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)} className={`min-h-tap whitespace-nowrap rounded-full border px-3 text-sm font-semibold ${category === c ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-muted"}`}>
                      {t(`pf.cat.${c}` as Key)}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  <span className="shrink-0 text-sm text-muted">
                    <Term id="blocker">{t("study.blockers")}</Term>
                  </span>
                  {[0, 1, 2, 3, 4].map((r) => (
                    <button key={r} type="button" aria-pressed={blocker === r} aria-label={"AKQJT"[r]} onClick={() => setBlocker(blocker === r ? null : r)} className={`grid min-h-tap min-w-tap place-items-center rounded-full border text-sm font-bold ${blocker === r ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-muted"}`}>
                      {"AKQJT"[r]}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5" data-testid="eq-bands">
                  <span className="shrink-0 text-sm text-muted">{t("study.eqBand")}</span>
                  {EQ_BANDS.map(([lo, hi], b) => (
                    <button key={b} type="button" aria-pressed={band === b} onClick={() => setBand(band === b ? null : b)} data-testid={`eq-band-${b}`} className={`min-h-tap shrink-0 whitespace-nowrap rounded-full border px-3 text-sm font-semibold tabular-nums ${band === b ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-muted"}`}>
                      {t("study.eqBandRange", { lo: Math.round(lo * 100), hi: Math.round(hi * 100) })}
                    </button>
                  ))}
                </div>
              </section>

              {eqBins && (
                <section className="rounded-card border border-line bg-surface p-4">
                  <h3 className="mb-1 font-bold">{t("study.eqDist")}</h3>
                  <p className="mb-1 text-xs text-muted">{t("study.eqDistHint")}</p>
                  <Histogram bins={eqBins.bins} labels={eqBins.bins.map((_, i) => `${i * 10}`)} label={t("study.eqDist")} />
                  <p className="mt-1 text-sm">
                    {t("study.avgEq")}: <b>{(eqBins.mean * 100).toFixed(1)}%</b>
                  </p>
                </section>
              )}

              {evLine && (
                <section className="rounded-card border border-line bg-surface p-4" data-testid="ev-dist">
                  <h3 className="mb-1 font-bold">{t("study.evDist")}</h3>
                  <p className="mb-1 text-xs text-muted">{t("study.evDistHint")}</p>
                  <CurveChart values={evLine.values} lo={evLine.lo} hi={evLine.hi} fmt={(v) => fmtBB(v, 2)} xLabels={["0%", "100%"]} label={t("study.evDist")} />
                  <p className="mt-1 text-sm">
                    {t("study.avgEq")}: <b data-testid="ev-mean">{fmtBB(evLine.mean, 2)}bb</b>
                  </p>
                </section>
              )}
            </>
          )}
      {river?.last && node.street === 2 && <RiverStatus last={river.last} />}
      {flop.version === 3 && node.street === 2 && <ApproxNote testId="river-approx">{t("pf.riverApprox", { n: RIVER_ITERATIONS.toLocaleString() })}</ApproxNote>}
      {note && <ApproxNote>{t(note)}</ApproxNote>}
    </>
  );
}

/** how the river on screen was opened: solved now, or kept from before */
function RiverStatus({ last }: { last: NonNullable<RiverControls["last"]> }) {
  const { t } = useSettings();
  return (
    <p className="text-xs text-muted" data-testid="river-status" data-source={last.source} data-computed={last.computed} data-ms={Math.round(last.ms)} data-solve-ms={Math.round(last.solveMs ?? 0)} role="status">
      {last.source === "solved" ? t("pf.riverSolved", { s: (last.ms / 1000).toFixed(1) }) : t("pf.riverCached")}
    </p>
  );
}

/** a v3 river start: every live card; a river not solved yet is solved on the device when its card is picked */
function RiverDeal({ flop, node, river, go }: { flop: PfFlop; node: PfNode; river?: RiverControls; go: (id: number) => void }) {
  const { t } = useSettings();
  const cards = useMemo(() => riverCards(flop, node.id), [flop, node.id]);
  const busy = river?.busy && river.busy.node === node.id ? river.busy : null;
  const pct = busy ? Math.round((100 * busy.done) / Math.max(1, busy.total)) : 0;
  const onShow = river?.onShow;
  useEffect(() => onShow?.(), [onShow]);
  return (
    <section aria-label={t("pf.deal")} className="space-y-2" data-testid="river-deal" aria-busy={!!busy}>
      <h2 className="text-sm font-bold text-muted">{t("pf.deal")}</h2>
      <p className="text-xs text-muted">{t("pf.dealRiver")}</p>
      {busy && (
        <div className="space-y-1" role="status" data-testid="river-busy">
          <p className="text-sm font-semibold">{t("pf.riverSolving", { n: pct })}</p>
          <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t("pf.riverSolving", { n: pct })}>
            <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
      {river?.error && !busy && (
        <p role="alert" className="text-sm text-accent-text" data-testid="river-error">
          {t("pf.riverError")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {cards.map((c) => {
          const solved = node.edges.find((e) => e.kind === c && e.code >= 0);
          return (
            <button
              key={c}
              type="button"
              disabled={!!busy || (!solved && !river)}
              data-testid="deal-card"
              data-card={cardText(c)}
              onClick={() => (solved ? go(solved.code) : river?.onDeal(node.id, c))}
              className={`rounded-control border bg-surface p-1.5 disabled:opacity-40 ${busy?.card === c ? "border-accent" : "border-line"}`}
              aria-label={cardText(c)}
            >
              <PlayingCard card={cardOf(c)} size="tbl" />
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** per-suit breakdown of the selected chart cell */
export function ComboPanel({ cls, node, d, actions, board }: { cls: number; node: PfNode; d: DenseNode; actions: GridAction[]; board: number[] }) {
  const { t } = useSettings();
  const list = COMBOS_OF_CLASS[cls].filter((h) => !board.includes(COMBOS[h].c1) && !board.includes(COMBOS[h].c2));
  const present = list.filter((h) => d.weight[h] > 0);
  // the combo whose EVs are compared (REFACTOR_PLAN 5-4): the one tapped, else the first in the range
  const [pick, setPick] = useState<number | null>(null);
  const shown = pick !== null && present.includes(pick) ? pick : (present[0] ?? null);
  const first = present[0] ?? list[0];
  const inf = first !== undefined ? classify(board, COMBOS[first].c1, COMBOS[first].c2) : null;
  return (
    <section aria-label={t("study.hand")} className="rounded-card border border-line bg-surface p-4" data-testid="pf-hand-panel">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-2xl font-extrabold">{classInfo(cls).name}</h3>
        <span className="text-sm text-muted">
          {present.length}/{list.length} {t("common.combos")}
        </span>
      </div>
      {inf && (
        <p className="mb-2 text-sm text-muted">
          {t(`pf.made.${inf.made}` as Key)}
          {inf.flushDraw ? ` · ${t("pf.draw.fd")}` : ""}
          {inf.oesd ? ` · ${t("pf.draw.oesd")}` : inf.gutshot ? ` · ${t("pf.draw.gs")}` : ""}
        </p>
      )}
      <p className="mb-2 text-xs text-muted">{t("pf.comboHint")}</p>
      {/* narrow columns (short heads, the EV under the frequency), so that a phone shows the four actions of a bet */}
      <TableBox className="-mx-2 px-0.5">
        <table className="w-full whitespace-nowrap text-sm">
          <thead>
            <tr className="align-bottom text-xs text-muted [&>th]:pb-1 [&>th]:font-semibold">
              <th className="text-left" scope="col">
                {t("pf.combos")}
              </th>
              <th className="pl-1 text-right" scope="col" aria-label={t("study.weight")}>
                {t("pf.col.weight")}
              </th>
              {actions.map((a, i) => (
                <th key={i} className="whitespace-normal break-keep pl-1 text-right" scope="col">
                  {a.label}
                </th>
              ))}
              <th className="pl-1 text-right" scope="col" aria-label={t("study.equity")}>
                {t("pf.col.equity")}
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((h) => {
              const [c1, c2] = comboCards(h);
              const w = d.weight[h];
              return (
                <tr key={h} className={w > 0 ? "" : "opacity-45"} data-combo={h}>
                  <th scope="row" className="py-1">
                    {w > 0 ? (
                      <button type="button" aria-pressed={shown === h} onClick={() => setPick(h)} className={`inline-flex min-h-tap items-center gap-0.5 rounded-control px-1 ${shown === h ? "ring-2 ring-accent" : ""}`}>
                        <PlayingCard card={c1} size="sm" />
                        <PlayingCard card={c2} size="sm" />
                      </button>
                    ) : (
                      <span className="inline-flex gap-0.5 px-1">
                        <PlayingCard card={c1} size="sm" />
                        <PlayingCard card={c2} size="sm" />
                      </span>
                    )}
                  </th>
                  <td className="pl-1 text-right tabular-nums">{Math.round(w * 100)}</td>
                  {actions.map((_, a) => (
                    <td key={a} className="pl-1 text-right tabular-nums">
                      <b>{w > 0 ? Math.round(d.freq[a * NC + h] * 100) : "–"}</b>
                      {w > 0 && <span className="block text-xs text-muted">{d.ev[a * NC + h].toFixed(1)}</span>}
                    </td>
                  ))}
                  <td className="pl-1 text-right tabular-nums">{w > 0 ? (d.eq[h] * 100).toFixed(0) : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableBox>
      {shown !== null && node.type === "decision" && node.data && (
        <>
          <EvCompare stats={comboStats(node, shown)} actions={actions} title={t("evc.titleCombo", { combo: cardText(COMBOS[shown].c1) + cardText(COMBOS[shown].c2) })} />
          {present.length > 1 && <p className="mt-1 text-xs text-muted">{t("evc.pickCombo")}</p>}
        </>
      )}
    </section>
  );
}
