// Checks a new set of postflop data before it replaces the shipped one (the data-publish skill), and writes the tables of
// docs/QUALITY.md §8 from the PC's summary. Nothing is written to disk.
//
//   node scripts/check-new-data.mjs <new index.json> <g1-summary.tsv> <dir with the files of the new postflop.tar> [first new flop]
//
// The shipped data is public/postflop: run it before the index.json there is replaced. Exit code 1 = do not ship.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { unpackFlop } from "../src/lib/postflop/unpack.ts";

/** exploitability a shipped flop may have, % of the pot (REFACTOR_PLAN, "目標") */
export const G1_TARGET = 0.3;
/** bytes of packed data at which to stop and ask (REFACTOR_PLAN 5-14; GitHub Pages takes 1 GB) */
export const SITE_LIMIT = 900e6;

const COLUMNS = ["scenario", "flop", "iterations", "g1Pct", "reached", "secsPerIteration"];

/** the rows of g1-summary.tsv (solver/scripts/pc-publish.sh) */
export function parseSummary(tsv) {
  const [head, ...lines] = tsv.split(/\r?\n/).filter((l) => l !== "");
  if (head !== COLUMNS.join("\t")) throw new Error(`unexpected columns in the summary: ${head}`);
  return lines.map((l) => {
    const [scenario, flop, iterations, g1, reached, secs] = l.split("\t");
    return { scenario, flop: Number(flop), iterations: Number(iterations), g1: Number(g1), reached: reached === "true", secs: Number(secs) };
  });
}

/**
 * The flops of `old` that have another build ID in `next` though the solution inside is the same, byte for byte: only the
 * form of the file changed (REFACTOR_PLAN 6-4). `shipped` and `packed` are the directories with the files of the two.
 */
export function onlyRepacked(old, next, shipped, packed) {
  const inside = (dir, key) => unpackFlop(gunzipSync(readFileSync(join(dir, `${key}.bin.gz`))));
  const changed = Object.keys(old.build).filter((key) => next.build[key] && next.build[key] !== old.build[key]);
  return new Set(changed.filter((key) => Buffer.compare(inside(shipped, key), inside(packed, key)) === 0));
}

/** everything that speaks against shipping `next` in place of `old`; empty = fine. `repacked`: see `onlyRepacked` */
export function problems({ old, next, rows, bytes, repacked = new Set() }) {
  const out = [];
  old.flops.forEach((f, i) => {
    if (next.flops[i] !== f) out.push(`flop ${i} was ${f} and is now ${next.flops[i]}: flops may only be added at the end`);
  });
  for (const s of old.scenarios) if (!next.scenarios.some((x) => x.id === s.id)) out.push(`scenario ${s.id} is gone`);
  for (const [key, id] of Object.entries(old.build)) if (next.build[key] && next.build[key] !== id && !repacked.has(key)) out.push(`${key} changed: build ${id} is now ${next.build[key]}`);

  const wanted = new Set(next.scenarios.flatMap((s) => next.flops.map((_, i) => `${s.id}/${i}`)));
  const byKey = new Map();
  for (const r of rows) byKey.set(`${r.scenario}/${r.flop}`, [...(byKey.get(`${r.scenario}/${r.flop}`) ?? []), r]);
  for (const key of new Set([...wanted, ...Object.keys(next.build), ...Object.keys(next.stats), ...byKey.keys()])) {
    if (!wanted.has(key)) {
      out.push(`${key} is not a flop of the index`);
      continue;
    }
    if (!next.build[key]) out.push(`${key} has no build ID`);
    const stats = next.stats[key];
    if (!stats) out.push(`${key} has no stats`);
    const found = byKey.get(key) ?? [];
    if (found.length !== 1) {
      out.push(found.length === 0 ? `${key} is not in the summary` : `${key} is in the summary ${found.length} times`);
      continue;
    }
    const { g1, reached } = found[0];
    if (!(g1 > 0 && g1 <= G1_TARGET)) out.push(`${key}: G1 is ${g1}%, not between 0 and ${G1_TARGET}%`);
    if (!reached) out.push(`${key} did not reach its target`);
    // the index holds the same number, rounded to three decimals
    if (stats && !(Math.abs(stats.exploit - g1) <= 0.00051)) out.push(`${key}: the index says ${stats.exploit}%, the summary ${g1}%`);
  }
  if (bytes > SITE_LIMIT) out.push(`${(bytes / 1e6).toFixed(0)} MB of data, more than ${SITE_LIMIT / 1e6} MB`);
  return out;
}

