/** the aggregate report's metrics and texture filter (lib/postflop/report.ts; REFACTOR_PLAN 5-9, docs/17 G11), on the shipped index */
import { describe, expect, it } from "vitest";
import { parseBoard } from "../postflop/combos";
import { PF_INDEX } from "../postflop/loader";
import type { FlopStats } from "../postflop/loader";
import { filterActive, GROUPS, groupAverages, isSizeMetric, keyOf, matchesFilter, METRICS, metricOf, metricsFor, ORDER, potPct, sideOf, sizeOf } from "../postflop/report";
import type { Metric, SizeMetric, TexFilter } from "../postflop/report";
import { textureOf } from "../postflop/texture";

const flops = PF_INDEX.flops.map((f, i) => ({ i, tex: textureOf(parseBoard(f)) }));
const statsOf = (scenario: string) => PF_INDEX.flops.map((_, i) => PF_INDEX.stats[`${scenario}/${i}`]);

describe("the metrics of a scenario", () => {
  it.each(PF_INDEX.scenarios.map((s) => [s.id, s.pot]))("%s: every bet size of the root, OOP's then IP's, between the frequencies and the equity", (id, pot) => {
    const stats = statsOf(id).filter((s): s is FlopStats => !!s);
    expect(stats.length).toBeGreaterThan(0);
    const ms = metricsFor(stats, pot);
    const sizes = (side: "oop" | "ip") =>
      [...new Set(stats.flatMap((s) => ((side === "oop" ? s.oopActs : s.ipActs) ?? []).filter(([k]) => k >= 2).map(([, a]) => a)))].sort((a, b) => a - b);
    expect(sizes("oop").length).toBeGreaterThan(0);
    const big = sizes("ip").filter((a) => a / pot >= 0.5).length > 1 ? ["ipBigBet"] : [];
    expect(ms).toEqual(["oopCheck", "oopBet", ...sizes("oop").map((a) => `oop@${a}`), "eqOop", "ipBet", ...sizes("ip").map((a) => `ip@${a}`), ...big, "eqIp"]);
    for (const m of METRICS) if (m !== "ipBigBet") expect(ms).toContain(m);
    // OOP's first, then IP's
    expect(ms.map(sideOf)).toEqual([...ms.filter((m) => sideOf(m) === "oop").map(() => "oop"), ...ms.filter((m) => sideOf(m) === "ip").map(() => "ip")]);
  });

  it("IP's large-bet frequency only when it adds up more than one size", () => {
    const acts: [number, number][] = [
      [1, 0],
      [2, 1.75],
      [2, 4.25],
      [2, 8],
    ];
    const s: FlopStats = { eqOop: 0.4, eqIp: 0.6, exploit: 0, oopActs: acts, oop: [1, 0, 0, 0], ipActs: acts, ipVsCheck: [0.1, 0.2, 0.3, 0.4] };
    expect(metricsFor([s], 5.5)).toContain("ipBigBet");
    expect(metricOf("ipBigBet", s, 5.5)).toBeCloseTo(0.7, 9);
    // the shipped sizes (REFACTOR_PLAN 3-4 plan sizes): two of them are large, the large-bet frequency adds them up
    const shipped = statsOf("srp-btn-bb");
    expect(metricsFor(shipped, 5.5)).toContain("ipBigBet");
    for (const x of shipped) if (x) expect(metricOf("ipBigBet", x, 5.5)).toBeCloseTo(metricOf("ip@4.25", x, 5.5)! + metricOf("ip@7", x, 5.5)!, 9);
  });

  it("the sizes of the shipped data: a third, three quarters and one and a quarter of the pot", () => {
    expect(metricsFor(statsOf("srp-btn-bb"), 5.5).filter(isSizeMetric)).toEqual(["oop@1.75", "oop@4.25", "oop@7", "ip@1.75", "ip@4.25", "ip@7"]);
    const sc = PF_INDEX.scenarios.find((s) => s.id === "srp-btn-bb")!;
    expect(potPct(1.75, sc.pot)).toBe(32);
    expect(potPct(4.25, sc.pot)).toBe(77);
    expect(potPct(7, sc.pot)).toBe(127);
    expect(sizeOf("ip@4.25")).toEqual({ side: "ip", amount: 4.25 });
    expect(potPct(7.5, 22.5)).toBe(33);
  });

  it("no metrics of sizes without the actions in the index", () => {
    expect(metricsFor([undefined, { eqOop: 0.4, eqIp: 0.6, exploit: 0 }], 5.5)).toEqual(["oopCheck", "oopBet", "eqOop", "ipBet", "eqIp"]);
  });
});

