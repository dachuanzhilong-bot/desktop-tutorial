import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { decodeChunk, parseManifest } from "../solution/decode";
import { decodeFlop } from "../postflop/decode";
import type { PfFlop } from "../postflop/decode";
import { unpackFlop } from "../postflop/unpack";
import type { Manifest, NodeSolution } from "../solution/types";
import { solutionIdWithRake } from "../solution/catalog";
import { NO_RAKE_KEY } from "../solution/rake";

const DIR = path.resolve(__dirname, "../../../public/solutions/cash6max-100bb");

export function loadManifest(): Manifest {
  return parseManifest(JSON.parse(gunzipSync(readFileSync(path.join(DIR, "manifest.json.gz"))).toString("utf8")));
}

const cache = new Map<number, Map<number, NodeSolution>>();
export function loadNode(m: Manifest, id: number): NodeSolution {
  const chunk = m.nodes[id].chunk;
  let map = cache.get(chunk);
  if (!map) {
    map = decodeChunk(new Uint8Array(gunzipSync(readFileSync(path.join(DIR, `chunk-${chunk}.bin.gz`)))));
    cache.set(chunk, map);
  }
  return map.get(id)!;
}

/**
 * follow a path such as "FFFRF" (F fold, C call, R raise/all-in) from the root.
 * R is the largest raise that is not all-in (the standard size: since REFACTOR_PLAN 3-4 a 3-bet has a smaller size
 * before it), or the all-in when there is no other raise
 */
export function walk(m: Manifest, p: string): number {
  let id = 0;
  for (const ch of p) {
    const n = m.nodes[id];
    const want = ch === "F" ? [0] : ch === "C" ? [1] : [2, 3];
    const raises = n.actions.filter((x) => x.kind === 2);
    const a = ch === "R" && raises.length ? raises[raises.length - 1] : n.actions.find((x) => want.includes(x.kind));
    if (!a || a.child < 0) throw new Error(`cannot follow ${p} at ${id}`);
    id = a.child;
  }
  return id;
}

/** combo-weighted action mix of the acting range */
export function mix(sol: NodeSolution): number[] {
  const K = 169;
  const out = new Array(sol.na).fill(0);
  let tot = 0;
  for (let h = 0; h < K; h++) {
    const row = Math.floor(h / 13);
    const col = h % 13;
    const combos = row === col ? 6 : row < col ? 4 : 12;
    const w = combos * sol.weight[h];
    tot += w;
    for (let a = 0; a < sol.na; a++) out[a] += w * sol.freq[a * K + h];
  }
  return out.map((x) => x / tot);
}

/** the solution of another stack depth (needs `npm run solutions:pack` to have packed it) */
/** the manifest of a shipped solution by its id (any table) */
export function loadManifestById(id: string): Manifest {
  const dir = path.resolve(__dirname, `../../../public/solutions/${id}`);
  return parseManifest(JSON.parse(gunzipSync(readFileSync(path.join(dir, "manifest.json.gz"))).toString("utf8")));
}

export function loadManifestFor(depth: number): Manifest {
  const dir = path.resolve(__dirname, `../../../public/solutions/cash6max-${depth}bb`);
  return parseManifest(JSON.parse(gunzipSync(readFileSync(path.join(dir, "manifest.json.gz"))).toString("utf8")));
}

const idCache = new Map<string, Map<number, NodeSolution>>();
/** a node of a shipped solution by the solution's id (any table) */
export function loadNodeById(solution: string, m: Manifest, id: number): NodeSolution {
  const chunk = m.nodes[id].chunk;
  const key = `${solution}:${chunk}`;
  let map = idCache.get(key);
  if (!map) {
    const dir = path.resolve(__dirname, `../../../public/solutions/${solution}`);
    map = decodeChunk(new Uint8Array(gunzipSync(readFileSync(path.join(dir, `chunk-${chunk}.bin.gz`)))));
    idCache.set(key, map);
  }
  return map.get(id)!;
}

const depthCache = new Map<string, Map<number, NodeSolution>>();
export function loadNodeFor(depth: number, m: Manifest, id: number): NodeSolution {
  const chunk = m.nodes[id].chunk;
  const key = `${depth}:${chunk}`;
  let map = depthCache.get(key);
  if (!map) {
    const dir = path.resolve(__dirname, `../../../public/solutions/cash6max-${depth}bb`);
    map = decodeChunk(new Uint8Array(gunzipSync(readFileSync(path.join(dir, `chunk-${chunk}.bin.gz`)))));
    depthCache.set(key, map);
  }
  return map.get(id)!;
}

/** the file of a shipped flop (public/postflop), opened as the app opens it: its `TSP1` bytes */
export const shippedFlopFile = (scenario: string, flop: number) => unpackFlop(new Uint8Array(gunzipSync(readFileSync(path.resolve(__dirname, `../../../public/postflop/${scenario}/${flop}.bin.gz`)))));

/** a shipped flop */
export const shippedFlop = (scenario: string, flop: number): PfFlop => decodeFlop(shippedFlopFile(scenario, flop));

/**
 * A flop of the data shipped before REFACTOR_PLAN 3-3-7 (`TSP1` v2: sampled turn and river cards, river nodes stored), kept as
 * a fixture: the shipped data are v3 now (no river nodes), and the v2 reader, the river keys and the showdown ends need a
 * file that has them.  `build` is made up.
 */
export function loadV2Flop(scenario: string, flop: number): PfFlop {
  const file = path.resolve(__dirname, `fixtures/v2/${scenario}-${flop}.bin.gz`);
  return { ...decodeFlop(new Uint8Array(gunzipSync(readFileSync(file)))), build: `v2-${scenario}-${flop}` };
}

/**
 * The shipped solution of a table and depth as `analyzeHand` reads it (REFACTOR_PLAN 3-6: a hand is graded on its own
 * table's solution). The id comes from the catalog.
 */
export function sourceFor(players: number, depth = 100): { manifest: Manifest; node: (id: number) => Promise<NodeSolution> } {
  const id = solutionIdWithRake(depth, NO_RAKE_KEY, players);
  const manifest = loadManifestById(id);
  return { manifest, node: async (n: number) => loadNodeById(id, manifest, n) };
}
