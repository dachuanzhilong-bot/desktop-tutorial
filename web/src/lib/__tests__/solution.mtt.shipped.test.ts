/** the shipped tournament solutions (REFACTOR_PLAN 5-13): 9 seats, 1bb of antes in all, chips only; `docs/07` §2 and §4 */
import { describe, expect, it } from "vitest";
import { depthsFor, GAMES, gameOfId, solutionIdWithRake, tableOf } from "../solution/catalog";
import { resolvePreflopKey, ROOT_KEY } from "../solution/positionKey";
import { NO_RAKE_KEY } from "../solution/rake";
import { seatNames } from "../solution/seats";
import { initialState } from "../solution/tree";
import { ActionKind } from "../solution/types";
import { loadManifestById, loadNodeById, mix } from "./helpers";

const MTT = [20, 30, 40, 60, 100];
const idOf = (depth: number) => solutionIdWithRake(depth, NO_RAKE_KEY, 9, "mtt");

/** share (%) of the hands that reach the decision at `key` and fold there */
function folds(id: string, key: string): number {
  const m = loadManifestById(id);
  const node = resolvePreflopKey(m, key);
  if (node === null) throw new Error(`${id} has no decision at ${key}`);
  const i = m.nodes[node].actions.findIndex((a) => a.kind === ActionKind.Fold);
  return i < 0 ? 0 : 100 * mix(loadNodeById(id, m, node))[i];
}
const firstIn = (seat: number) => (seat ? Array(seat).fill("F").join("-") : ROOT_KEY);
/** everyone folds to `seat`, who opens to `size`, and the seats between him and the big blind fold */
const bigBlindAgainst = (seat: number, size: number) => [...Array(seat).fill("F"), `R${size}`, ...Array(7 - seat).fill("F")].join("-");

describe("the shipped tournament solutions", () => {
  it("are a game of their own at one table, with the depths that could be checked (no 15bb)", () => {
    expect(GAMES).toEqual(["cash", "mtt"]);
    expect(depthsFor(9, "mtt")).toEqual(MTT);
    expect([2, 6, 9].map((n) => tableOf(n, "mtt"))).toEqual([9, 9, 9]);
    for (const d of MTT) {
      const m = loadManifestById(idOf(d));
      expect(m.id).toBe(`mtt9max-${d}bb`);
      expect(gameOfId(m.id)).toBe("mtt");
      expect(m.players).toEqual(seatNames(9));
      expect(m).toMatchObject({ stack: d, ante: 1 });
      expect(initialState(m)).toMatchObject({ pot: 2.5, cur: 1 });
      // opens are 2bb up to 40bb and 2.3bb deeper
      expect(m.nodes[0].actions.find((a) => a.kind === ActionKind.Raise)?.to).toBeCloseTo(d <= 40 ? 2 : 2.3, 5);
      expect(Number(m.info.brGainMax)).toBeLessThan(0.001);
    }
  });

  it("the later the seat, the more hands it plays; every seat plays more than in the cash game of the same depth", () => {
    for (const d of MTT) {
      const play = Array.from({ length: 7 }, (_, seat) => 100 - folds(idOf(d), firstIn(seat)));
      for (let i = 1; i < play.length; i++) expect(play[i], `${d}bb seat ${i}`).toBeGreaterThan(play[i - 1]);
      if (!depthsFor(9).includes(d)) continue;
      const cash = solutionIdWithRake(d, NO_RAKE_KEY, 9);
      for (let seat = 0; seat < 8; seat++) expect(100 - folds(idOf(d), firstIn(seat)), `${d}bb seat ${seat}`).toBeGreaterThan(100 - folds(cash, firstIn(seat)));
    }
  });

  it("the big blind folds something to every open, less than in the cash game, and the less the later the open", () => {
    const [UTG, LJ, CO, BTN] = [0, 3, 5, 6];
    for (const d of MTT) {
      const size = d <= 40 ? 2 : 2.3;
      const f = [UTG, LJ, CO, BTN].map((seat) => folds(idOf(d), bigBlindAgainst(seat, size)));
      for (let i = 1; i < f.length; i++) expect(f[i], `${d}bb ${f}`).toBeLessThan(f[i - 1]);
      // with the realisation of the cash games he never folded (docs/07 §2)
      expect(f[3], `${d}bb`).toBeGreaterThan(3);
      if (!depthsFor(9).includes(d)) continue;
      const cash = solutionIdWithRake(d, NO_RAKE_KEY, 9);
      [UTG, LJ, CO, BTN].forEach((seat, i) => expect(f[i], `${d}bb against seat ${seat}`).toBeLessThan(folds(cash, bigBlindAgainst(seat, 2.5))));
    }
  });
});
