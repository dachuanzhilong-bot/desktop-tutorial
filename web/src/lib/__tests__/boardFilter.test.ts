/** post-flop practice by board texture (lib/postflop/boardFilter.ts; REFACTOR_PLAN 5-7, docs/17 G10) */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { boardChoices, flopsMatching, isBoardFilter } from "../postflop/boardFilter";
import { parseBoard } from "../postflop/combos";
import { decodeFlop } from "../postflop/decode";
import type { PfFlop } from "../postflop/decode";
import { createPostflopDrill } from "../postflop/drillAdapter";
import { PF_INDEX } from "../postflop/loader";
import { GROUPS, keyOf, ORDER } from "../postflop/report";
import { textureOf } from "../postflop/texture";
import type { PostConfig } from "../postflop/types";
import { MemoryRepo } from "../storage/memory";
import { mulberry32 } from "../util/rng";

const FLOPS = PF_INDEX.flops;
const tex = (i: number) => textureOf(parseBoard(FLOPS[i]));

describe("choosing flops by texture", () => {
  it("no filter is every flop", () => {
    expect(flopsMatching(FLOPS, null)).toEqual(FLOPS.map((_, i) => i));
    expect(flopsMatching(FLOPS, undefined)).toHaveLength(FLOPS.length);
  });

  it("a group is the flops the aggregate report puts in it; each classification splits every flop once", () => {
    for (const by of GROUPS) {
      const seen: number[] = [];
      for (const key of ORDER[by]) {
        const got = flopsMatching(FLOPS, { by, key });
        expect(got).toEqual(FLOPS.map((_, i) => i).filter((i) => keyOf(by, tex(i)) === key));
        seen.push(...got);
      }
      expect(seen.sort((a, b) => a - b)).toEqual(FLOPS.map((_, i) => i));
    }
    // the shipped flops have a monotone, a paired and an ace-high board
    expect(flopsMatching(FLOPS, { by: "suit", key: "monotone" }).length).toBeGreaterThan(0);
    expect(flopsMatching(FLOPS, { by: "paired", key: "yes" }).length).toBeGreaterThan(0);
    expect(flopsMatching(FLOPS, { by: "high", key: "A" }).map((i) => FLOPS[i])).toContain("As 7d 2c");
  });

  it("the choices are the groups with a flop, in the report's order, with their numbers", () => {
    const ch = boardChoices(FLOPS);
    expect(ch.every((c) => c.n > 0 && c.n === flopsMatching(FLOPS, c.filter).length)).toBe(true);
    const order = GROUPS.flatMap((by) => ORDER[by].map((key) => `${by}.${key}`));
    const ids = ch.map((c) => `${c.filter.by}.${c.filter.key}`);
    expect(ids).toEqual(order.filter((id) => ids.includes(id)));
    // every group that has a flop is offered
    for (const id of order) {
      const [by, key] = id.split(".") as [(typeof GROUPS)[number], string];
      expect(ids.includes(id)).toBe(flopsMatching(FLOPS, { by, key }).length > 0);
    }
  });

  it("a stored filter is checked before use", () => {
    expect(isBoardFilter({ by: "suit", key: "monotone" })).toBe(true);
    expect(isBoardFilter({ by: "suit", key: "purple" })).toBe(false);
    expect(isBoardFilter({ by: "colour", key: "monotone" })).toBe(false);
    expect(isBoardFilter(null)).toBe(false);
    expect(isBoardFilter("suit.monotone")).toBe(false);
  });
});

describe("the post-flop drill deals only flops of the chosen texture", () => {
  const DIR = path.resolve(__dirname, "../../../public/postflop");
  const cache = new Map<string, PfFlop>();
  const load = async (s: string, f: number) => {
    const k = `${s}/${f}`;
    if (!cache.has(k)) cache.set(k, decodeFlop(new Uint8Array(gunzipSync(readFileSync(path.join(DIR, s, `${f}.bin.gz`))))));
    return cache.get(k)!;
  };
  const CONFIG: PostConfig = { kind: "spot", scenario: "srp-btn-bb", hero: null, streets: [0, 1], rng: false, timer: 0, flop: null };
  const start = (config: Partial<PostConfig>, seed: number) =>
    createPostflopDrill({ config: { ...CONFIG, ...config }, repo: new MemoryRepo(), rnd: mulberry32(seed), now: () => 1_800_000_000_000, index: async () => PF_INDEX, flop: load }).start();

  it("spots and play-throughs come from the group's flops", async () => {
    for (const board of [{ by: "suit" as const, key: "monotone" }, { by: "paired" as const, key: "yes" }]) {
      const pool = flopsMatching(FLOPS, board);
      for (const kind of ["spot", "through"] as const)
        for (let seed = 1; seed <= 6; seed++) {
          const r = await start({ kind, board }, seed);
          expect(r).not.toBeNull();
          expect(pool).toContain(r!.flopIdx);
        }
    }
  });

  it("a fixed flop wins over the texture; no filter deals as before", async () => {
    const r = await start({ flop: 0, board: { by: "suit", key: "monotone" } }, 2);
    expect(r!.flopIdx).toBe(0);
    for (let seed = 1; seed <= 4; seed++) {
      const a = await start({ board: null }, seed);
      const b = await start({}, seed);
      expect(a!.flopIdx).toBe(b!.flopIdx);
      expect(a!.combo).toBe(b!.combo);
    }
  });
});
