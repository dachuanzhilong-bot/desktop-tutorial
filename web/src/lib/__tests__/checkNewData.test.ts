/** the check of a new set of postflop data before it replaces the shipped one (scripts/check-new-data.mjs, REFACTOR_PLAN 5-14) */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { flopTable, G1Row, onlyRepacked, parseSummary, problems, scenarioTable, SITE_LIMIT } from "../../../scripts/check-new-data.mjs";
import type { DataIndex } from "../../../scripts/check-new-data.mjs";
import { PF_INDEX } from "../postflop/loader";

const make = (flops: string[]): DataIndex => {
  const ids = ["a", "b"];
  const keys = ids.flatMap((s) => flops.map((_, i) => `${s}/${i}`));
  return {
    flops,
    scenarios: ids.map((id) => ({ id, pot: 5.5, stack: 97.5 })),
    stats: Object.fromEntries(keys.map((k) => [k, { exploit: 0.25 }])),
    build: Object.fromEntries(keys.map((k) => [k, `id-${k}`])),
  };
};
const rowsOf = (ix: DataIndex): G1Row[] =>
  ix.scenarios.flatMap((s) => ix.flops.map((_, flop) => ({ scenario: s.id, flop, iterations: 500, g1: 0.25, reached: true, secs: 2 })));

const OLD = make(["As 7d 2c", "Kd 8s 3c"]);
const NEXT = make([...OLD.flops, "As Qs 8h"]);
const good = () => ({ old: OLD, next: structuredClone(NEXT), rows: rowsOf(NEXT), bytes: 700e6 });

describe("a new set of postflop data", () => {
  it("is fine when flops were only added and every one reached the target", () => {
    expect(problems(good())).toEqual([]);
  });

  it("an old flop that moved, changed or went missing is named", () => {
    const moved = good();
    moved.next.flops = ["Kd 8s 3c", "As 7d 2c", "As Qs 8h"];
    expect(problems(moved).join("\n")).toMatch(/flop 0 .*As 7d 2c.*Kd 8s 3c/);
    const changed = good();
    changed.next.build["b/1"] = "other";
    expect(problems(changed)).toEqual([expect.stringMatching(/b\/1.*id-b\/1.*other/)]);
    const gone = good();
    delete gone.next.build["a/2"];
    expect(problems(gone)).toEqual([expect.stringMatching(/a\/2.*build/)]);
  });

  it("an old flop whose file only changed its form is fine: the solution inside is compared", () => {
    const fixture = (name: string) => readFileSync(path.resolve(__dirname, "fixtures", name));
    const dir = mkdtempSync(path.join(tmpdir(), "tessera-new-data-"));
    const put = (key: string, bytes: Uint8Array) => {
      mkdirSync(path.dirname(path.join(dir, key)), { recursive: true });
      writeFileSync(path.join(dir, `${key}.bin.gz`), gzipSync(bytes));
    };
    // the same flop, before and after packing (REFACTOR_PLAN 6-4); another flop
    for (const key of ["old/a/0", "old/a/1", "old/b/0"]) put(key, fixture("tsp1-v3-e2e.bin"));
    put("new/a/0", fixture("tspk-e2e.bin"));
    put("new/a/1", fixture("tsp1-v3.bin"));
    const x = good();
    x.next.build["a/0"] = "packed";
    x.next.build["a/1"] = "solved again";
    const repacked = onlyRepacked(x.old, x.next, path.join(dir, "old"), path.join(dir, "new"));
    rmSync(dir, { recursive: true });
    expect(repacked).toEqual(new Set(["a/0"])); // b/0 kept its build ID: its new file is not even looked at
    expect(problems({ ...x, repacked })).toEqual([expect.stringMatching(/a\/1 changed.*id-a\/1.*solved again/)]);
  });

  it("a flop that is above the target, not finished, zero, missing or twice in the summary is named", () => {
    const edit = (f: (r: G1Row[]) => G1Row[]) => {
      const x = good();
      return problems({ ...x, rows: f(x.rows) });
    };
    const change = (x: Partial<G1Row>) => (r: G1Row[]) => r.map((y, i) => (i === 2 ? { ...y, ...x } : y));
    expect(edit(change({ g1: 0.31 })).join()).toMatch(/a\/2.*0\.31/);
    expect(edit(change({ reached: false })).join()).toMatch(/a\/2.*target/);
    // a broken number in the PC's memory once wrote 0.0000% (docs/QUALITY.md §8)
    expect(edit(change({ g1: 0 })).join()).toMatch(/a\/2.*0/);
    expect(edit(change({ g1: NaN })).join()).toMatch(/a\/2/);
    // the index was written from other solutions than the summary
    expect(edit(change({ g1: 0.2 })).join()).toMatch(/a\/2.*0\.25/);
    expect(edit((r) => r.slice(1)).join()).toMatch(/a\/0.*summary/);
    expect(edit((r) => [...r, r[0]]).join()).toMatch(/a\/0.*2/);
  });

  it("stops at the size the site may have", () => {
    expect(problems({ ...good(), bytes: SITE_LIMIT + 1 }).join()).toMatch(/MB/);
  });

  it("reads the PC's summary", () => {
    const tsv = "scenario\tflop\titerations\tg1Pct\treached\tsecsPerIteration\nsrp-btn-bb\t21\t750\t0.2626\ttrue\t4.08\n3bp-btn-bb\t3\t375\t0.31\tfalse\t0.6\n";
    expect(parseSummary(tsv)).toEqual([
      { scenario: "srp-btn-bb", flop: 21, iterations: 750, g1: 0.2626, reached: true, secs: 4.08 },
      { scenario: "3bp-btn-bb", flop: 3, iterations: 375, g1: 0.31, reached: false, secs: 0.6 },
    ]);
    expect(() => parseSummary("flop\tscenario\n1\ta\n")).toThrow(/columns/);
  });
});

