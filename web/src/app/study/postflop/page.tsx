"use client";
import Link from "next/link";
import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import { GridSkeleton, Skeleton } from "@/components/Skeleton";
import { SaveButton } from "@/components/SaveButton";
import { ShareButton } from "@/components/ShareButton";
import { StudyTabs } from "@/components/StudyTabs";
import { useScrollRow } from "@/components/useScrollRow";
import { BoardKindSelect } from "@/components/postflop/BoardKindSelect";
import { PostflopViewer } from "@/components/postflop/PostflopViewer";
import { ScenarioPicker } from "@/components/postflop/ScenarioPicker";
import type { RiverControls } from "@/components/postflop/PostflopViewer";
import { flopsMatching } from "@/lib/postflop/boardFilter";
import type { BoardFilter } from "@/lib/postflop/boardFilter";
import { decodeFlop, PfFlop } from "@/lib/postflop/decode";
import { loadFlop, PF_INDEX } from "@/lib/postflop/loader";
import { openLine } from "@/lib/postflop/river";
import { riverLayer } from "@/lib/postflop/riverSolver";
import { fmtBB } from "@/lib/solution/tree";
import { parsePostflopHash, postflopHash, postflopLink, postflopTarget, postflopTargetFlop, solvePracticeLink } from "@/lib/study/links";
import { currentPostflopNode, flopRootPos, postflopPos } from "@/lib/practice/position";
import { parseBoard } from "@/lib/postflop/combos";
import { useSettings } from "@/lib/settings";
import { getRepo } from "@/lib/storage/idb";
import type { SavedSolve } from "@/lib/storage/types";

