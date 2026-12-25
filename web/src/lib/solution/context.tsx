"use client";
import { createContext, ReactNode, startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "../settings";
import { NO_RAKE_KEY } from "./rake";
import { DEFAULT_GAME, DEFAULT_PLAYERS, depthOf, depthsFor, gameOf, gameOfId, nearestDepth, playersOf, rakeOf, solutionIdWithRake, tableOf } from "./catalog";
import type { Game } from "./catalog";
import { DEFAULT_DEPTH, SolutionStore } from "./loader";
import type { NodeSolution } from "./types";

interface Ctx {
  /** the solution of the selected stack depth (the previous one stays until the next has loaded) */
  store: SolutionStore | null;
  /** the same, but null until what is selected has loaded: for a drill, which keeps the solution it begins with */
  chosen: SolutionStore | null;
  error: string | null;
  retry: () => void;
  /** depth the user selected (store.manifest.stack may lag behind while it loads) */
  depth: number;
  /** rake the user selected (`rakeKey`; it only counts where the depth has a solution with it, see `solutionId`) */
  rake: string;
  /** table size (seats) the user selected, a shipped one (REFACTOR_PLAN 3-6) */
  players: number;
  /** the game the user selected, a shipped one (REFACTOR_PLAN 5-13) */
  game: Game;
  loading: boolean;
  setDepth: (d: number) => void;
  setRake: (rake: string) => void;
  /** select a table: a number of seats in a game (both at once, as a table is one of a game) */
  setTable: (players: number, game: Game) => void;
  /** select a game; the table is the one selected before where the game has it */
  setGame: (game: Game) => void;
  /** select a solution by its id (its game, table, depth and rake), e.g. the one a list of questions was made from */
  setSolution: (id: string) => void;
  /** any depth's solution of a table (cached); without `rake`, the solution without rake; without `players`, 6 seats;
   *  without `game`, cash games */
  getStore: (depth: number, rake?: string, players?: number, game?: Game) => Promise<SolutionStore>;
  /** the solution of an id (cached), e.g. the one a record was made with */
  storeFor: (id: string) => Promise<SolutionStore>;
}
const SolutionContext = createContext<Ctx>({
  store: null,
  chosen: null,
  error: null,
  retry: () => {},
  depth: DEFAULT_DEPTH,
  rake: NO_RAKE_KEY,
  players: DEFAULT_PLAYERS,
  game: DEFAULT_GAME,
  loading: false,
  setDepth: () => {},
  setRake: () => {},
  setTable: () => {},
  setGame: () => {},
  setSolution: () => {},
  getStore: () => Promise.reject(new Error("no provider")),
  storeFor: () => Promise.reject(new Error("no provider")),
});

export function SolutionProvider({ children }: { children: ReactNode }) {
  const { settings, set, ready } = useSettings();
  // settings hold a shipped table (sanitized on read, setPlayers); it is checked again so a stale value never asks
  // for a solution that is not there
  const game = useMemo(() => gameOf(settings.game), [settings.game]);
  const players = useMemo(() => tableOf(settings.players, game), [settings.players, game]);
  // a depth the table has (settings.depth is kept as it is: back at a table that has it, it is used again; the same for
  // settings.players, whose table a tournament does not have)
  const depth = useMemo(() => (depthsFor(players, game).includes(settings.depth) ? settings.depth : nearestDepth(settings.depth || DEFAULT_DEPTH, players, game)), [settings.depth, players, game]);
  /** last solution that finished loading (kept on screen while another depth loads) */
  const [store, setStore] = useState<SolutionStore | null>(null);
  /** outcome of the latest request, tagged with the request it answers */
  const [outcome, setOutcome] = useState<{ key: string; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const rake = settings.rake;
  const key = `${solutionIdWithRake(depth, rake, players, game)}#${attempt}`;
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
  const getStore = useCallback((d: number, r?: string, p?: number, g?: Game) => storeFor(solutionIdWithRake(d, r ?? NO_RAKE_KEY, p, g)), [storeFor]);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    getStore(depth, rake, players, game)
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
  }, [ready, depth, rake, players, game, key, getStore]);
  // a new depth / rake / retry makes the previous outcome stale: loading again, no error shown
  const current = outcome?.key === key ? outcome : null;
  const loading = !current;
  const error = current?.error ?? null;
  const chosen = current && !error ? store : null;

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  const setDepth = useCallback((d: number) => set({ depth: d }), [set]);
  const setRake = useCallback((r: string) => set({ rake: r }), [set]);
  const setTable = useCallback((p: number, g: Game) => set({ players: tableOf(p, gameOf(g)), game: gameOf(g) }), [set]);
  const setGame = useCallback((g: Game) => set({ game: gameOf(g) }), [set]);
  const setSolution = useCallback((id: string) => set({ depth: depthOf(id), rake: rakeOf(id), players: playersOf(id), game: gameOfId(id) }), [set]);
  const value = useMemo(
    () => ({ store, chosen, error, retry, depth, rake, players, game, loading, setDepth, setRake, setTable, setGame, setSolution, getStore, storeFor }),
    [store, chosen, error, retry, depth, rake, players, game, loading, setDepth, setRake, setTable, setGame, setSolution, getStore, storeFor],
  );
  return <SolutionContext.Provider value={value}>{children}</SolutionContext.Provider>;
}

export const useSolutionStore = () => useContext(SolutionContext);

/**
 * The 6-seat cash table's solution at the selected depth (its nearest one) and rake, for what is written for 6 seats (the
 * range presets "HJ open", "BB call vs BTN", ...): the selected solution when it is a 6-seat one, otherwise loaded.
 * null until it is there.
 */
export function useSixSeatStore(): SolutionStore | null {
  const { store, depth, rake, getStore } = useSolutionStore();
  const six = store && store.manifest.players.length === DEFAULT_PLAYERS && gameOfId(store.manifest.id) === DEFAULT_GAME ? store : null;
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
