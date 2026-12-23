// Packs solver output (raw .bin + manifest.json) into gzip files under public/solutions/<id>/
// and writes public/solutions/index.json (used by the service worker to precache for offline use).
// Both index.json files get the build IDs of the packed files (scripts/build-id.mjs).
//
//   node scripts/pack-solutions.mjs [../solver/out]
import { gzipSync } from "node:zlib";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { stampSolutions } from "./build-id.mjs";
import { packPostflop } from "./pack-postflop.mjs";

const src = resolve(process.argv[2] ?? "../solver/out");
const dst = resolve("public/solutions");
mkdirSync(dst, { recursive: true });

/**
 * What the app's catalog (lib/solution/catalog.ts) knows of a solution without opening it, taken from its manifest:
 *   game     "cash", or "mtt" when the manifest says so (REFACTOR_PLAN 5-13: antes, chip EV); a cash manifest has no field
 *   players  number of seats (manifest.players: the seat names)
 *   stack    effective stack in bb (manifest.stack)
 *   rake     the rake it was solved with (manifest.rake, REFACTOR_PLAN 3-2: {pct, cap}); only when the manifest has one,
 *            so a solution without rake gets the entry it had before rake existed
 *   ante     the antes of all the seats together in bb (manifest.ante), only for "mtt"
 */
function catalogEntry(manifest) {
  if (!Array.isArray(manifest.players) || !manifest.players.length) throw new Error(`manifest ${manifest.id}: no players`);
  if (typeof manifest.stack !== "number" || !(manifest.stack > 0)) throw new Error(`manifest ${manifest.id}: no stack`);
  const game = manifest.game ?? "cash";
  if (game !== "cash" && game !== "mtt") throw new Error(`manifest ${manifest.id}: unknown game ${JSON.stringify(manifest.game)}`);
  if (game === "mtt" ? !(typeof manifest.ante === "number" && manifest.ante > 0) : manifest.ante !== undefined)
    throw new Error(`manifest ${manifest.id}: a ${game} solution with ante ${JSON.stringify(manifest.ante)}`);
  const entry = { game, players: manifest.players.length, stack: manifest.stack };
  if (game === "mtt") entry.ante = manifest.ante;
  if (manifest.rake !== undefined) {
    const { pct, cap } = manifest.rake;
    if (!(typeof pct === "number" && pct > 0 && pct < 100) || !(cap === null || (typeof cap === "number" && cap >= 0)))
      throw new Error(`manifest ${manifest.id}: bad rake ${JSON.stringify(manifest.rake)}`);
    entry.rake = { pct, cap };
  }
  return entry;
}

const index = { version: 1, solutions: [] };
for (const id of readdirSync(src, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
  const dir = join(src, id);
  if (!existsSync(join(dir, "manifest.json"))) continue;
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (manifest.id !== id) throw new Error(`${dir}: the manifest says it is ${manifest.id}`);
  const out = join(dst, id);
  mkdirSync(out, { recursive: true });
  const files = [];
  for (const f of readdirSync(dir)) {
    const raw = readFileSync(join(dir, f));
    const name = f + ".gz";
    writeFileSync(join(out, name), gzipSync(raw, { level: 9 }));
    files.push(`/solutions/${id}/${name}`);
  }
  index.solutions.push({ id, files, ...catalogEntry(manifest) });
  console.log(`packed ${id}: ${files.length} files`);
}
writeFileSync(join(dst, "index.json"), JSON.stringify(index));
for (const s of stampSolutions(dst).solutions) console.log(`build ${s.id}: ${s.build}`);

// ---- postflop: out/postflop/<scenario>/<n>.bin  ->  public/postflop/<scenario>/<n>.bin.gz  (+ index.json as is)
const pfSrc = resolve(process.argv[3] ?? "../solver/out/postflop");
if (existsSync(join(pfSrc, "index.json"))) {
  const { files, bytes } = packPostflop(pfSrc, resolve("public/postflop"));
  console.log(`packed postflop: ${files} files, ${(bytes / 1e6).toFixed(2)} MB gzip`);
}
