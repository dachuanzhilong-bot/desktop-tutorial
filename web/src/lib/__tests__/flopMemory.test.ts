/**
 * What an opened flop costs (REFACTOR_PLAN 6-3). A shipped flop is 2-7 MB unzipped with 800-2,000 nodes, of which a visit
 * to Study or a question of the drill looks at a handful. The decoder used to turn every node into arrays of floats
 * (13 MB a flop on average, 33 MB the largest) and the loader kept every flop ever opened, so a practice over the flops
 * of one scenario came to hold hundreds of MB.
 */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NC } from "../postflop/combos";
import { decodeFlop, decodeLoss } from "../postflop/decode";
import type { PfFlop, PfNode } from "../postflop/decode";
import { createPostflopDrill } from "../postflop/drillAdapter";
import { FLOPS_KEPT, loadFlop, PF_INDEX } from "../postflop/loader";
import type { PostConfig } from "../postflop/types";
import { MemoryRepo } from "../storage/memory";
import { mulberry32 } from "../util/rng";
import { shippedFlop, shippedFlopFile } from "./helpers";

const small = new Uint8Array(readFileSync(path.resolve(__dirname, "fixtures/tsp1-v3-e2e.bin")));
const smallPacked = new Uint8Array(readFileSync(path.resolve(__dirname, "fixtures/tspk-e2e.bin")));

/** every number of a file, read in one pass straight from the format (docs/03 "TSP1" v3): what the nodes must give */
function readAll(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 6 + b[5] + 8;
  const count = dv.getUint16(o, true);
  o += 2;
  const hands = () => {
    const out: number[] = [];
    for (let h = 0; h < NC; h++) if ((b[o + (h >> 3)] >> (h & 7)) & 1) out.push(h);
    o += 166;
    return out;
  };
  const many = (n: number, step: number, read: (at: number) => number) => {
    const out = Array.from({ length: n }, (_, j) => read(o + j * step));
    o += n * step;
    return out;
  };
  return Array.from({ length: count }, () => {
    const kind = b[o + 9];
    const na = b[o + 15];
    o += 16 + 9 * na;
    if (kind === 2) return { ranges: [0, 1].map(() => {
      const scale = dv.getFloat32(o, true);
      o += 4;
      const h = hands();
      return { scale, hands: h, q: many(h.length, 2, (at) => dv.getUint16(at, true)) };
    }) };
    if (kind === 1) return {};
    const h = hands();
    const n = h.length;
    const weight = many(n, 1, (at) => Math.fround(b[at] / 255));
    const eq = many(n, 1, (at) => Math.fround(b[at] / 255));
    const f = many(na * n, 1, (at) => b[at]);
    const best = many(n, 2, (at) => dv.getInt16(at, true) / 64);
    const loss = many(na * n, 1, (at) => Math.fround(decodeLoss(b[at])));
    const total = h.map((_, j) => Array.from({ length: na }, (_, a) => f[a * n + j]).reduce((x, y) => x + y, 0));
    return { data: { n, hands: h, weight, eq, freq: f.map((x, i) => Math.fround(total[i % n] > 0 ? x / total[i % n] : 1 / na)), best, loss } };
  });
}
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.prototype.every.call(a, (x: number, i: number) => x === b[i]);

