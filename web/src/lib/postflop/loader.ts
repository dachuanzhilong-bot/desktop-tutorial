import { gunzip } from "../solution/decode";
import { withBuild } from "../solution/loader";
import { withBase } from "../util/base";
import { decodeFlop, PfFlop } from "./decode";
import { parseBoard } from "./combos";
import indexJson from "../../../public/postflop/index.json";

export interface PfScenario {
  id: string;
  title: string;
  pot: number;
  stack: number;
  oop: string;
  ip: string;
  oopPct: number;
  ipPct: number;
  iterations: number;
  turnCards: number;
  riverCards: number;
  /** the bet sizes it was solved with (flop, turn, river; fractions of the pot; REFACTOR_PLAN 3-4). Absent in data written before: those of `RIVER_SETTINGS` */
  bets?: [number[], number[], number[]];
  /** where the scenario joins the preflop solution (REFACTOR_PLAN 2-4; lib/postflop/link.ts) */
  pre?: PfPreLink;
}

/**
 * The preflop line a scenario continues (written by solver/src/bin/gen_postflop.rs). A preflop hand of the
 * solution of depth `stack` goes on to this scenario when the two players left are `oopSeat` and `ipSeat` (seat
 * names of the manifest) and each one's line through their last preflop action is `oopPath` / `ipPath`: action
 * tokens joined by "-", as in the position keys of lib/solution/positionKey.ts (e.g. "F-F-F-R2.5-F-C").
 */
export interface PfPreLink {
  stack: number;
  oopSeat: string;
  ipSeat: string;
  oopPath: string;
  ipPath: string;
}

export interface FlopStats {
  eqOop: number;
  eqIp: number;
  exploit: number;
  /** [kind, amount] of OOP's root actions and the mix */
  oopActs?: [number, number][];
  oop?: number[];
  ipActs?: [number, number][];
  ipVsCheck?: number[];
}

export interface PfIndex {
  flops: string[];
  scenarios: PfScenario[];
  stats: Record<string, FlopStats>;
  /** build ID of each flop file, by the keys of `stats` ("<scenario>/<flop>"); see scripts/build-id.mjs */
  build: Record<string, string>;
}

const base = withBase("/postflop");
const flopCache = new Map<string, Promise<PfFlop>>();
/** flops kept in memory (about 6 MB each); a practice goes through all the flops of a scenario, and an older one is soon read again from the service worker's cache */
export const FLOPS_KEPT = 12;

/**
 * The index of the solved scenarios and flops (13 KB) is part of the build, not fetched: screens can show the
 * scenario and flop lists in their static HTML. public/postflop/index.json stays as the source and for the data tests.
 */
// JSON arrays are typed number[][] where PfIndex has [kind, amount] tuples; the shape is checked by the data tests
export const PF_INDEX: PfIndex = indexJson as unknown as PfIndex;

export function loadIndex(): Promise<PfIndex> {
  return Promise.resolve(PF_INDEX);
}

// a flop file (0.3-2.4 MB, 1-9 MB unpacked) is fetched and unpacked in a Web Worker when one is available
let worker: Worker | null | undefined;
let nextId = 1;
const waiting = new Map<number, { resolve: (bytes: Uint8Array) => void; reject: (e: Error) => void }>();
function flopWorker(): Worker | null {
  if (worker !== undefined) return worker;
  worker = null;
  if (typeof Worker === "undefined") return worker;
  try {
    worker = new Worker(new URL("../../workers/flop.worker.ts", import.meta.url));
  } catch {
    worker = null;
  }
  if (worker) {
    worker.onmessage = (e: MessageEvent<{ id: number; bytes?: Uint8Array; error?: string }>) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      waiting.delete(e.data.id);
      if (e.data.bytes) w.resolve(e.data.bytes);
      else w.reject(new Error(e.data.error ?? "worker error"));
    };
    // it answers nothing any more (its script did not arrive): these files are fetched here, the next one by a new worker
    worker.onerror = () => {
      worker?.terminate();
      worker = undefined;
      for (const w of waiting.values()) w.reject(new Error("worker error"));
      waiting.clear();
    };
  }
  return worker;
}

const fetchFlop = (url: string) =>
  fetch(url)
    .then((r) => {
      if (!r.ok) throw new Error(`flop ${r.status}`);
      return r.arrayBuffer();
    })
    .then(gunzip)
    .then(async (b) => (await import("./unpack")).unpackFlop(b)); // 113 KB that a page needs only here: the worker has its own

/** the build ID of a flop file ("" when the index does not know it) */
export const flopBuild = (scenario: string, flop: number): string => PF_INDEX.build[`${scenario}/${flop}`] ?? "";

export function loadFlop(scenario: string, flop: number): Promise<PfFlop> {
  const key = `${scenario}/${flop}`;
  let p = flopCache.get(key);
  if (!p) {
    const build = flopBuild(scenario, flop);
    // the worker and the fallback fetch the same address, ?b=<build> included
    const url = withBuild(`${base}/${scenario}/${flop}.bin.gz`, build);
    const w = flopWorker();
    const bytes = w
      ? new Promise<Uint8Array>((resolve, reject) => {
          const id = nextId++;
          waiting.set(id, { resolve, reject });
          w.postMessage({ id, url: new URL(url, location.href).href });
        }).catch(() => fetchFlop(url)) // a worker that cannot start or fetch: do it here
      : fetchFlop(url);
    const bets = PF_INDEX.scenarios.find((s) => s.id === scenario)?.bets;
    p = bytes.then((b) => ({ ...decodeFlop(b), build, ...(bets ? { bets } : {}) }));
    p.catch(() => flopCache.delete(key));
  }
  // the last one opened goes to the end; the one opened longest ago is let go
  flopCache.delete(key);
  flopCache.set(key, p);
  if (flopCache.size > FLOPS_KEPT) flopCache.delete(flopCache.keys().next().value!);
  return p;
}

export const flopCards = (text: string) => parseBoard(text);