const pct = (x) => `${x.toFixed(4)}%`;
const count = (n) => n.toLocaleString("en-US");
const row = (cells) => `| ${cells.join(" | ")} |`;

/** one line per scenario: depth, pot / stack, G1 (max, mean), iterations, seconds per iteration, hours */
export function scenarioTable(next, rows) {
  const lines = next.scenarios.map((s) => {
    const r = rows.filter((x) => x.scenario === s.id);
    const it = r.map((x) => x.iterations).sort((a, b) => a - b);
    const secs = r.map((x) => x.secs);
    return row([
      `\`${s.id}\``,
      s.id.endsWith("-40bb") ? "40bb" : "100bb",
      `${s.pot} / ${s.stack}`,
      pct(Math.max(...r.map((x) => x.g1))),
      pct(r.reduce((a, x) => a + x.g1, 0) / r.length),
      [it[0], it[Math.floor(it.length / 2)], it[it.length - 1]].map(count).join(" / "),
      `${Math.min(...secs).toFixed(2)}〜${Math.max(...secs).toFixed(2)}`,
      (r.reduce((a, x) => a + x.iterations * x.secs, 0) / 3600).toFixed(1),
    ]);
  });
  return [row(["シナリオ", "深さ", "ポット / スタック（bb）", "G1 の最大", "G1 の平均", "反復数（最小 / 中央値 / 最大）", "秒/反復", "時間（h）"]), "|---|---:|---|---:|---:|---|---|---:|", ...lines].join("\n");
}

/** G1（iterations） per flop, one column per scenario, from flop number `from` */
export function flopTable(next, rows, from = 0) {
  const ids = next.scenarios.map((s) => s.id);
  const lines = next.flops.flatMap((f, i) => {
    if (i < from) return [];
    const cells = ids.map((id) => rows.find((r) => r.scenario === id && r.flop === i)).map((r) => (r ? `${pct(r.g1)}（${count(r.iterations)}）` : "—"));
    return [row([i, f, ...cells])];
  });
  return [row(["#", "フロップ", ...ids.map((id) => `\`${id}\``)]), `|---:|---|${"---:|".repeat(ids.length)}`, ...lines].join("\n");
}

/** bytes of a file, or of every file under a directory */
const bytesOf = (p) => (statSync(p).isDirectory() ? readdirSync(p).reduce((a, x) => a + bytesOf(join(p, x)), 0) : statSync(p).size);

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [index, summary, packed, from] = process.argv.slice(2);
  if (!packed) {
    console.error("usage: node scripts/check-new-data.mjs <new index.json> <g1-summary.tsv> <dir with the files of the new postflop.tar> [first new flop]");
    process.exit(2);
  }
  const shipped = resolve(import.meta.dirname, "../public/postflop");
  const old = JSON.parse(readFileSync(join(shipped, "index.json"), "utf8"));
  const next = JSON.parse(readFileSync(index, "utf8"));
  const rows = parseSummary(readFileSync(summary, "utf8"));
  const bytes = bytesOf(packed);
  const repacked = onlyRepacked(old, next, shipped, packed);
  const bad = problems({ old, next, rows, bytes, repacked });
  if (repacked.size) console.log(`${repacked.size} flops have a new build ID and the same solution inside: only the form of the file changed`);
  console.log(`${next.flops.length} flops x ${next.scenarios.length} scenarios (${rows.length} solutions), ${(bytes / 1e6).toFixed(1)} MB, highest G1 ${pct(Math.max(...rows.map((r) => r.g1)))}`);
  console.log(`${scenarioTable(next, rows)}\n\n${flopTable(next, rows, from === undefined ? old.flops.length : Number(from))}\n`);
  for (const b of bad) console.log(`NG  ${b}`);
  console.log(bad.length ? `${bad.length} problems: do not ship` : "OK: every check passed");
  process.exit(bad.length ? 1 : 0);
}
