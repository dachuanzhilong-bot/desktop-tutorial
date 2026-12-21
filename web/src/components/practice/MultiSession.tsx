"use client";
import { useCallback, useMemo, useState } from "react";
import { addResults, keyboardTable } from "@/lib/practice/multi";
import type { Result } from "@/lib/practice/session";
import { useSettings } from "@/lib/settings";
import type { SolutionStore } from "@/lib/solution/loader";
import type { Repo } from "@/lib/storage/types";
import { Session } from "./Session";
import { SessionTopBar } from "./SessionParts";
import { SessionSummary } from "./Summary";
import type { PracticeConfig } from "./types";

/**
 * Several tables at once (docs/17 G19): each table is a practice session of its own (its own hands and questions,
 * saved as usual); this screen counts the answers of all of them, finishes them together and gives the keyboard to
 * the first table waiting for an answer (lib/practice/multi.ts). Two columns from 768px, one above the other on a phone.
 */
export function MultiSession({ store, repo, config, tables, onExit }: { store: SolutionStore; repo: Repo; config: PracticeConfig; tables: number; onExit: () => void }) {
  const { t } = useSettings();
  const [run, setRun] = useState(0);
  const [phases, setPhases] = useState<(string | undefined)[]>([]);
  const [acc, setAcc] = useState<{ seen: number[]; all: Result[] }>({ seen: [], all: [] });
  const [done, setDone] = useState(false);

  // one stable callback per table (a session reports its phase and answers when they change)
  const reporters = useMemo(
    () =>
      Array.from({ length: tables }, (_, i) => (s: { phase: string; results: Result[] }) => {
        setPhases((p) => {
          if (p[i] === s.phase) return p;
          const next = [...p];
          next[i] = s.phase;
          return next;
        });
        setAcc((a) => addResults(a, i, s.results));
      }),
    [tables],
  );
  const active = keyboardTable(phases);

  const finish = useCallback(() => {
    if (acc.all.length) setDone(true);
    else onExit();
  }, [acc.all.length, onExit]);

  if (done)
    return (
      <SessionSummary
        results={acc.all}
        onAgain={() => {
          setAcc({ seen: [], all: [] });
          setPhases([]);
          setDone(false);
          setRun((r) => r + 1);
        }}
        onExit={onExit}
      />
    );

  return (
    <div className="space-y-3" data-testid="multi-session">
      <div className="mx-auto max-w-md">
        <SessionTopBar results={acc.all} onFinish={finish} />
      </div>
      {config.title && (
        <p className="-mt-1 text-center text-xs font-semibold text-muted" data-testid="session-title">
          {config.title}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {reporters.map((report, i) => (
          <section
            key={`${run}:${i}`}
            aria-label={t("practice.tableN", { n: i + 1 })}
            data-testid={`table-${i + 1}`}
            data-keyboard={active === i}
            className={`rounded-sheet border-2 p-2 ${active === i ? "border-accent" : "border-line"}`}
          >
            <p className="mb-1 flex items-center justify-between px-1 text-xs font-bold text-muted">
              <span>{t("practice.tableN", { n: i + 1 })}</span>
              {active === i && <span className="rounded-full bg-accent px-2 py-0.5 text-accent-ink">{t("practice.keyboardHere")}</span>}
            </p>
            <Session store={store} repo={repo} config={config} onExit={onExit} slot={{ keyboard: active === i, onChange: report }} />
          </section>
        ))}
      </div>
    </div>
  );
}
