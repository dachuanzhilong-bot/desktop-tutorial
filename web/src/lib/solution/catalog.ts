/**
 * The catalog of the shipped preflop solutions (REFACTOR_PLAN step 2-4, ARCHITECTURE problem F).
 *
 * public/solutions/index.json is the one list of what is shipped: scripts/pack-solutions.mjs writes it from the
 * manifests (id, game, players, stack, rake) and scripts/build-id.mjs adds the build IDs. Like the postflop index
 * (lib/postflop/loader.ts PF_INDEX) it is part of the build, not fetched: the app and the data it asks for always
 * belong together. The depth list, the solution ids and "is this a preflop solution" all come from here; no other
 * file spells a solution id out.
 *
 * A solution is chosen by its table size (REFACTOR_PLAN 3-6: the number of seats, 6 unless asked otherwise), its stack
 * depth and its rake (REFACTOR_PLAN 3-2). Today there is one solution per table and stack depth, all without rake
 * (entries made before rake existed have no `rake` field: no rake); the data test checks that no two solutions share a
 * table, a depth and a rake. The rake choice is offered only where one depth has solutions
 * with two or more rakes (`rakeOptions`).
 *
 * Games (REFACTOR_PLAN 5-13): "cash", and "mtt" = a tournament hand with antes, in chips (no ICM). Everything here takes
 * the game last and means cash games without it, as every address, setting and record made before tournaments. Tables,
 * depths and rakes are those of one game: a tournament solution never answers a cash question.
 * Solution ids are what records store (`Attempt.solution`), so they never change their meaning.
 */
import indexJson from "../../../public/solutions/index.json";
import { NO_RAKE_KEY, Rake, rakeKey, readRake } from "./rake";

/** an entry of index.json as pack-solutions.mjs writes it (`rake` only for a solution with rake) */
export interface IndexEntry {
  id: string;
  game: string;
  players: number;
  stack: number;
  build: string;
  files: string[];
  rake?: unknown;
  /** the antes of all the seats together in bb, only for a tournament solution */
  ante?: number;
}

/** the games there are preflop solutions of */
export type Game = "cash" | "mtt";
export const DEFAULT_GAME: Game = "cash";

export interface SolutionEntry {
  /** directory name and record value, e.g. the 100bb cash solution */
  id: string;
  /** "cash", or "mtt" (antes, chip EV; REFACTOR_PLAN 5-13) */
  game: Game;
  /** number of seats (manifest.players.length) */
  players: number;
  /** effective stack depth in bb (manifest.stack) */
  stack: number;
  /** the rake it was solved with (manifest.rake; no rake when the entry has none) */
  rake: Rake;
  /** the antes of all the seats together in bb (0 in a cash game) */
  ante: number;
  /** build ID of the packed files (scripts/build-id.mjs) */
  build: string;
  /** packed files, for the service worker's precache */
  files: string[];
}

export type Depth = number;

/** the table size of the app's first solutions, and of every address and record written before others were shipped
 *  (REFACTOR_PLAN 3-6): 6 seats */
export const DEFAULT_PLAYERS = 6;

export interface Catalog {
  /** every solution, shallowest first (no rake first within a depth, then by rate and cap; then by table size) */
  solutions: readonly SolutionEntry[];
  /** the games solutions exist for, cash first */
  games: readonly Game[];
  /** the game a value asks for: itself when shipped, otherwise cash games */
  gameOf: (game: unknown) => Game;
  /** the table sizes (number of seats) cash solutions exist for, ascending, each once */
  tables: readonly number[];
  /** the table sizes of a game */
  tablesFor: (game: Game) => readonly number[];
  /** the table a size asks for in a game: itself when shipped, otherwise the default table (or the first one shipped) */
  tableOf: (players: number, game?: Game) => number;
  /** effective stack depths (bb) a solution of the default table exists for, ascending, each once */
  depths: readonly Depth[];
  /** the depths of a table (`tableOf(players, game)`), ascending */
  depthsFor: (players: number, game?: Game) => readonly Depth[];
  nearestDepth: (stack: number, players?: number, game?: Game) => Depth;
  entry: (id: string | undefined) => SolutionEntry | undefined;
  /** the id of the solution of a table (default: 6 seats) at a depth (a depth that is not shipped: the nearest one)
   *  with the rake of `rake` (`rakeKey`); without a solution with that rake there, the one without rake (or the lowest
   *  rake) */
  solutionId: (depth: number, rake?: string, players?: number, game?: Game) => string;
  /** the rakes the solutions of a table at a depth were solved with */
  rakeOptions: (depth: number, players?: number, game?: Game) => Rake[];
  /** what the rake picker offers at a depth: its rake options when there are two or more, otherwise none (the
   *  picker is not shown) */
  rakeChoices: (depth: number, players?: number, game?: Game) => Rake[];
}