/** a solve made on the Solve screen, opened by #solve=<id> (at a position of it with &p=<flop>@<line>, e.g. from the mistake notebook) */
function SavedView({ id, pos }: { id: string; pos: string | null }) {
  const { t } = useSettings();
  const [saved, setSaved] = useState<SavedSolve | null | undefined>(undefined);
  const [flop, setFlop] = useState<PfFlop | null>(null);
  const [nodeId, setNodeId] = useState(0);
  useEffect(() => {
    getRepo()
      .getSolve(id)
      .then((s) => {
        setSaved(s ?? null);
        if (!s) return;
        const f = decodeFlop(s.bytes);
        setFlop(f);
        // a position the solve does not have opens its root
        if (pos) setNodeId(currentPostflopNode(f, { pos }) ?? 0);
      })
      .catch(() => setSaved(null));
  }, [id, pos]);
  if (saved === undefined) return <GridSkeleton />;
  if (saved === null || !flop)
    return (
      <p role="alert" className="rounded-card border border-line bg-surface p-4 text-sm">
        {t("pf.missing")}
      </p>
    );
  return (
    <>
      <section className="rounded-card border border-line bg-surface p-3" aria-label={t("solve.mine")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-extrabold" data-testid="saved-title">
              {saved.title}
            </h2>
            <p className="text-xs text-muted">
              {saved.oopName} {t("pf.oop")} · {saved.ipName} {t("pf.ip")} · {t("pf.pot", { pot: fmtBB(flop.pot), stack: fmtBB(flop.stack) })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href={solvePracticeLink(saved.id)} data-testid="saved-practice" className="min-h-tap rounded-full bg-accent px-3.5 py-2 text-sm font-bold text-accent-ink">
              {t("solve.practice")}
            </Link>
            <Link href={`/solve/#from=${saved.id}`} className="min-h-tap rounded-full border border-accent px-3.5 py-2 text-sm font-bold text-accent-text">
              {t("solve.reload")}
            </Link>
          </div>
        </div>
      </section>
      <PostflopViewer flop={flop} oopName={saved.oopName} ipName={saved.ipName} exploit={saved.exploit} nodeId={nodeId} onNode={setNodeId} />
    </>
  );
}

const SUIT_GLYPH = { s: "♠", h: "♥", d: "♦", c: "♣" } as const;
const SUIT_NAME = { s: "spades", h: "hearts", d: "diamonds", c: "clubs" } as const;

function PostflopStudy() {
  // the scenario / flop lists are in the build (PF_INDEX), so the default view is static HTML.
  // (No preload of the flop file: 270 KB would compete with the app's scripts, and the worker fetches it itself.)
  const { t, settings } = useSettings();
  const index = PF_INDEX;
  const [error, setError] = useState<string | null>(null);
  const [scenario, setScenario] = useState<string>(PF_INDEX.scenarios[0]?.id ?? "");
  const [flopIdx, setFlopIdx] = useState(0);
  /** the kind of board the row of flops shows (null: every flop); the chosen flop is always one of them */
  const [kind, setKind] = useState<BoardFilter | null>(null);
  const shownFlops = flopsMatching(PF_INDEX.flops, kind);
  /** the last flop that finished loading, with the request it answers */
  const [loaded, setLoaded] = useState<{ key: string; flop: PfFlop } | null>(null);
  const flopKey = `${scenario}#${flopIdx}`;
  const flop = loaded?.key === flopKey ? loaded.flop : null;
  const [nodeId, setNodeId] = useState(0);
  const [solveId, setSolveId] = useState<string | null | undefined>(undefined);
  /** the position of a saved solve's address (#solve=…&p=…) */
  const [solvePos, setSolvePos] = useState<string | null>(null);
  /** the line of a deep link (the part of `p=` after the flop): looked up once its flop has loaded; null = nothing to look up */
  const [wantLine, setWantLine] = useState<string | null>(null);
  /** a v3 flop's river solved on this device (lib/postflop/river.ts): the one being solved, how the last one opened */
  const [riverBusy, setRiverBusy] = useState<RiverControls["busy"]>(null);
  const [riverLast, setRiverLast] = useState<RiverControls["last"]>(null);
  const [riverError, setRiverError] = useState(false);

  useEffect(() => {
    const want = parsePostflopHash(location.hash);
    // the deep link (#solve=… or #s=…&p=<flop>@<line>, lib/study/links.ts) is only known in the browser, after hydration
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the URL hash
    setSolveId(want.solve);
    if (want.solve) return setSolvePos(want.pos);
    if (want.scenario && PF_INDEX.scenarios.some((x) => x.id === want.scenario)) setScenario(want.scenario);
    // the flop is found by its board, the node by its line once the flop is here; what today's data does not have opens the root
    const target = postflopTargetFlop(PF_INDEX.flops, want);
    if (!target) return;
    setFlopIdx(target.flopIndex);
    setWantLine(target.line);
    if (target.number !== null) setNodeId(target.number);
  }, []);

  // a flop chosen by a link or a saved position (or cut off by the edge) is brought into view
  const flopRow = useScrollRow<HTMLDivElement>(`${flopIdx} of ${shownFlops.length}`);

  const haveFlop = loaded?.key === flopKey;
  useEffect(() => {
    if (!scenario || haveFlop) return;
    let alive = true;
    loadFlop(scenario, flopIdx)
      .then(async (f) => {
        // a line through a river of a v3 flop: that river is opened (solved, or read from the cache) first
        const deep = wantLine !== null && f.version === 3 ? await openLine(riverLayer(), f, wantLine).catch(() => null) : null;
        if (!alive) return;
        startTransition(() => {
          setLoaded({ key: flopKey, flop: deep?.flop ?? f });
          if (wantLine !== null) setNodeId(deep && deep.node !== null ? deep.node : postflopTarget(f, wantLine));
          setWantLine(null);
        });
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [scenario, flopIdx, flopKey, haveFlop, wantLine]);

  // deep link in the URL once the user moves; the default view writes nothing right after load (Next mirrors
  // history.replaceState into its router state, which could cancel a navigation the user has already started)
  // the position being shown, as `<flop>@<line>`: what the address bar and a saved position hold (never the flop's
  // index or the node number). The line needs the loaded flop; the root of a flop is known from the index alone, so
  // choosing a flop puts it into the address at once (a write that came later, when the file has loaded, could
  // cancel a navigation the user has started in between). null while a deep link's line is still to be looked up.
  const board = index.flops[flopIdx];
  const pos = flop ? (flop.nodes[nodeId] ? postflopPos(flop, nodeId) : null) : nodeId === 0 && wantLine === null && board ? flopRootPos(parseBoard(board)) : null;
  const firstView = useRef(true);
  useEffect(() => {
    // a saved solve (#solve=…) keeps its address
    if (!scenario || pos === null || /(^|[#&])solve=/.test(location.hash)) return;
    const first = firstView.current;
    firstView.current = false;
    const want = postflopHash(scenario, pos);
    if (location.hash === want || (first && !location.hash)) return;
    try {
      history.replaceState(null, "", `${location.pathname}${want}`);
    } catch {
      /* ignore */
    }
  }, [scenario, pos]);

  const sc = index?.scenarios.find((s) => s.id === scenario);

  const warmRiver = useCallback(() => riverLayer().warm(), []);
  // a card picked at a river start of a v3 flop: its river is solved on this device (or read from the cache) and grafted
  const onDeal = (node: number, card: number) => {
    if (!flop || riverBusy) return;
    const layer = riverLayer();
    const key = flopKey;
    setRiverError(false);
    setRiverBusy({ node, card, done: 0, total: layer.iterations });
    layer
      .open(flop, node, card, (done, total) => setRiverBusy({ node, card, done, total }))
      .then((o) => {
        setLoaded((cur) => (cur?.key === key ? { key, flop: o.flop } : cur));
        setNodeId(o.root);
        setRiverLast({ source: o.source, ms: o.ms, solveMs: o.solveMs, computed: layer.computed });
      })
      .catch(() => setRiverError(true))
      .finally(() => setRiverBusy(null));
  };
  const river: RiverControls | undefined = flop?.version === 3 ? { onDeal, onShow: warmRiver, busy: riverBusy, last: riverLast, error: riverError } : undefined;

  const header = (
    <>
      <header>
        <h1 className="text-2xl font-extrabold">{t("study.title")}</h1>
        <p className="text-sm text-muted">{t("study.subtitle")}</p>
      </header>
      <StudyTabs />
    </>
  );

  if (solveId)
    return (
      <div className="space-y-4">
        {header}
        <SavedView id={solveId} pos={solvePos} />
      </div>
    );

  if (error)
    return (
      <div className="space-y-4">
        {header}
        <p role="alert" className="rounded-card border border-line bg-surface p-4 text-sm">
          {t("pf.missing")} {error}
        </p>
      </div>
    );
  // the page frame is in the static HTML; only the data part waits
  if (!sc)
    return (
      <div className="space-y-4">
        {header}
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
          <GridSkeleton />
        </div>
      </div>
    );

  return (
    <div className="space-y-4">
      {header}

      {/* scenario + flop */}
      <section className="space-y-2" aria-label={t("pf.scenario")}>
        <ScenarioPicker
          scenarios={index.scenarios}
          value={scenario}
          testid="scenario"
          onChange={(id) => {
            setScenario(id);
            setNodeId(0);
          }}
        />
        <label className="flex items-center gap-3">
          <span className="shrink-0 text-xs font-bold text-muted">{t("practice.boardKind")}</span>
          <BoardKindSelect
            flops={index.flops}
            value={kind}
            testid="study-board"
            className="min-w-0 flex-1"
            onChange={(k) => {
              setKind(k);
              const flops = flopsMatching(index.flops, k);
              if (flops.includes(flopIdx)) return;
              setFlopIdx(flops[0]);
              setNodeId(0);
            }}
          />
        </label>
        <div ref={flopRow} className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="listbox" aria-label={t("pf.flop")}>
          {shownFlops.map((i) => {
            const f = index.flops[i];
            const cards = f.split(" ");
            return (
              <button
                key={f}
                type="button"
                role="option"
                aria-selected={i === flopIdx}
                data-testid={`flop-${i}`}
                onClick={() => {
                  setFlopIdx(i);
                  setNodeId(0);
                }}
                data-deck={settings.deck4 ? "4" : "2"}
                className={`card relative flex min-h-tap shrink-0 items-center gap-1.5 rounded-control border-2 bg-white px-3 text-base font-extrabold leading-none ${i === flopIdx ? "border-accent" : "border-transparent"}`}
              >
                {/* compact board chips: 21 boards of full card faces made the static HTML slow to lay out */}
                {cards.map((c, k) => (
                  <span key={c} data-suit={c[1]}>
                    {c[0] === "T" ? "10" : c[0]}
                    <span aria-hidden>{SUIT_GLYPH[c[1] as keyof typeof SUIT_GLYPH]}</span>
                    <span className="sr-only">
                      {" "}
                      of {SUIT_NAME[c[1] as keyof typeof SUIT_NAME]}
                      {k < 2 ? ", " : ""}
                    </span>
                  </span>
                ))}
              </button>
            );
          })}
        </div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <Link href={`/practice/#mode=postSpot&scenario=${scenario}&flop=${flopIdx}`} data-testid="practice-this-flop" className="inline-flex min-h-tap items-center rounded-full border border-accent px-4 text-sm font-bold text-accent-text">
            {t("pf.practice")}
          </Link>
          {pos !== null && <SaveButton href={postflopLink(scenario, pos)} title={`${sc.title} · ${index.flops[flopIdx]}`} />}
          {pos !== null && <ShareButton href={postflopLink(scenario, pos)} title={`${sc.title} · ${index.flops[flopIdx]}`} />}
          <span>
          {sc.oop} {t("pf.oop")} {sc.oopPct.toFixed(0)}% · {sc.ip} {t("pf.ip")} {sc.ipPct.toFixed(0)}% · {t("pf.pot", { pot: fmtBB(sc.pot), stack: fmtBB(sc.stack) })}
          </span>
        </p>
      </section>


      {flop ? (
        <PostflopViewer key={`${scenario}/${flopIdx}`} flop={flop} oopName={sc.oop} ipName={sc.ip} exploit={index.stats[`${scenario}/${flopIdx}`]?.exploit ?? 0} nodeId={nodeId} onNode={setNodeId} river={river} />
      ) : (
        <div className="space-y-3">
          <Skeleton className="h-16 w-full" />
          <GridSkeleton />
        </div>
      )}
    </div>
  );
}

export default function PostflopStudyPage() {
  return <PostflopStudy />;
}
