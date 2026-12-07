"use client";
import { useEffect, useMemo, useState } from "react";
import { DepthPicker } from "@/components/DepthPicker";
import { IconDice, IconTimer } from "@/components/icons";
import { DEFAULT_FILTER, PracticeFilter } from "@/lib/practice/sampler";
import { HAND_FILTERS, HandFilterId } from "@/lib/poker/hands";
import { ReviewCard } from "@/components/practice/ReviewCard";
import { ScenarioPicker } from "@/components/postflop/ScenarioPicker";
import { useSettings } from "@/lib/settings";
import { ApproxNote } from "@/components/ApproxNote";
import { solutionEntry, solutionIdWithRake } from "@/lib/solution/catalog";
import { useSolutionStore } from "@/lib/solution/context";
import { seatNames } from "@/lib/solution/seats";
import { SEATS } from "@/lib/solution/tree";
import { SPOT_TYPES, SpotType } from "@/lib/solution/types";
import type { Key } from "@/lib/i18n/ja";
import type { PfScenario } from "@/lib/postflop/loader";
import { loadIndex } from "@/lib/postflop/loader";
import { PlayingCard } from "@/components/PlayingCard";
import { cardOf } from "@/lib/postflop/combos";
import { solveScenario } from "@/lib/practice/position";
import type { SavedSolve } from "@/lib/storage/types";
import type { PracticeSet, StartConfig } from "./types";

const TIMERS = [0, 5, 10, 20];

function Chip({ on, children, onClick, testid }: { on: boolean; children: React.ReactNode; onClick: () => void; testid?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      data-testid={testid}
      onClick={onClick}
      className={`min-h-tap whitespace-nowrap rounded-full border px-3.5 text-sm font-semibold transition-colors ${on ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-muted hover:text-ink"}`}
    >
      {children}
    </button>
  );
}

function Toggle({ label, desc, on, onChange, icon, testid }: { label: string; desc?: string; on: boolean; onChange: (v: boolean) => void; icon?: React.ReactNode; testid?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      data-testid={testid}
      onClick={() => onChange(!on)}
      className="flex w-full items-center gap-3 rounded-card border border-line bg-surface p-3.5 text-left"
    >
      <span className="text-muted">{icon}</span>
      <span className="flex-1">
        <span className="block font-bold">{label}</span>
        {desc && <span className="block text-xs text-muted">{desc}</span>}
      </span>
      <span aria-hidden className={`relative h-7 w-12 rounded-full transition-colors ${on ? "bg-accent" : "bg-surface-2"}`}>
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-6" : "left-1"}`} />
      </span>
    </button>
  );
}

