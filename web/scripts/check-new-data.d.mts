export interface G1Row {
  scenario: string;
  flop: number;
  iterations: number;
  g1: number;
  reached: boolean;
  secs: number;
}
export interface DataIndex {
  flops: string[];
  scenarios: { id: string; pot: number; stack: number }[];
  stats: Record<string, { exploit: number }>;
  build: Record<string, string>;
}
export const G1_TARGET: number;
export const SITE_LIMIT: number;
export function parseSummary(tsv: string): G1Row[];
export function onlyRepacked(old: DataIndex, next: DataIndex, shipped: string, packed: string): Set<string>;
export function problems(x: { old: DataIndex; next: DataIndex; rows: G1Row[]; bytes: number; repacked?: Set<string> }): string[];
export function scenarioTable(next: DataIndex, rows: G1Row[]): string;
export function flopTable(next: DataIndex, rows: G1Row[], from?: number): string;