describe("the tables of docs/QUALITY.md §8", () => {
  const root = path.resolve(__dirname, "../../../..");
  const quality = readFileSync(path.join(root, "docs/QUALITY.md"), "utf8");
  const shipped = PF_INDEX as unknown as DataIndex;
  // the PC's records of the 252 solutions of 2026-12-14
  const rows: G1Row[] = shipped.scenarios.flatMap((s) =>
    shipped.flops.slice(0, 21).map((_, flop) => {
      const j = JSON.parse(readFileSync(path.join(root, `solver/exp-results/pc-2026-12-14/3-5-regen/${s.id}/${flop}.g1.json`), "utf8")) as { iterations: number; g1Pct: number; reached: boolean; secsPerIteration: number };
      return { scenario: s.id, flop, iterations: j.iterations, g1: j.g1Pct, reached: j.reached, secs: j.secsPerIteration };
    }),
  );
  const cells = (line: string) => line.split("|").slice(1, -1).map((x) => x.trim());

  it("per scenario: the numbers of the table written by hand on 2026-12-14", () => {
    const made = scenarioTable(shipped, rows).split("\n").slice(2).map(cells);
    expect(made).toHaveLength(12);
    for (const row of made) {
      const line = quality.split("\n").find((l) => l.startsWith(`| ${row[0]}（3-4） |`) || l.startsWith(`| ${row[0]} | ${row[1]} |`));
      expect(line, row[0]).toBeDefined();
      expect(row.slice(1), row[0]).toEqual(cells(line!).slice(1));
    }
  });

  it("per flop: one column per scenario, from the first new flop", () => {
    const table = flopTable(shipped, rows, 19).split("\n");
    expect(table).toHaveLength(4);
    expect(cells(table[0]).slice(0, 3)).toEqual(["#", "フロップ", "`srp-btn-bb`"]);
    const at = cells(table[0]).indexOf("`srp-sb-bb`");
    expect(cells(table[2])[at]).toBe("0.2805%（875）");
    expect(cells(table[3])[at]).toBe("0.2294%（750）");
  });
});