describe("the size metrics on every solved flop", () => {
  for (const sc of PF_INDEX.scenarios) {
    it(`${sc.id}: each side's check and sizes add up to 1; the large sizes add up to the large-bet frequency`, () => {
      const stats = statsOf(sc.id);
      const ms = metricsFor(stats, sc.pot);
      const oopSizes = ms.filter((m): m is SizeMetric => isSizeMetric(m) && sizeOf(m).side === "oop");
      const ipSizes = ms.filter((m): m is SizeMetric => isSizeMetric(m) && sizeOf(m).side === "ip");
      for (const s of stats) {
        if (!s) continue;
        const v = (m: Metric) => metricOf(m, s, sc.pot)!;
        for (const m of ms) {
          expect(v(m), m).not.toBeNull();
          expect(v(m)).toBeGreaterThanOrEqual(0);
          expect(v(m)).toBeLessThanOrEqual(1);
        }
        // the index keeps 4 decimals of each frequency
        expect(v("oopCheck") + oopSizes.reduce((a, m) => a + v(m), 0)).toBeCloseTo(1, 2);
        expect(oopSizes.reduce((a, m) => a + v(m), 0)).toBeCloseTo(v("oopBet"), 3);
        expect(ipSizes.reduce((a, m) => a + v(m), 0)).toBeCloseTo(v("ipBet"), 3);
        expect(ipSizes.filter((m) => sizeOf(m).amount / sc.pot >= 0.5).reduce((a, m) => a + v(m), 0)).toBeCloseTo(metricOf("ipBigBet", s, sc.pot)!, 9);
        expect(v("eqOop")).toBe(s.eqOop);
        expect(v("eqIp")).toBe(s.eqIp);
      }
    });
  }

  it("a size the flop was not solved with, or a flop without stats, has no value", () => {
    const s = PF_INDEX.stats["srp-btn-bb/0"];
    expect(metricOf("oop@3", s, 5.5)).toBeNull();
    expect(metricOf("ip@1.75", { ...s, ipActs: undefined }, 5.5)).toBeNull();
    expect(metricOf("eqOop", undefined, 5.5)).toBeNull();
    expect(metricOf("oop@1.75", s, 5.5)).toBe(s.oop![1]);
    expect(metricOf("ip@4.25", s, 5.5)).toBe(s.ipVsCheck![2]);
  });
});

describe("the texture filter", () => {
  it("no filter keeps every flop", () => {
    expect(filterActive({})).toBe(false);
    expect(flops.filter((f) => matchesFilter({}, f.tex))).toHaveLength(PF_INDEX.flops.length);
  });

  it("a combination keeps the flops with every chosen texture, and only those", () => {
    let seen = 0;
    for (const suit of ORDER.suit)
      for (const paired of ORDER.paired) {
        const f: TexFilter = { suit, paired };
        expect(filterActive(f)).toBe(true);
        const kept = flops.filter((x) => matchesFilter(f, x.tex));
        expect(kept.length).toBe(flops.filter((x) => x.tex.suit === suit && (x.tex.paired ? "yes" : "no") === paired).length);
        seen += kept.length;
      }
    // the combinations of two dimensions split the flops without overlap
    expect(seen).toBe(PF_INDEX.flops.length);
    // "paired and rainbow": the shipped data has some (KsKd5c, 8c8d3s, 5c5d2h)
    const pairedRainbow = flops.filter((x) => matchesFilter({ paired: "yes", suit: "rainbow" }, x.tex));
    expect(pairedRainbow.length).toBeGreaterThan(0);
    for (const x of pairedRainbow) expect(x.tex.paired && x.tex.suit === "rainbow").toBe(true);
  });

  it("a combination with no flop keeps nothing", () => {
    // a monotone flop cannot be paired
    expect(flops.filter((x) => matchesFilter({ suit: "monotone", paired: "yes" }, x.tex))).toHaveLength(0);
  });

  it("averages by group over the kept flops are those of the kept flops alone", () => {
    const sc = PF_INDEX.scenarios[0];
    const f: TexFilter = { paired: "no" };
    const rows = flops.filter((x) => matchesFilter(f, x.tex)).map((x) => ({ tex: x.tex, v: metricOf("oop@1.75", PF_INDEX.stats[`${sc.id}/${x.i}`], sc.pot) }));
    for (const g of GROUPS) {
      const avgs = groupAverages(rows, g);
      expect(avgs.reduce((a, x) => a + x.n, 0)).toBe(rows.filter((r) => r.v !== null).length);
      for (const a of avgs) {
        const vs = rows.filter((r) => keyOf(g, r.tex) === a.key && r.v !== null).map((r) => r.v!);
        expect(a.avg).toBeCloseTo(vs.reduce((x, y) => x + y, 0) / vs.length, 12);
      }
    }
    expect(groupAverages(rows, "paired").map((a) => a.key)).toEqual(["no"]);
  });
});
