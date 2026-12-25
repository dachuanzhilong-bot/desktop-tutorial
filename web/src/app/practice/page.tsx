"use client";
import { MotionConfig } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import { useImmersive } from "@/components/ShellContext";
import { SolutionGate } from "@/components/SolutionGate";
import { Session } from "@/components/practice/Session";
import { MultiSession } from "@/components/practice/MultiSession";
import { Setup } from "@/components/practice/Setup";
import type { PracticeSet, StartConfig } from "@/components/practice/types";
import { PostSession } from "@/components/postflop/PostSession";
import { resolveItems } from "@/lib/practice/review";
import { DEFAULT_FILTER } from "@/lib/practice/sampler";
import type { PracticeFilter } from "@/lib/practice/sampler";
import { getRepo } from "@/lib/storage/idb";
import type { SavedSolve } from "@/lib/storage/types";
import { solveSource } from "@/lib/postflop/solveSource";
import type { PresetPre } from "@/lib/storage/presets";
import { DEFAULT_PLAYERS, gameOf, solutionEntry, tableOf, tablesFor } from "@/lib/solution/catalog";
import type { Game } from "@/lib/solution/catalog";
import type { PracticeConfig } from "@/components/practice/types";
import { useSolutionStore } from "@/lib/solution/context";
import type { SolutionStore } from "@/lib/solution/loader";
import { SPOT_TYPES, SpotType } from "@/lib/solution/types";

/**
 * `/practice/#seat=3&spot=vs3bet` pre-fills the conditions (used by the weak-spot shortcuts). A seat is a seat number of
 * the 6-seat table unless `t=` names another shipped table (REFACTOR_PLAN 3-6): such a link switches to that table.
 */
interface Preset {
  /** `#set=<id>`: a question list prepared by Analyze */
  set?: string;
  filter: Partial<PracticeFilter>;
  /** the table the seat is of, and its game */
  table?: { players: number; game: Game };
  mode?: "spot" | "hand" | "postSpot" | "post";
  scenario?: string;
  flop?: number;
  /** `#solve=<id>`: ask from a solve saved on the Solve screen (REFACTOR_PLAN 5-10) */
  solve?: string;
}

const NO_PRESET: Preset = { filter: {} };
const presetKey = (p: Preset) => `${p.mode ?? ""}|${p.scenario ?? ""}|${p.flop ?? ""}|${p.solve ?? ""}|${JSON.stringify(p.filter)}`;

