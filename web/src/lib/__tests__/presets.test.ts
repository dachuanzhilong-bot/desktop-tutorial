/** saved practice setups (lib/storage/presets.ts; REFACTOR_PLAN 5-7, docs/17 G2) */
import { describe, expect, it } from "vitest";
import { mergeMeta } from "../storage/metaMerge";
import { MemoryRepo } from "../storage/memory";
import { addPreset, mergePresets, postConfigOf, PRESET_NAME_MAX, PRESETS_KEY, PRESETS_MAX, readPresets, removePreset, sanitizePresets } from "../storage/presets";
import type { PracticePreset } from "../storage/presets";

const PRE: PracticePreset = {
  id: "a",
  name: "BTN のオープン",
  created: 100,
  ts: 100,
  solution: "cash6max-40bb",
  start: { type: "pre", config: { mode: "spot", filter: { seats: [3], spots: ["rfi"], hands: "all", mixedOnly: true, flatten: 0.55 }, rng: false, timer: 10 } },
};
const POST: PracticePreset = {
  id: "b",
  name: "モノトーン",
  created: 200,
  ts: 200,
  solution: null,
  start: { type: "post", config: { kind: "spot", scenario: "srp-btn-bb", hero: 1, streets: [0, 1], rng: true, timer: 0, flop: null, board: { by: "suit", key: "monotone" } } },
};

describe("reading saved setups", () => {
  it("valid setups come back as saved, newest first", () => {
    expect(sanitizePresets([PRE, POST])).toEqual([POST, PRE]);
  });

  it("anything that is not a list of setups reads as none", () => {
    for (const v of [undefined, null, 3, "x", {}, { a: PRE }]) expect(sanitizePresets(v)).toEqual([]);
  });

  it("broken entries are left out, the others kept", () => {
    const bad = [
      { ...PRE, id: "" },
      { ...PRE, name: "   " },
      { ...PRE, ts: Number.NaN },
      { ...PRE, start: { type: "pre", config: { ...PRE.start.config, mode: "quiz" } } },
      { ...POST, start: { type: "post", config: { ...POST.start.config, scenario: "" } } },
      { ...POST, start: { type: "other", config: {} } },
      null,
      "preset",
    ];
    expect(sanitizePresets([...bad, PRE]).map((p) => p.id)).toEqual(["a"]);
  });

  it("odd fields are mended or dropped: the setup still starts", () => {
    const odd = {
      ...PRE,
      name: `  ${"x".repeat(80)}  `,
      created: undefined,
      extra: "dropped",
      start: { type: "pre", config: { mode: "hand", filter: { seats: [3, 3, 99, -1, 1.5], spots: ["rfi", "nope"], hands: "weird", mixedOnly: "yes", flatten: 7 }, rng: "x", timer: 999, fixed: [{ nodeId: 1, hand: 2 }] } },
    };
    const [p] = sanitizePresets([odd]);
    expect(p.name).toHaveLength(PRESET_NAME_MAX);
    expect(p.created).toBe(PRE.ts);
    expect(p).not.toHaveProperty("extra");
    expect(p.start).toEqual({ type: "pre", config: { mode: "hand", filter: { seats: [3], spots: ["rfi"], hands: "all", mixedOnly: false, flatten: 0.55 }, rng: false, timer: 0 } });

    const post = sanitizePresets([{ ...POST, solution: "cash6max-100bb", start: { type: "post", config: { ...POST.start.config, hero: 5, streets: [2, 2, 7], flop: 2, board: { by: "suit", key: "purple" }, heroClass: 3 } } }])[0];
    expect(post.solution).toBeNull();
    expect(post.start).toEqual({ type: "post", config: { ...POST.start.config, hero: null, streets: [2], flop: null, board: null } });
    // one flop, by its board: the kind of board is not used with it
    const one = sanitizePresets([{ ...POST, start: { type: "post", config: { ...POST.start.config, flop: " Qs Jd 6s " } } }])[0];
    expect(one.start.config).toMatchObject({ flop: "Qs Jd 6s", board: null });
    // no street left: every street
    expect(sanitizePresets([{ ...POST, start: { type: "post", config: { ...POST.start.config, streets: [] } } }])[0].start.config).toMatchObject({ streets: [0, 1, 2] });
  });
});

