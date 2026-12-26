/**
 * Flop files in the packed form (`TSPK`, docs/03; REFACTOR_PLAN 6-4): the app opens them with the solver's own code.  The
 * fixtures are the same flop in both forms, written by the solver (`tsp1-v3-e2e.bin`; `tspk-e2e.bin` by
 * `the_apps_fixture_is_what_this_packs` in solver/src/packed.rs).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeFlop } from "../postflop/decode";
import { flopBuild, loadFlop } from "../postflop/loader";
import { unpackFlop } from "../postflop/unpack";

const fixture = (name: string) => new Uint8Array(readFileSync(path.resolve(__dirname, "fixtures", name)));
const plain = fixture("tsp1-v3-e2e.bin");
const packed = fixture("tspk-e2e.bin");
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

describe("a flop file in the packed form", () => {
  it("opens to the bytes that were packed", () => {
    expect(packed.length).toBeLessThan(plain.length / 2);
    expect(same(unpackFlop(packed), plain)).toBe(true);
  });

  it("is told from a plain one, which stays as it is", () => {
    expect(unpackFlop(plain)).toBe(plain);
  });

  it("gives bytes of their own, which a worker can hand over", () => {
    const file = unpackFlop(packed);
    expect(file.buffer.byteLength).toBe(file.length);
    expect(structuredClone(file, { transfer: [file.buffer] }).length).toBe(plain.length);
  });

  it("is refused when it is damaged, and the next one opens again", () => {
    const changed = packed.slice();
    changed[changed.length >> 1] ^= 1;
    expect(() => unpackFlop(changed)).toThrow("flop file damaged");
    expect(() => unpackFlop(packed.slice(0, 5000))).toThrow("flop file damaged");
    expect(same(unpackFlop(packed), plain)).toBe(true);
  });
});

describe("the loader", () => {
  afterEach(() => vi.unstubAllGlobals());

  // no Web Worker here: the page itself fetches and opens the file
  it("reads a packed file and a plain one", async () => {
    for (const [n, file] of [packed, plain].entries()) {
      vi.stubGlobal("fetch", async () => new Response(gzipSync(file)));
      const { nodes, build } = await loadFlop("srp-btn-bb", n);
      expect(build).toBe(flopBuild("srp-btn-bb", n));
      expect(nodes.length).toBe(decodeFlop(plain).nodes.length);
      expect(nodes[0].data).toEqual(decodeFlop(plain).nodes[0].data);
    }
  });
});