function parseHash(): Preset {
  const p = new URLSearchParams(location.hash.replace(/^#/, ""));
  const out: Partial<PracticeFilter> = {};
  const t = Number(p.get("t"));
  const game = gameOf(p.get("g"));
  const table = tablesFor(game).includes(t) ? t : tableOf(DEFAULT_PLAYERS, game);
  const seat = p.get("seat");
  if (seat !== null && /^\d$/.test(seat) && Number(seat) < table) out.seats = [Number(seat)];
  const spot = p.get("spot");
  if (spot && (SPOT_TYPES as string[]).includes(spot)) out.spots = [spot as SpotType];
  const mode = p.get("mode");
  const flop = p.get("flop");
  return {
    set: p.get("set") ?? undefined,
    filter: out,
    table: out.seats ? { players: table, game } : undefined,
    mode: mode && ["spot", "hand", "postSpot", "post"].includes(mode) ? (mode as Preset["mode"]) : undefined,
    scenario: p.get("scenario") ?? undefined,
    flop: flop !== null && /^\d+$/.test(flop) ? Number(flop) : undefined,
    solve: p.get("solve") || undefined,
  };
}

/** waits until the solution of a question list or a saved setup is loaded (switching the stack depth if needed), then starts it */
function SetStarter({ store, pending, onStart }: { store: SolutionStore; pending: { solution: string }; onStart: () => void }) {
  useEffect(() => {
    if (store.manifest.id === pending.solution) onStart();
  }, [store, pending, onStart]);
  return <div className="h-40 animate-pulse rounded-card bg-surface" aria-busy="true" />;
}

export default function PracticePage() {
  const [config, setConfig] = useState<StartConfig | null>(null);
  const [run, setRun] = useState(0);
  const [initial, setInitial] = useState<Preset | null>(null);
  const [pending, setPending] = useState<PracticeSet | null>(null);
  /** the saved solve of a `#solve=` preset, once read */
  const [solve, setSolve] = useState<SavedSolve | null>(null);
  const source = useMemo(() => (solve ? solveSource(solve) : undefined), [solve]);
  /** a saved preflop setup waiting for the solution it was saved with */
  const [pendingPreset, setPendingPreset] = useState<{ solution: string; config: PracticeConfig } | null>(null);
  const { setSolution, setTable, chosen } = useSolutionStore();
  // (while the solution of a pre-flop drill is loading, or cannot be loaded, the menu stays)
  useImmersive(config !== null && (config.type === "post" || chosen !== null));
  useEffect(() => {
    // the URL hash (presets, question lists from Analyze) is only known in the browser, after hydration
    const preset = parseHash();
    if (preset.solve) {
      // a saved solve: the setup opens on post-flop practice from it; a solve that is not there any more is left out
      getRepo()
        .getSolve(preset.solve)
        .then((s) => {
          setSolve(s ?? null);
          setInitial(s ? { ...preset, mode: preset.mode === "post" ? "post" : "postSpot" } : { ...preset, solve: undefined });
        })
        .catch(() => setInitial({ ...preset, solve: undefined }));
      return;
    }
    if (!preset.set) {
      // a seat of another table than the one selected: that table first (its seats are the ones shown)
      if (preset.table !== undefined) setTable(preset.table.players, preset.table.game);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the URL hash
      return setInitial(preset);
    }
    // a question list from Analyze: start right away
    getRepo()
      .getMeta<PracticeSet>(`practiceSet:${preset.set}`)
      .then((s) => {
        if (s?.items.length) {
          setSolution(s.solution);
          setPending(s);
        } else setInitial({ ...preset, set: undefined });
      })
      .catch(() => setInitial({ ...preset, set: undefined }));
  }, [setSolution, setTable]);

  // the setup screen needs no solution data: it is part of the static HTML and painted at once.
  // A preset from the URL (read after hydration) remounts it with those values.
  const shown = initial ?? NO_PRESET;
  // a saved preflop setup first switches to the solution it was saved with (when it still exists); post-flop ones start from Setup
  const startPreset = (name: string, solution: string | null, config: PresetPre) => {
    // the setup's name is shown above the questions
    const pre: PracticeConfig = { ...config, title: name };
    if (!solution || !solutionEntry(solution)) return setConfig({ type: "pre", config: pre });
    setSolution(solution);
    setPendingPreset({ solution, config: pre });
  };
  if (!config && !pending && !pendingPreset && !shown.set)
    return <Setup key={presetKey(shown)} initial={shown.filter} initialMode={shown.mode} initialScenario={shown.scenario} initialFlop={shown.flop} solve={shown.solve && solve?.id === shown.solve ? solve : null} onStart={(c) => setConfig(c)} onReview={(s) => { setSolution(s.solution); setPending(s); }} onPreset={startPreset} />;

  // every practice animation follows the OS "reduce motion" setting
  if (config?.type === "post")
    return (
      <MotionConfig reducedMotion="user">
        <PostSession
          key={run}
          config={config.config}
          repo={getRepo()}
          source={source && config.config.scenario === source.scenario.id ? source : undefined}
          onExit={() => {
            setConfig(null);
            setRun((r) => r + 1);
          }}
        />
      </MotionConfig>
    );

  return (
    <MotionConfig reducedMotion="user">
    {/* the drill keeps the solution it begins with: a table chosen just before "start" is waited for */}
    <SolutionGate grid={false} chosen>
      {(store) =>
        config?.type === "pre" && (config.tables ?? 1) > 1 ? (
          <MultiSession
            key={run}
            store={store}
            repo={getRepo()}
            config={config.config}
            tables={config.tables ?? 1}
            onExit={() => {
              setConfig(null);
              setRun((r) => r + 1);
            }}
          />
        ) : config?.type === "pre" ? (
          <Session
            key={run}
            store={store}
            repo={getRepo()}
            config={config.config}
            onPostflop={store.manifest.stack === 100 ? (c) => {
              setConfig({ type: "post", config: c });
              setRun((r) => r + 1);
            } : undefined}
            onExit={() => {
              setConfig(null);
              setRun((r) => r + 1);
            }}
          />
        ) : pending ? (
          <SetStarter
            store={store}
            pending={pending}
            onStart={() => {
              // each question gets the node its position key has in the loaded data
              const fixed = resolveItems(store.manifest, pending.items);
              // nothing left to ask (today's data has none of the positions): back to the setup screen
              if (fixed.length) setConfig({ type: "pre", config: { mode: "spot", filter: { ...DEFAULT_FILTER }, rng: false, timer: 0, fixed, title: pending.title } });
              else setInitial(NO_PRESET);
              setPending(null);
            }}
          />
        ) : pendingPreset ? (
          <SetStarter
            store={store}
            pending={pendingPreset}
            onStart={() => {
              setConfig({ type: "pre", config: pendingPreset.config });
              setPendingPreset(null);
            }}
          />
        ) : null
      }
    </SolutionGate>
    </MotionConfig>
  );
}