const capOrder = (r: Rake) => r.cap ?? Infinity;

const isGame = (g: unknown): g is Game => g === "cash" || g === "mtt";

/** the catalog of a list of index entries (the shipped one below; tests make others) */
export function makeCatalog(list: readonly IndexEntry[]): Catalog {
  const solutions: SolutionEntry[] = list
    .map(({ id, game, players, stack, build, files, rake, ante }) => {
      if (!isGame(game)) throw new Error(`${id}: unknown game ${game}`);
      return { id, game, players, stack, rake: readRake(rake), ante: ante ?? 0, build, files };
    })
    .sort((a, b) => a.stack - b.stack || a.rake.pct - b.rake.pct || capOrder(a.rake) - capOrder(b.rake) || a.players - b.players);
  const byId = new Map<string, SolutionEntry>(solutions.map((s) => [s.id, s]));
  const games = (["cash", "mtt"] as const).filter((g) => solutions.some((s) => s.game === g));
  const gameOf = (game: unknown): Game => games.find((g) => g === game) ?? DEFAULT_GAME;
  const tablesFor = (game: Game) => [...new Set(solutions.filter((s) => s.game === game).map((s) => s.players))].sort((a, b) => a - b);
  const tableOf = (players: number, game: Game = DEFAULT_GAME) => {
    const tables = tablesFor(game);
    return tables.includes(players) ? players : tables.includes(DEFAULT_PLAYERS) ? DEFAULT_PLAYERS : tables[0];
  };
  /** a table's solutions by depth */
  const stacksOf = (players: number, game: Game): Map<number, SolutionEntry[]> => {
    const table = tableOf(players, game);
    const byStack = new Map<number, SolutionEntry[]>();
    for (const s of solutions) if (s.game === game && s.players === table) byStack.set(s.stack, [...(byStack.get(s.stack) ?? []), s]);
    return byStack;
  };
  const depthsFor = (players: number, game: Game = DEFAULT_GAME): Depth[] => [...stacksOf(players, game).keys()];

  /** the depth whose solution is closest to an effective stack (compared on a log scale: 70bb is nearer 60 than 100) */
  const nearestDepth = (stack: number, players = DEFAULT_PLAYERS, game: Game = DEFAULT_GAME): Depth => {
    const depths = depthsFor(players, game);
    let best: Depth = depths[0];
    let d = Infinity;
    for (const x of depths) {
      const e = Math.abs(Math.log(Math.max(stack, 1) / x));
      if (e < d) {
        d = e;
        best = x;
      }
    }
    return best;
  };
  const at = (depth: number, players: number, game: Game): SolutionEntry[] => {
    const stacks = stacksOf(players, game);
    return stacks.get(depth) ?? stacks.get(nearestDepth(depth, players, game))!;
  };
  /** the solution of a depth when no rake is asked for: the one without rake, else the lowest rake */
  const base = (depth: number, players: number, game: Game) => at(depth, players, game).find((s) => s.rake.pct === 0) ?? at(depth, players, game)[0];

  const rakeOptions = (depth: number, players = DEFAULT_PLAYERS, game: Game = DEFAULT_GAME): Rake[] => at(depth, players, game).map((s) => s.rake);
  return {
    solutions,
    games,
    gameOf,
    tables: tablesFor(DEFAULT_GAME),
    tablesFor,
    tableOf,
    depths: depthsFor(DEFAULT_PLAYERS),
    depthsFor,
    nearestDepth,
    entry: (id) => (id === undefined ? undefined : byId.get(id)),
    solutionId: (depth, rake = NO_RAKE_KEY, players = DEFAULT_PLAYERS, game: Game = DEFAULT_GAME) =>
      (at(depth, players, game).find((s) => rakeKey(s.rake) === rake) ?? base(depth, players, game)).id,
    rakeOptions,
    rakeChoices: (depth, players, game) => {
      const o = rakeOptions(depth, players, game);
      return o.length >= 2 ? o : [];
    },
  };
}

const CATALOG = makeCatalog(indexJson.solutions);

/** every shipped preflop solution, shallowest first */
export const SOLUTIONS: readonly SolutionEntry[] = CATALOG.solutions;

