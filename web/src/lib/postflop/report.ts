import type { FlopStats } from "./loader";
import type { Texture } from "./texture";

export type GroupBy = "high" | "suit" | "connect" | "paired";
/** the metrics every scenario has */
export type BaseMetric = "oopCheck" | "oopBet" | "ipBet" | "ipBigBet" | "eqIp" | "eqOop";
/**
 * how often one bet size of the root is chosen (REFACTOR_PLAN 5-9, docs/17 G11): `oop@<amount>` is OOP's first action,
 * `ip@<amount>` IP's after OOP checks; the amount is in bb as in the index (`oopActs` / `ipActs`)
 */
export type SizeMetric = `oop@${number}` | `ip@${number}`;
export type Metric = BaseMetric | SizeMetric;
export const GROUPS: GroupBy[] = ["high", "suit", "connect", "paired"];
export const METRICS: BaseMetric[] = ["oopCheck", "oopBet", "ipBet", "ipBigBet", "eqIp", "eqOop"];
export const ORDER: Record<GroupBy, string[]> = {
  high: ["A", "K", "Q", "J", "T", "low"],
  suit: ["rainbow", "twotone", "monotone"],
  connect: ["dry", "semi", "wet"],
  paired: ["no", "yes"],
};

export function keyOf(g: GroupBy, t: Texture): string {
  return g === "high" ? t.high : g === "suit" ? t.suit : g === "connect" ? t.connect : t.paired ? "yes" : "no";
}

/** a bet (kind 2 and above: bet, raise, all-in) of the root actions */
const isBet = (kind: number) => kind >= 2;

export function isSizeMetric(m: Metric): m is SizeMetric {
  return m.startsWith("oop@") || m.startsWith("ip@");
}

/** the side and the amount (bb) of a size metric */
export function sizeOf(m: SizeMetric): { side: "oop" | "ip"; amount: number } {
  const [side, amount] = m.split("@");
  return { side: side as "oop" | "ip", amount: Number(amount) };
}

/** the bet size as a share of the pot, in whole percent (1.75 into 5.5 → 32) */
export const potPct = (amount: number, pot: number): number => Math.round((amount / pot) * 100);

/** whose number a metric is */
export function sideOf(m: Metric): "oop" | "ip" {
  if (isSizeMetric(m)) return sizeOf(m).side;
  return m === "oopCheck" || m === "oopBet" || m === "eqOop" ? "oop" : "ip";
}

/**
 * The metrics to offer for a scenario, OOP's then IP's: the frequencies, each bet size found in its flops (smallest
 * first) and the range equity. Sizes come from the data, so a scenario solved with other sizes gets its own. IP's
 * large-bet frequency (every size of half the pot or more) is offered only when more than one size is that large:
 * with one, it is that size's frequency.
 */
export function metricsFor(stats: (FlopStats | undefined)[], pot: number): Metric[] {
  const amounts = (side: "oop" | "ip") => {
    const all = new Set<number>();
    for (const s of stats) for (const [kind, amount] of (side === "oop" ? s?.oopActs : s?.ipActs) ?? []) if (isBet(kind)) all.add(amount);
    return [...all].sort((a, b) => a - b);
  };
  const ip = amounts("ip");
  const big: Metric[] = ip.filter((a) => a / pot >= 0.5).length > 1 ? ["ipBigBet"] : [];
  return ["oopCheck", "oopBet", ...amounts("oop").map((a) => `oop@${a}` as SizeMetric), "eqOop", "ipBet", ...ip.map((a) => `ip@${a}` as SizeMetric), ...big, "eqIp"];
}

/** one number (0..1) per flop for the chosen metric, or null when the solution lacks it */
export function metricOf(m: Metric, s: FlopStats | undefined, pot: number): number | null {
  if (!s) return null;
  const big = (acts: [number, number][] | undefined, mix: number[] | undefined) => {
    if (!acts || !mix) return null;
    let v = 0;
    acts.forEach(([kind, amount], i) => {
      if (isBet(kind) && amount / pot >= 0.5) v += mix[i];
    });
    return v;
  };
  if (isSizeMetric(m)) {
    const { side, amount } = sizeOf(m);
    const acts = side === "oop" ? s.oopActs : s.ipActs;
    const mix = side === "oop" ? s.oop : s.ipVsCheck;
    if (!acts || !mix) return null;
    const i = acts.findIndex(([kind, a]) => isBet(kind) && a === amount);
    return i < 0 ? null : mix[i];
  }
  switch (m) {
    case "oopCheck":
      return s.oop ? s.oop[0] : null;
    case "oopBet":
      return s.oop ? 1 - s.oop[0] : null;
    case "ipBet":
      return s.ipVsCheck ? 1 - s.ipVsCheck[0] : null;
    case "ipBigBet":
      return big(s.ipActs, s.ipVsCheck);
    case "eqIp":
      return s.eqIp;
    case "eqOop":
      return s.eqOop;
  }
}

/** a combination of textures to keep ("paired and two-tone"); a dimension left out keeps every flop */
export type TexFilter = Partial<Record<GroupBy, string>>;

export function matchesFilter(f: TexFilter, t: Texture): boolean {
  return GROUPS.every((g) => f[g] === undefined || keyOf(g, t) === f[g]);
}

export const filterActive = (f: TexFilter): boolean => GROUPS.some((g) => f[g] !== undefined);

export interface GroupAvg {
  key: string;
  n: number;
  avg: number;
}

export function groupAverages(rows: { tex: Texture; v: number | null }[], g: GroupBy): GroupAvg[] {
  const m = new Map<string, number[]>();
  for (const r of rows) {
    if (r.v === null) continue;
    const k = keyOf(g, r.tex);
    (m.get(k) ?? m.set(k, []).get(k)!).push(r.v);
  }
  return ORDER[g].filter((k) => m.has(k)).map((k) => ({ key: k, n: m.get(k)!.length, avg: m.get(k)!.reduce((a, b) => a + b, 0) / m.get(k)!.length }));
}