describe("a flop file is read where it is looked at", () => {
  it("opening it takes less memory on top of the file than the file itself", () => {
    v8.setFlagsFromString("--expose_gc");
    const gc = vm.runInNewContext("gc") as () => void;
    const used = () => {
      gc();
      const m = process.memoryUsage();
      return (m.heapUsed + m.arrayBuffers) / 1e6;
    };
    const bytes = shippedFlopFile("srp-btn-bb", 11);
    const before = used();
    const f = decodeFlop(bytes);
    const more = used() - before;
    expect(f.nodes.length).toBeGreaterThan(1000);
    expect(more, `MB on top of the file's ${bytes.length / 1e6}`).toBeLessThan(bytes.length / 1e6); // it was 15 for this file
  });

  it("every node gives the file's numbers, whichever is looked at first", () => {
    for (const bytes of [small, shippedFlopFile("3bp-btn-bb", 3), shippedFlopFile("srp-btn-bb-40bb", 0)]) {
      const want = readAll(bytes);
      const f = decodeFlop(bytes);
      expect(f.nodes).toHaveLength(want.length);
      for (let i = want.length - 1; i >= 0; i--) {
        const { data, ranges } = want[i];
        const n = f.nodes[i];
        expect([!!n.data, !!n.riverStart], `node ${i}`).toEqual([!!data, !!ranges]);
        if (data) for (const k of ["hands", "weight", "eq", "freq", "best", "loss"] as const) expect(same(n.data![k], data[k]), `node ${i} ${k}`).toBe(true);
        if (data) expect(n.data!.n).toBe(data.n);
        ranges?.forEach((r, p) => {
          const got = n.riverStart![p];
          expect(got.scale).toBe(r.scale);
          expect(same(got.hands, r.hands) && same(got.q, r.q), `node ${i} range ${p}`).toBe(true);
        });
        // looked at twice, it is the same object (what a screen's memo compares)
        expect(n.data).toBe(n.data);
      }
    }
  });

  it("a copy of a node has its numbers", () => {
    const n = decodeFlop(small).nodes[0];
    expect({ ...n }.data).toBe(n.data);
  });

  it("a practice spot reads the node it asks about, not the whole tree", async () => {
    const f = shippedFlop("srp-btn-bb", 0);
    const read = new Set<number>();
    const watched: PfFlop = { ...f, nodes: f.nodes.map((n): PfNode => Object.defineProperty({ ...n }, "data", { enumerable: true, get: () => (read.add(n.id), n.data) })) };
    const config: PostConfig = { kind: "spot", scenario: "srp-btn-bb", hero: null, streets: [0, 1], rng: false, timer: 0, flop: 0 };
    const drill = createPostflopDrill({ config, repo: new MemoryRepo(), rnd: mulberry32(5), index: async () => PF_INDEX, flop: async () => watched });
    const round = await drill.start();
    expect([...read]).toEqual([round!.q!.nodeId]);
  });
});

describe("the flops kept in memory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("are the last ones opened", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (asked.push(/postflop\/(.*)\.bin/.exec(url)![1]), new Response(new Uint8Array(gzipSync(small)))));
    const [first, second] = [await loadFlop("srp-btn-bb", 0), await loadFlop("srp-btn-bb", 1)];
    for (let i = 2; i < FLOPS_KEPT; i++) await loadFlop("srp-btn-bb", i);
    expect(asked).toHaveLength(FLOPS_KEPT);
    expect(await loadFlop("srp-btn-bb", 0), "still there, and now the last one opened").toBe(first);
    expect(asked).toHaveLength(FLOPS_KEPT);
    await loadFlop("srp-co-bb", 0); // one more: the one opened longest ago goes
    expect(await loadFlop("srp-btn-bb", 0)).toBe(first);
    expect(await loadFlop("srp-btn-bb", 1)).not.toBe(second);
    expect(asked.slice(FLOPS_KEPT)).toEqual(["srp-co-bb/0", "srp-btn-bb/1"]);
  });
});

describe("the flop worker", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("hands over the opened file without copying it, packed or not, and says when it cannot", async () => {
    const posted: { m: { id: number; bytes?: Uint8Array; error?: string }; transfer?: Transferable[] }[] = [];
    const scope: { postMessage: unknown; onmessage?: (e: { data: { id: number; url: string } }) => Promise<void> } = { postMessage: (m: (typeof posted)[number]["m"], transfer?: Transferable[]) => posted.push({ m, transfer }) };
    vi.stubGlobal("self", scope);
    const files: Record<string, Uint8Array> = { plain: small, packed: smallPacked, damaged: smallPacked.slice(0, 9000) };
    vi.stubGlobal("fetch", async (url: string) => {
      const file = files[url.split("/").pop()!];
      return file ? new Response(new Uint8Array(gzipSync(file))) : new Response("", { status: 404 });
    });
    await import("../../workers/flop.worker");
    for (const [id, name] of ["plain", "packed", "damaged", "gone"].entries()) await scope.onmessage!({ data: { id, url: `https://x/${name}` } });
    for (const id of [0, 1]) {
      expect(posted[id].m.id).toBe(id);
      expect(same(posted[id].m.bytes!, small)).toBe(true);
      expect(posted[id].transfer).toEqual([posted[id].m.bytes!.buffer]);
    }
    expect(posted[2].m).toEqual({ id: 2, error: "flop file damaged" });
    expect(posted[3].m).toEqual({ id: 3, error: "flop 404" });
  });
});
