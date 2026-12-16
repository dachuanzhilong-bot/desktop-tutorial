"use client";
import { createContext, ReactNode, startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "../settings";
import { NO_RAKE_KEY } from "./rake";
import { DEFAULT_PLAYERS, depthOf, depthsFor, nearestDepth, playersOf, rakeOf, solutionIdWithRake, tableOf } from "./catalog";
import { DEFAULT_DEPTH, SolutionStore } from "./loader";
import type { NodeSolution } from "./types";

interface Ctx {
  /** the solution of the selected stack depth (the previous one stays until the next has loaded) */
  store: SolutionStore | null;
  error: string | null;
  retry: () => void;
  /** depth the user selected (store.manifest.stack may lag behind while it loads) */
  depth: number;
  /** rake the user selected (`rakeKey`; it only counts where the depth has a solution with it, see `solutionId`) */
  rake: string;
  /** table size (seats) the user selected, a shipped one (REFACTOR_PLAN 3-6) */
  players: number;
  loading: boolean;
  setDepth: (d: number) => void;
  setRake: (rake: string) => void;
  setPlayers: (players: number) => void;
  /** select a solution by its id (its table, depth and rake), e.g. the one a list of questions was made from */
  setSolution: (id: string) => void;
  /** any depth's solution of a table (cached); without `rake`, the solution without rake; without `players`, 6 seats */
  getStore: (depth: number, rake?: string, players?: number) => Promise<SolutionStore>;
  /** the solution of an id (cached), e.g. the one a record was made with */
  storeFor: (id: string) => Promise<SolutionStore>;
}
const SolutionContext = createContext<Ctx>({
  store: null,
  error: null,
  retry: () => {},
  depth: DEFAULT_DEPTH,
  rake: NO_RAKE_KEY,
  players: DEFAULT_PLAYERS,
  loading: false,
  setDepth: () => {},
  setRake: () => {},
  setPlayers: () => {},
  setSolution: () => {},
  getStore: () => Promise.reject(new Error("no provider")),
  storeFor: () => Promise.reject(new Error("no provider")),
});

export function SolutionProvider({ children }: { children: ReactNode }) {
  const { settings, set, ready } = useSettings();
  // settings hold a shipped table (sanitized on read, setPlayers); it is checked again so a stale value never asks
  // for a solution that is not there
  const players = useMemo(() => tableOf(settings.players), [settings.players]);
  // a depth the table has (settings.depth is kept as it is: back at a table that has it, it is used again)
  const depth = depthsFor(players).includes(settings.depth) ? settings.depth : nearestDepth(settings.depth || DEFAULT_DEPTH, players);
  /** last solution that finished loading (kept on screen while another depth loads) */
  const [store, setStore] = useState<SolutionStore | null>(null);
  /** outcome of the latest request, tagged with the request it answers */
  const [outcome, setOutcome] = useState<{ key: string; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const rake = settings.rake;
  const key = `${solutionIdWithRake(depth, rake, players)}#${attempt}`;
  /** by solution id */
  const cache = useRef(new Map<string, Promise<SolutionStore>>());

  const storeFor = useCallback((id: string) => {
    let p = cache.current.get(id);
    if (!p) {
      // the first decision (where Study and most practice start) is decoded before the store is handed out,
      // so screens render once with data instead of once empty and again when it arrives
      p = SolutionStore.open(id).then(async (s) => {
        await s.node(0).catch(() => {});
        return s;
      });
      p.catch(() => cache.current.delete(id));
      cache.current.set(id, p);
    }
    return p;
  }, []);
  const getStore = useCallback((d: number, r?: string, p?: number) => storeFor(solutionIdWithRake(d, r ?? NO_RAKE_KEY, p)), [storeFor]);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    getStore(depth, rake, players)
      .then((s) => {
        if (!alive) return;
        // a non-urgent update: React renders the (large) screens in short slices, so input stays responsive
        startTransition(() => {
          setStore(s);
          setOutcome({ key, error: null });
        });
      })
      .catch((e) => alive && setOutcome({ key, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [ready, depth, rake, players, key, getStore]);
  // a new depth / rake / retry makes the previous outcome stale: loading again, no error shown
  const current = outcome?.key === key ? outcome : null;
  const loading = !current;
  const error = current?.error ?? null;

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  const setDepth = useCallback((d: number) => set({ depth: d }), [set]);
  const setRake = useCallback((r: string) => set({ rake: r }), [set]);
  const setPlayers = useCallback((p: number) => set({ players: tableOf(p) }), [set]);
  const setSolution = useCallback((id: string) => set({ depth: depthOf(id), rake: rakeOf(id), players: playersOf(id) }), [set]);
  const value = useMemo(
    () => ({ store, error, retry, depth, rake, players, loading, setDepth, setRake, setPlayers, setSolution, getStore, storeFor }),
    [store, error, retry, depth, rake, players, loading, setDepth, setRake, setPlayers, setSolution, getStore, storeFor],
  );
  return <SolutionContext.Provider value={value}>{children}</SolutionContext.Provider>;
}

export const useSolutionStore = () => useContext(SolutionContext);

/**
 * The 6-seat table's solution at the selected depth (its nearest one) and rake, for what is written for 6 seats (the
 * range presets "HJ open", "BB call vs BTN", ...): the selected solution when it is a 6-seat one, otherwise loaded.
 * null until it is there.
 */
export function useSixSeatStore(): SolutionStore | null {
  const { store, depth, rake, getStore } = useSolutionStore();
  const six = store && store.manifest.players.length === DEFAULT_PLAYERS ? store : null;
  const [other, setOther] = useState<SolutionStore | null>(null);
  useEffect(() => {
    if (six) return;
    let alive = true;
    getStore(nearestDepth(depth), rake, DEFAULT_PLAYERS)
      .then((s) => alive && setOther(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [six, depth, rake, getStore]);
  return six ?? other;
}

/** loads (and caches) the per-hand data of one decision node */
export function useNodeSolution(nodeId: number | null) {
  const { store } = useSolutionStore();
  const key = store && nodeId !== null ? `${store.manifest.id}#${nodeId}` : null;
  const [res, setRes] = useState<{ key: string; data: NodeSolution | null; error: string | null } | null>(null);
  const cached = store && nodeId !== null ? store.peek(nodeId) : null;
  useEffect(() => {
    if (!store || nodeId === null || !key || store.peek(nodeId)) return;
    let alive = true;
    store
      .node(nodeId)
      .then((data) => alive && startTransition(() => setRes({ key, data, error: null })))
      .catch((e) => alive && setRes({ key, data: null, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [store, nodeId, key]);
  // only the answer to the current request counts (switching node/depth shows "loading", never stale data)
  const cur = res && res.key === key ? res : null;
  return { sol: cached ?? cur?.data ?? null, loading: !!key && !cached && !cur, error: cached ? null : (cur?.error ?? null) };
}
