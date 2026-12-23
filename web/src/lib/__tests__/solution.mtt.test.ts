/** tournament preflop solutions (REFACTOR_PLAN 5-13): antes in the pot, `g=mtt` in the addresses, the packed index */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { linkedScenario } from "../postflop/link";
import { parseManifest } from "../solution/decode";
import type { RawManifest } from "../solution/decode";
import { applyAction, initialState, stateAt } from "../solution/tree";
import { isPositionHref, parsePreflopHash, preflopHash, preflopLink } from "../study/links";
import { SETTINGS_SCHEMA } from "../settings";
import { upgrade } from "../storage/local";

/** heads-up, 30bb: SB folds or opens to 2, BB folds or calls */
const raw = (extra: Partial<RawManifest> = {}): RawManifest => ({
  format: 1,
  id: "mtt2max-30bb",
  players: ["SB", "BB"],
  stack: 30,
  blinds: [0.5, 1],
  chunks: ["a"],
  nodes: [
    [0, 1, 0, [[0, 0, -1, 0], [2, 2, 1, -1]]],
    [1, 0.8, 0, [[0, 0, -1, 0], [1, 2, -1, 1]]],
  ],
  ...extra,
});

describe("the antes are in the pot, and nobody's bet", () => {
  const cash = parseManifest(raw());
  const mtt = parseManifest(raw({ game: "mtt", ante: 1 }));

  it("a manifest without antes is a cash game's, with nothing added to it", () => {
    expect("ante" in cash).toBe(false);
    expect("dead" in initialState(cash)).toBe(false);
    expect(initialState(cash).pot).toBe(1.5);
    expect(mtt.ante).toBe(1);
  });

  it("the pot has them from the first action to the last; what a call costs stays", () => {
    expect(initialState(mtt)).toMatchObject({ pot: 2.5, cur: 1, inv: [0.5, 1] });
    expect(stateAt(mtt, 1)).toMatchObject({ pot: 4, cur: 2, inv: [2, 1] });
    expect(stateAt(cash, 1).pot).toBe(3);
    const call = applyAction(stateAt(mtt, 1), 1, mtt.nodes[1].actions[1]);
    expect(call).toMatchObject({ pot: 5, inv: [2, 2] });
  });

  it("a tournament flop does not go on in the postflop solutions, which are cash games'", () => {
    const sc = { id: "x", pre: { stack: 30, oopSeat: "BB", ipSeat: "SB", oopPath: "R2-C", ipPath: "R2" } };
    const scenarios = [sc] as unknown as Parameters<typeof linkedScenario>[3];
    expect(linkedScenario(cash, 1, 1, scenarios)?.id).toBe("x");
    expect(linkedScenario(mtt, 1, 1, scenarios)).toBeNull();
  });
});

describe("addresses", () => {
  it("a tournament names itself; a cash game keeps the address it always had", () => {
    expect(preflopLink(30, "F-F", 14, 9, "mtt")).toBe("/study/#d=30&g=mtt&t=9&p=F-F&h=14");
    expect(preflopHash(30, "root", null, 9, "mtt")).toBe("#d=30&g=mtt&t=9&p=root");
    expect(preflopLink(100, "F-F", 14, 9, "cash")).toBe("/study/#d=100&t=9&p=F-F&h=14");
    expect(isPositionHref(preflopLink(30, "F-F", 14, 9, "mtt"))).toBe(true);
  });

  it("a game that does not exist reads as cash games", () => {
    expect(parsePreflopHash("#d=30&g=spin&p=root").game).toBe("cash");
    expect(parsePreflopHash("#d=30&p=root").game).toBe("cash");
    expect(parsePreflopHash("#p=root").game).toBeNull();
  });
});

describe("the game setting (Settings.game, added without a schema version)", () => {
  it("settings stored before it existed, a game that is not shipped or a wrong type read as cash games", () => {
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, depth: 40, players: 9 })?.game).toBe("cash");
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, game: "spin" })?.game).toBe("cash");
    expect(upgrade(SETTINGS_SCHEMA, { _v: 3, game: 1 })?.game).toBe("cash");
  });
});

describe("scripts/pack-solutions.mjs", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "tessera-pack-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const pack = (name: string, manifests: RawManifest[]) => {
    const root = path.join(dir, name);
    mkdirSync(path.join(root, "web"), { recursive: true });
    for (const m of manifests) {
      mkdirSync(path.join(root, "out", m.id), { recursive: true });
      writeFileSync(path.join(root, "out", m.id, "manifest.json"), JSON.stringify(m));
      writeFileSync(path.join(root, "out", m.id, "chunk-0.bin"), "x");
    }
    execFileSync(process.execPath, [path.resolve(__dirname, "../../../scripts/pack-solutions.mjs"), "../out", "../none"], { cwd: path.join(root, "web"), stdio: "pipe" });
    return JSON.parse(readFileSync(path.join(root, "web/public/solutions/index.json"), "utf8")).solutions as Record<string, unknown>[];
  };

  it("writes the game and the antes of a tournament; the entry of a cash game stays as it was", () => {
    const [cash, mtt] = pack("both", [raw({ id: "cash2max-30bb" }), raw({ game: "mtt", ante: 1 })]);
    expect(mtt).toMatchObject({ id: "mtt2max-30bb", game: "mtt", ante: 1, players: 2, stack: 30 });
    expect(cash).toMatchObject({ id: "cash2max-30bb", game: "cash", players: 2, stack: 30 });
    expect("ante" in cash).toBe(false);
  });

  it("refuses antes without a tournament, a tournament without antes and an unknown game", () => {
    expect(() => pack("a", [raw({ ante: 1 })])).toThrow(/cash solution with ante 1/);
    expect(() => pack("b", [raw({ game: "mtt" })])).toThrow(/mtt solution with ante/);
    expect(() => pack("c", [raw({ game: "spin", ante: 1 })])).toThrow(/unknown game/);
  });
});