export function Setup({
  onStart,
  onReview,
  initial,
  initialMode,
  initialScenario,
  initialFlop,
  solve,
}: {
  onStart: (c: StartConfig) => void;
  /** starts a prepared question list (a round of reviews) */
  onReview: (s: PracticeSet) => void;
  initial?: Partial<PracticeFilter>;
  initialMode?: "spot" | "hand" | "postSpot" | "post";
  initialScenario?: string;
  initialFlop?: number;
  /** a solve saved on the Solve screen to ask from (REFACTOR_PLAN 5-10, docs/17 G12); the ✕ goes back to the shipped scenarios */
  solve?: Pick<SavedSolve, "id" | "title" | "board" | "exploit"> | null;
}) {
  const { t } = useSettings();
  const { depth, rake } = useSolutionStore();
  // the seats of the selected solution's table (its number of players is in the catalog, no manifest needed)
  const seats = useMemo(() => seatNames(solutionEntry(solutionIdWithRake(depth, rake))?.players ?? SEATS.length), [depth, rake]);
  const [mode, setMode] = useState<"spot" | "hand" | "postSpot" | "post">(initialMode ?? "spot");
  const [flopFixed, setFlopFixed] = useState<number | null>(initialFlop ?? null);
  const [flopNames, setFlopNames] = useState<string[]>([]);
  const [scenarios, setScenarios] = useState<PfScenario[]>([]);
  const [scenario, setScenario] = useState("");
  const [hero, setHero] = useState<0 | 1 | null>(null);
  const [streets, setStreets] = useState<number[]>([0, 1, 2]);
  const isPost = mode === "postSpot" || mode === "post";
  const [filter, setFilter] = useState<PracticeFilter>({ ...DEFAULT_FILTER, ...initial });
  const [rng, setRng] = useState(false);
  const [timer, setTimer] = useState(0);
  const [fromSolve, setFromSolve] = useState(!!solve);
  const mine = fromSolve && solve ? solve : null;
  // a saved solve starts on the street of its board (a river solve has river decisions only)
  const streetChoices = mine ? [0, 1, 2].filter((s) => s >= mine.board.length - 3) : [0, 1, 2];
  const askStreets = streets.filter((s) => streetChoices.includes(s));

  useEffect(() => {
    loadIndex()
      .then((ix) => {
        setScenarios(ix.scenarios);
        setFlopNames(ix.flops);
        setScenario(initialScenario && ix.scenarios.some((x) => x.id === initialScenario) ? initialScenario : ix.scenarios[0]?.id ?? "");
      })
      .catch(() => {});
  }, [initialScenario]);

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const spotsLabel = useMemo(() => (filter.spots.length ? "" : t("common.any")), [filter.spots, t]);

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-extrabold">{t("practice.title")}</h1>
        <p className="text-sm text-muted">{t("practice.subtitle")}</p>
      </header>

      <ReviewCard onStartSet={onReview} />

      <section aria-label={t("practice.mode")} className="grid grid-cols-2 gap-2.5">
        {/* all four are always laid out (no jump when the postflop index arrives); postflop modes wait for their data */}
        {(["spot", "hand", "postSpot", "post"] as const).map((m) => (
          <button
            key={m}
            type="button"
            disabled={m.startsWith("post") && scenarios.length === 0 && !mine}
            aria-pressed={mode === m}
            data-testid={`mode-${m}`}
            onClick={() => setMode(m)}
            className={`rounded-card border p-3.5 text-left transition-colors disabled:opacity-60 ${mode === m ? "border-accent bg-accent/15" : "border-line bg-surface"}`}
          >
            <span className="block font-extrabold">{t(`practice.mode.${m}` as Key)}</span>
            <span className="mt-0.5 block text-xs text-muted">{t(`practice.mode.${m}Desc` as Key)}</span>
          </button>
        ))}
      </section>

      {isPost && (
        <section className="space-y-3" aria-label={t("practice.conditions")}>
          <h2 className="text-sm font-bold text-muted">{t("practice.conditions")}</h2>
          {mine ? (
            <div className="flex items-center justify-between gap-2 rounded-control border border-accent/60 bg-accent/10 px-3 py-2 text-sm" data-testid="practice-solve">
              <div className="min-w-0">
                <p className="text-xs text-muted">{t("practice.fromSolve")}</p>
                <span className="mt-1 flex gap-0.5">
                  {mine.board.map((c) => (
                    <PlayingCard key={c} card={cardOf(c)} size="sm" />
                  ))}
                </span>
                <p className="mt-1 truncate font-bold">{mine.title}</p>
              </div>
              <button type="button" onClick={() => setFromSolve(false)} aria-label={t("common.reset")} data-testid="practice-solve-clear" className="grid h-tap w-tap shrink-0 place-items-center rounded-full border border-line text-muted">
                ✕
              </button>
            </div>
          ) : (
            <div>
              <p className="mb-1.5 text-sm font-semibold">{t("practice.scenario")}</p>
              <ScenarioPicker scenarios={scenarios} value={scenario} testid="pscenario" onChange={setScenario} />
            </div>
          )}
          {!mine && flopFixed !== null && flopNames[flopFixed] && (
            <div className="flex items-center justify-between rounded-control border border-accent/60 bg-accent/10 px-3 py-2 text-sm">
              <span>
                {t("pf.flop")}: <b>{flopNames[flopFixed]}</b>
              </span>
              <button type="button" onClick={() => setFlopFixed(null)} aria-label={t("common.reset")} className="grid h-tap w-tap place-items-center rounded-full border border-line text-muted">
                ✕
              </button>
            </div>
          )}
          <div>
            <p className="mb-1.5 text-sm font-semibold">{t("practice.seatPost")}</p>
            <div className="flex flex-wrap gap-1.5">
              <Chip on={hero === null} onClick={() => setHero(null)}>
                {t("common.any")}
              </Chip>
              <Chip on={hero === 0} testid="hero-oop" onClick={() => setHero(0)}>
                {t("pf.oop")}
              </Chip>
              <Chip on={hero === 1} testid="hero-ip" onClick={() => setHero(1)}>
                {t("pf.ip")}
              </Chip>
            </div>
          </div>
          {mode === "postSpot" && streetChoices.length > 1 && (
            <div>
              <p className="mb-1.5 text-sm font-semibold">{t("practice.streets")}</p>
              <div className="flex flex-wrap gap-1.5">
                {streetChoices.map((s) => (
                  <Chip key={s} on={streets.includes(s)} testid={`street-${s}`} onClick={() => setStreets((cur) => (cur.includes(s) && cur.length > 1 ? cur.filter((x) => x !== s) : cur.includes(s) ? cur : [...cur, s]))}>
                    {t(`pf.street.${s}` as Key)}
                  </Chip>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {!isPost && (
      <section className="space-y-3" aria-label={t("practice.conditions")}>
        <h2 className="text-sm font-bold text-muted">{t("practice.conditions")}</h2>
        <DepthPicker />
        <div>
          <p className="mb-1.5 text-sm font-semibold">{t("practice.seat")}</p>
          <div className="flex flex-wrap gap-1.5">
            <Chip on={filter.seats.length === 0} onClick={() => setFilter({ ...filter, seats: [] })}>
              {t("common.any")}
            </Chip>
            {seats.map((s, i) => (
              <Chip key={s} on={filter.seats.includes(i)} testid={`seat-${s}`} onClick={() => setFilter({ ...filter, seats: toggle(filter.seats, i) })}>
                {s}
              </Chip>
            ))}
          </div>
        </div>
        {mode === "spot" && (
          <div>
            <p className="mb-1.5 text-sm font-semibold">
              {t("practice.spots")} <span className="font-normal text-muted">{spotsLabel}</span>
            </p>
            <div className="flex flex-wrap gap-1.5">
              {SPOT_TYPES.map((s: SpotType) => (
                <Chip key={s} on={filter.spots.includes(s)} testid={`spot-${s}`} onClick={() => setFilter({ ...filter, spots: toggle(filter.spots, s) })}>
                  {t(`spot.${s}` as Key)}
                </Chip>
              ))}
            </div>
          </div>
        )}
        <div>
          <p className="mb-1.5 text-sm font-semibold">{t("practice.handRange")}</p>
          <div className="flex flex-wrap gap-1.5">
            {HAND_FILTERS.map((f: HandFilterId) => (
              <Chip key={f} on={filter.hands === f} onClick={() => setFilter({ ...filter, hands: f })}>
                {t(`hf.${f}` as Key)}
              </Chip>
            ))}
          </div>
        </div>
        {mode === "spot" && <Toggle label={t("practice.mixedOnly")} on={filter.mixedOnly} onChange={(v) => setFilter({ ...filter, mixedOnly: v })} />}
      </section>
      )}

      <section className="space-y-2.5">
        <Toggle label={t("practice.rng")} desc={t("practice.rngDesc")} on={rng} onChange={setRng} icon={<IconDice width={22} height={22} />} testid="toggle-rng" />
        <div className="rounded-card border border-line bg-surface p-3.5">
          <p className="mb-2 flex items-center gap-2 font-bold">
            <IconTimer width={20} height={20} className="text-muted" />
            {t("practice.timer")}
          </p>
          <div className="flex gap-1.5">
            {TIMERS.map((s) => (
              <Chip key={s} on={timer === s} testid={`timer-${s}`} onClick={() => setTimer(s)}>
                {s === 0 ? t("practice.timerOff") : t("practice.timerSec", { n: s })}
              </Chip>
            ))}
          </div>
        </div>
      </section>

      <ApproxNote>{isPost ? (mine ? t("practice.solveNote", { e: mine.exploit.toFixed(2) }) : t("pf.approxAll")) : t("approx.grading", { depth })}</ApproxNote>

      {/* always on screen above the tab bar: practice starts in two taps from anywhere (tab + this button) */}
      <div className="pointer-events-none sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 -mx-4 bg-gradient-to-t from-bg from-60% to-transparent px-4 pb-1 pt-4 [&>button]:pointer-events-auto">
      <button
        type="button"
        data-testid="start-practice"
        onClick={() =>
          isPost
            ? onStart({ type: "post", config: { kind: mode === "post" ? "through" : "spot", scenario: mine ? solveScenario(mine.id) : scenario, hero, streets: askStreets.length ? askStreets : streetChoices, rng, timer, flop: mine ? 0 : flopFixed } })
            : onStart({ type: "pre", config: { mode: mode as "spot" | "hand", filter, rng, timer } })
        }
        className="min-h-cta w-full rounded-card bg-accent text-lg font-extrabold text-accent-ink shadow-lg active:scale-[0.98]"
      >
        {t("practice.begin")}
      </button>
      </div>
    </div>
  );
}