/** effective stack depths (bb) a preflop solution of the default table (6 seats) exists for, ascending */
export const DEPTHS: readonly number[] = CATALOG.depths;

/** the games preflop solutions are shipped for, cash first (REFACTOR_PLAN 5-13) */
export const GAMES: readonly Game[] = CATALOG.games;

/** the game a stored or typed value asks for: itself when shipped, otherwise cash games */
export const gameOf = (game: unknown): Game => CATALOG.gameOf(game);

/** the table sizes (seats) preflop solutions of cash games are shipped for, ascending (REFACTOR_PLAN 3-6) */
export const TABLES: readonly number[] = CATALOG.tables;

/** the table sizes a game's solutions are shipped for, ascending */
export const tablesFor = (game: Game): readonly number[] => CATALOG.tablesFor(game);

/** the table a size asks for in a game: itself when shipped, otherwise the default table */
export const tableOf = (players: number, game: Game = DEFAULT_GAME): number => CATALOG.tableOf(players, game);

/** the depths a table's solutions exist for, ascending */
export const depthsFor = (players: number, game: Game = DEFAULT_GAME): readonly number[] => CATALOG.depthsFor(players, game);

/** the depth of a table (default: 6 seats) whose solution is closest to an effective stack (compared on a log scale:
 *  70bb is nearer 60 than 100) */
export const nearestDepth = (stack: number, players = DEFAULT_PLAYERS, game: Game = DEFAULT_GAME): Depth => CATALOG.nearestDepth(stack, players, game);

/** the depth the app starts with: the usual 100bb cash game, or the shipped depth nearest to it */
export const DEFAULT_DEPTH: Depth = nearestDepth(100);

/** the catalog entry of a solution id, or undefined when it is not shipped (an old record, a post-flop id) */
export const solutionEntry = (id: string | undefined): SolutionEntry | undefined => CATALOG.entry(id);

/** whether `id` names a shipped preflop solution */
export const isPreflopSolution = (id: string | undefined): boolean => solutionEntry(id) !== undefined;

/** the id of the solution at a shipped depth without rake; a depth that is not shipped gets the nearest one's */
export const solutionId = (depth: number): string => CATALOG.solutionId(depth);

/** the id of the solution of a table (default: 6 seats) at a shipped depth (a depth that is not shipped gets the
 *  nearest one's) with the rake `rake` (`rakeKey`) when that depth has a solution with it, else the one without rake */
export const solutionIdWithRake = (depth: number, rake: string, players = DEFAULT_PLAYERS, game: Game = DEFAULT_GAME): string => CATALOG.solutionId(depth, rake, players, game);

/** the rakes the shipped solutions of a table at a depth were solved with (the picker shows when there are two or more) */
export const rakeOptions = (depth: number, players = DEFAULT_PLAYERS, game: Game = DEFAULT_GAME): Rake[] => CATALOG.rakeOptions(depth, players, game);

/** the rakes the picker offers at a depth (none, and no picker, unless the depth has two or more) */
export const rakeChoices = (depth: number, players = DEFAULT_PLAYERS, game: Game = DEFAULT_GAME): Rake[] => CATALOG.rakeChoices(depth, players, game);

/** the default solution's id */
export const DEFAULT_SOLUTION = solutionId(DEFAULT_DEPTH);

/** the stack depth of a solution id (DEFAULT_DEPTH when it is not a shipped preflop solution) */
export const depthOf = (id: string | undefined): Depth => solutionEntry(id)?.stack ?? DEFAULT_DEPTH;

/** the table size (seats) of a solution id (the default table when it is not a shipped preflop solution: a record
 *  made before other tables were shipped, a post-flop id) */
export const playersOf = (id: string | undefined): number => solutionEntry(id)?.players ?? DEFAULT_PLAYERS;

/** the game of a solution id (cash games when it is not a shipped preflop solution, as `playersOf`) */
export const gameOfId = (id: string | undefined): Game => solutionEntry(id)?.game ?? DEFAULT_GAME;

/** the rake key (`rakeKey`) of a solution id (no rake when it is not a shipped preflop solution) */
export const rakeOf = (id: string | undefined): string => {
  const e = solutionEntry(id);
  return e ? rakeKey(e.rake) : NO_RAKE_KEY;
};

/** the build ID of a preflop solution ("" when the catalog does not know it) */
export const solutionBuild = (id: string): string => solutionEntry(id)?.build ?? "";