describe("answering with the sizes grouped (REFACTOR_PLAN 5-2) in a saved setup", () => {
  it("a setup saved before it (no grouped) reads as not grouped; grouped: true comes back; anything else is dropped", () => {
    // the setups above are of the shape before 5-2
    for (const p of sanitizePresets([PRE, POST])) expect(p.start.config).not.toHaveProperty("grouped");
    const on = sanitizePresets([
      { ...PRE, start: { type: "pre", config: { ...PRE.start.config, grouped: true } } },
      { ...POST, start: { type: "post", config: { ...POST.start.config, grouped: true } } },
    ]);
    for (const p of on) expect(p.start.config).toMatchObject({ grouped: true });
    const odd = sanitizePresets([
      { ...PRE, start: { type: "pre", config: { ...PRE.start.config, grouped: "yes" } } },
      { ...POST, start: { type: "post", config: { ...POST.start.config, grouped: false } } },
    ]);
    for (const p of odd) expect(p.start.config).not.toHaveProperty("grouped");
  });

  it("a grouped post-flop setup starts grouped", () => {
    const c = { ...(POST.start.config as Extract<PracticePreset["start"], { type: "post" }>["config"]), grouped: true };
    expect(postConfigOf(c, ["srp-btn-bb"], ["Qs Jd 6s"])).toMatchObject({ grouped: true });
  });
});

describe("starting a post-flop setup in today's data", () => {
  const cfg = (start: PracticePreset["start"]) => (start.type === "post" ? start.config : null)!;
  const FLOPS = ["As 7d 2c", "Qs Jd 6s", "Td 9d 8d"];

  it("finds the flop by its board, whatever its number is now", () => {
    const one = { ...cfg(POST.start), flop: "Qs Jd 6s", board: null };
    expect(postConfigOf(one, ["srp-btn-bb"], FLOPS)).toEqual({ ...one, flop: 1 });
    expect(postConfigOf(one, ["srp-btn-bb"], ["Qs Jd 6s", ...FLOPS])).toMatchObject({ flop: 0 });
    expect(postConfigOf(cfg(POST.start), ["srp-btn-bb"], FLOPS)).toEqual({ ...cfg(POST.start), flop: null });
  });

  it("a scenario or a flop that is not in the data any more: the setup cannot start", () => {
    expect(postConfigOf(cfg(POST.start), ["srp-co-bb"], FLOPS)).toBeNull();
    expect(postConfigOf({ ...cfg(POST.start), flop: "2c 2d 2h" }, ["srp-btn-bb"], FLOPS)).toBeNull();
  });
});

describe("saving and deleting", () => {
  it("adds newest first, deletes by id, keeps at most PRESETS_MAX", async () => {
    const repo = new MemoryRepo();
    expect(await readPresets(repo)).toEqual([]);
    await addPreset(repo, PRE);
    expect(await addPreset(repo, POST)).toEqual([POST, PRE]);
    expect(await readPresets(repo)).toEqual([POST, PRE]);
    expect(await removePreset(repo, "b")).toEqual([PRE]);
    expect(await removePreset(repo, "missing")).toEqual([PRE]);
    for (let i = 0; i < PRESETS_MAX + 5; i++) await addPreset(repo, { ...POST, id: `n${i}`, created: 1000 + i, ts: 1000 + i });
    const list = await readPresets(repo);
    expect(list).toHaveLength(PRESETS_MAX);
    expect(list[0].id).toBe(`n${PRESETS_MAX + 4}`);
    expect(list.some((p) => p.id === "a")).toBe(false);
  });

  it("an invalid setup is refused and nothing is written", async () => {
    const repo = new MemoryRepo();
    await expect(addPreset(repo, { ...PRE, name: "" })).rejects.toThrow();
    expect(await repo.getMeta(PRESETS_KEY)).toBeUndefined();
  });
});

describe("backups", () => {
  it("merge by id: the later write wins, the first save time stays, the others are kept", () => {
    const renamed = { ...PRE, name: "renamed", ts: 300, created: 150 };
    expect(mergePresets([PRE, POST], [renamed])).toEqual([POST, { ...renamed, created: 100 }]);
    expect(mergePresets([renamed], [PRE])[0].name).toBe("renamed");
    expect(mergeMeta(PRESETS_KEY, [PRE], [POST])).toEqual([POST, PRE]);
  });

  it("go into the backup file and come back from it", async () => {
    const a = new MemoryRepo();
    await addPreset(a, PRE);
    const file = await a.exportAll();
    expect(file.meta[PRESETS_KEY]).toEqual([PRE]);
    const b = new MemoryRepo();
    await addPreset(b, POST);
    await b.importAll(JSON.parse(JSON.stringify(file)));
    expect(await readPresets(b)).toEqual([POST, PRE]);
  });
});
