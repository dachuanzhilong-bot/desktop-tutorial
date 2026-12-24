/**
 * The post-flop drill as a game of the shared session (lib/practice/drill.ts, useDrillSession.ts; REFACTOR_PLAN 2-3):
 * how a question is dealt (a spot replayed from the flop, or a hand played through street by street), what an answer
 * leads to, the keys and saving, and what the table shows at each step. Moved out of components/postflop/PostSession.tsx
 * unchanged.
 */
import { flopsMatching } from "./boardFilter";
import type { Key } from "../i18n/ja";
import type { AnswerOutcome, DrillAdapter, DrillPhase } from "../practice/drill";
import { judge } from "../practice/engine";
import type { Question } from "../practice/engine";
import { postflopRef } from "../practice/position";
import { recordAnswer } from "../practice/record";
import { actionOf, answerKeys, answerOf, groupQuestion } from "../practice/sizeGroups";
import { SrsIndex } from "../practice/srs";
import type { SrsItem } from "../practice/srs";
import type { Repo } from "../storage/types";
import { newId } from "../util/id";
import { weightedPick } from "../util/rng";
import { COMBOS, classOfCards } from "./combos";
import type { PfFlop, PfNode } from "./decode";
import { advance, buildPostQuestion, pathSteps, pickCombo, pickSpotNode, spotCandidates } from "./practice";
import type { PAdvance, PEnd, PStep } from "./practice";
import { riverCards } from "./river";
import { contextAt, labelEdge } from "./replay";
import type { EdgeLabel, NodeContext } from "./replay";
import type { PostConfig } from "./types";

export interface PostflopRound {
  flop: PfFlop;
  flopIdx: number;
  hero: 0 | 1;
  combo: number;
  /** the opponent's moves and the dealt cards before the question */
  steps: PStep[];
  q: Question | null;
  /** how the hand ended when there is no question */
  ended: PEnd;
  /** the last node reached (the table at the end of a hand) */
  lastNode: number;
}

export interface PostflopOutcome extends AnswerOutcome {
  /** the decision's edge taken: the answer itself, or with the sizes grouped the size it stands for (lib/practice/sizeGroups.ts) */
  action: number;
  /** play-through: the node the hand goes on from, or null when the action ends it */
  nextNode: number | null;
  /** play-through: how the action ended the hand (the ResultPanel's `endText`) */
  endKey: Key | null;
}

export interface PostflopDrill extends DrillAdapter<PostflopRound, PStep, PostflopOutcome> {
  /** use this device's spaced-repetition items (until then, combos are picked without them) */
  setSrs(items: SrsItem[]): void;
}

const SHORTCUT_KINDS: [string, number][] = [
  ["f", 0],
  ["c", 1],
  ["r", 2],
  ["a", 3],
];

const END_KEY: Record<number, Key> = { [-1]: "pf.end.fold", [-3]: "pf.end.showdown", [-4]: "pf.end.allin", [-2]: "pf.end.pruned" };

/**
 * What the drill needs of an index: the flops and each scenario's id and seat names. The shipped index.json (PfIndex)
 * is one; a solve saved on the Solve screen is another (lib/postflop/solveSource.ts).
 */
export interface DrillIndex {
  flops: readonly string[];
  scenarios: readonly { id: string; oop: string; ip: string }[];
}

export function createPostflopDrill(opts: {
  config: PostConfig;
  repo: Repo;
  rnd: () => number;
  now?: () => number;
  /** the index of scenarios and flops (lib/postflop/loader.ts loadIndex, or a saved solve's: lib/postflop/solveSource.ts) */
  index: () => Promise<DrillIndex>;
  /** a flop's solution (lib/postflop/loader.ts loadFlop) */
  flop: (scenario: string, flop: number) => Promise<PfFlop>;
  /**
   * a v3 flop's river, solved on the device (lib/postflop/river.ts RiverLayer.open): `flop` with the river of `card`
   * grafted under river start `node`, and the river's first node. Without it a hand stops at a river start ("unsolved").
   */
  river?: (flop: PfFlop, node: number, card: number) => Promise<{ flop: PfFlop; root: number }>;
}): PostflopDrill {
  const { config, repo, rnd } = opts;
  const now = opts.now ?? Date.now;
  let srs = new SrsIndex();
  let sc: DrillIndex["scenarios"][number] | undefined;
  /** made on the first answer */
  let sessionId = "";

  const question = (flop: PfFlop, nodeId: number | null, combo: number) => {
    if (nodeId === null) return null;
    const q = buildPostQuestion(flop, nodeId, combo, rnd, config.rng);
    // the bet sizes answered together (REFACTOR_PLAN 5-2): the edge kinds are the action kinds
    return config.grouped ? groupQuestion(q, flop.nodes[nodeId].edges.map((e) => e.kind)) : q;
  };

  /**
   * `advance`, going on through the river of a v3 flop: at a river start a live card is dealt and its river opened
   * (solved on the device or read from the cache). Returns the flop with the rivers opened on the way.
   */
  async function play(flop: PfFlop, start: number, hero: number, used: number[], combo: number): Promise<{ flop: PfFlop; out: PAdvance }> {
    let f = flop;
    let id = start;
    let cards = used;
    const steps: PStep[] = [];
    for (;;) {
      const out = advance(f, id, hero, cards, combo, rnd);
      steps.push(...out.steps);
      cards = [...cards, ...out.steps.flatMap((s) => (s.card !== null ? [s.card] : []))];
      const at = f.nodes[out.lastNode];
      if (out.ended !== "unsolved" || !at?.riverStart || !opts.river) return { flop: f, out: { ...out, steps } };
      const live = riverCards(f, at.id).filter((c) => !cards.includes(c));
      if (!live.length) return { flop: f, out: { ...out, steps } };
      const card = live[Math.floor(rnd() * live.length)];
      let opened: { flop: PfFlop; root: number };
      try {
        opened = await opts.river(f, at.id, card);
      } catch {
        return { flop: f, out: { ...out, steps } };
      }
      f = opened.flop;
      steps.push({ nodeId: at.id, edgeIndex: f.nodes[at.id].edges.findIndex((e) => e.kind === card), actor: -1, toNode: opened.root, label: null, card });
      cards = [...cards, card];
      id = opened.root;
    }
  }

  /** a spot on the river of a v3 flop: a random live card at river start `start`, then a decision of its river by reach */
  async function riverSpot(flop: PfFlop, start: number, hero: number | null): Promise<{ flop: PfFlop; nodeId: number } | null> {
    const cards = riverCards(flop, start);
    let opened: { flop: PfFlop; root: number };
    try {
      opened = await opts.river!(flop, start, cards[Math.floor(rnd() * cards.length)]);
    } catch {
      return null;
    }
    const f = opened.flop;
    const ids: number[] = [];
    const walk = (id: number) => {
      const n = f.nodes[id];
      if (n.type === "decision" && (hero === null || n.actor === hero)) ids.push(id);
      for (const e of n.edges) if (e.code >= 0) walk(e.code);
    };
    walk(opened.root);
    if (!ids.length) return null;
    return { flop: f, nodeId: ids[weightedPick(ids.map((id) => Math.sqrt(f.nodes[id].reach)), rnd)] };
  }

  /**
   * Draw a question and load what it needs (the flop's file, a river's solve); null when there is none. The round comes
   * from the function returned: a spot's combo is drawn there, with the spaced repetition as it is by then. A flop that
   * cannot be loaded is passed over (without a connection: for those opened before); with none left, it throws.
   */
  async function draw(): Promise<(() => PostflopRound) | null> {
    let index: DrillIndex;
    try {
      index = await opts.index();
    } catch {
      return null;
    }
    sc = index.scenarios.find((s) => s.id === config.scenario);
    // the flops to deal from: the fixed one, or those of the chosen texture (every flop: the same draw as before)
    let pool = config.flop !== null ? [config.flop] : flopsMatching(index.flops, config.board);
    let failure: unknown = null;
    for (let tries = 0; tries < 10 && pool.length; tries++) {
      const flopIdx = config.flop ?? pool[Math.floor(rnd() * pool.length)];
      let flop: PfFlop;
      try {
        flop = await opts.flop(config.scenario, flopIdx);
      } catch (e) {
        failure = e;
        pool = pool.filter((f) => f !== flopIdx);
        tries--;
        continue;
      }
      const hero = (config.hero ?? (rnd() < 0.5 ? 0 : 1)) as 0 | 1;
      if (config.kind === "spot") {
        const nodes = spotCandidates(flop, { hero: config.hero === null ? null : hero, streets: config.streets });
        // a v3 flop has no river node: its river starts stand for the river spots (the river is solved once one is picked)
        const starts = flop.version === 3 && opts.river && config.streets.includes(2) ? flop.nodes.filter((n) => n.riverStart && n.reach >= 0.01).map((n) => n.id) : [];
        if (!nodes.length && !starts.length) continue;
        let nodeId = pickSpotNode(flop, [...nodes, ...starts], 0.5, rnd);
        if (flop.nodes[nodeId].riverStart) {
          const spot = await riverSpot(flop, nodeId, config.hero === null ? null : hero);
          if (!spot) continue;
          ({ flop, nodeId } = spot);
        }
        return () => {
          const node = flop.nodes[nodeId];
          // spaced repetition by position: the item of (scenario, flop + line, combo)
          const ref = postflopRef(config.scenario, flop, nodeId);
          const combo = pickCombo(node, rnd, (c) => srs.find(ref.solution, ref.pos, c), now());
          return { flop, flopIdx, hero: node.actor as 0 | 1, combo, steps: pathSteps(flop, nodeId), q: question(flop, nodeId, combo), ended: null, lastNode: nodeId };
        };
      }
      // hero's hand from the range at the hero's first decision (on the street the file starts at: the flop, or the
      // turn or river of a saved solve)
      const first = flop.nodes.find((n) => n.type === "decision" && n.actor === hero && n.street === flop.nodes[0].street);
      if (!first) continue;
      const combo = throughCombo(first, flop.board, config.heroClass, rnd);
      const used = [...flop.board, COMBOS[combo].c1, COMBOS[combo].c2];
      const played = await play(flop, 0, hero, used, combo);
      const out = played.out;
      const round: PostflopRound = { flop: played.flop, flopIdx, hero, combo, steps: out.steps, q: question(played.flop, out.heroNode, combo), ended: out.ended, lastNode: out.lastNode };
      return () => round;
    }
    if (failure) throw failure;
    return null;
  }

  /** the question after the one on the table, drawn ahead */
  let ahead: Promise<(() => PostflopRound) | null> | null = null;

  async function start(): Promise<PostflopRound | null> {
    const ready = await ahead?.catch(() => null); // without a connection then: once more now
    ahead = null;
    return (ready ?? (await draw()))?.() ?? null;
  }

  return {
    setSrs(items) {
      srs = new SrsIndex(items);
    },
    start,
    prepare() {
      ahead ??= draw();
      ahead.catch(() => {}); // `start` tries again
    },
    steps: (r) => r.steps,
    question: (r) => r.q,

    answer(r, i) {
      const action = actionOf(r.q!, i);
      const edge = r.flop.nodes[r.q!.nodeId].edges[action];
      return { j: judge(r.q!, i), action, nextNode: edge.code >= 0 ? edge.code : null, endKey: config.kind === "through" ? (END_KEY[edge.code] ?? null) : null };
    },

    async next(r, a) {
      if (config.kind !== "through" || a.nextNode === null) return null;
      const heroCards = [COMBOS[r.combo].c1, COMBOS[r.combo].c2];
      // the board so far (cards already dealt) must not be redealt
      const ctx = contextAt(r.flop, a.nextNode);
      const { flop, out } = await play(r.flop, a.nextNode, r.hero, [...ctx.board, ...heroCards], r.combo);
      return { ...r, flop, steps: out.steps, q: question(flop, out.heroNode, r.combo), ended: out.ended, lastNode: out.lastNode };
    },

    shortcuts(r) {
      const out: Record<string, number> = {};
      if (!r.q) return out;
      const edges = r.flop.nodes[r.q.nodeId].edges;
      for (const [key, kind] of SHORTCUT_KINDS) {
        const i = edges.findIndex((e) => e.kind === kind);
        if (i >= 0) out[key] = i;
      }
      edges.forEach((_, i) => {
        if (i < 9) out[String(i + 1)] = i;
      });
      return answerKeys(out, r.q);
    },

    // time limit: fold, else check, else the first action
    timeout(r) {
      const edges = r.flop.nodes[r.q!.nodeId].edges;
      const fold = edges.findIndex((e) => e.kind === 0);
      const chk = edges.findIndex((e) => e.kind === 1);
      return answerOf(r.q!, fold >= 0 ? fold : chk >= 0 ? chk : 0);
    },

    record(r, a) {
      if (!sc) return;
      const q = r.q!;
      // persist (local-first): the screen does not wait for the writes; the index of spaced repetition is updated at once.
      // The record is found by the flop's board, the line and the build ID (lib/practice/record.ts), not by the flop's index.
      recordAnswer(repo, {
        game: "postflop",
        mode: config.kind === "spot" ? "postSpot" : "post",
        scenario: sc,
        flop: r.flop,
        srs,
        sessionId: (sessionId ||= newId("p-")),
        nodeId: q.nodeId,
        hand: r.combo,
        chosen: a.action,
        best: actionOf(q, a.j.bestIndex),
        ...(q.grouped ? { grouped: true } : {}),
        grade: a.j.grade,
        evLoss: a.j.evLoss,
        score: a.score,
        ms: a.ms,
        rng: q.roll !== null,
        timeout: a.timeout,
        hint: a.hint,
        now: now(),
      }).catch(() => {});
    },
  };
}

/** play-through: the hero's combo, weighted by the range at the hero's first decision */
function throughCombo(first: PfNode, board: number[], heroClass: number | undefined, rnd: () => number): number {
  const d = first.data!;
  const w = new Float64Array(d.hands.length);
  for (let j = 0; j < d.hands.length; j++) {
    const c = COMBOS[d.hands[j]];
    // a continued preflop hand keeps its chart class; hands that collide with the board are impossible
    const okClass = heroClass === undefined || classOfCards(c.c1, c.c2) === heroClass;
    w[j] = okClass && !board.includes(c.c1) && !board.includes(c.c2) ? d.weight[j] : 0;
  }
  return d.hands[w.some((x) => x > 0) ? weightedPick(w, rnd) : weightedPick(d.weight, rnd)];
}

export interface PostTableView {
  ctx: NodeContext;
  node: PfNode;
  /** each player's last move on the table (cleared when a card is dealt) */
  last: (EdgeLabel | null)[];
  /** chips in front of each player on this street */
  streetBets: [number, number];
  foldedP: number | null;
  pot: number;
  nodeId: number;
  stacks: [number, number];
}

/** what the table shows after `shown` steps of the round (and, once answered, the hero's `chosen` action) */
export function postTableView(round: PostflopRound, shown: number, phase: DrillPhase, chosen: number | null): PostTableView {
  const { flop } = round;
  const heroNode = round.q?.nodeId ?? round.lastNode;
  let nodeId = 0;
  if (shown > 0) {
    const s = round.steps[shown - 1];
    nodeId = s.toNode >= 0 ? s.toNode : s.nodeId;
  }
  if (phase === "asking" || phase === "answered") nodeId = heroNode;
  const ctx = contextAt(flop, nodeId);
  const node = flop.nodes[nodeId];
  const last: (EdgeLabel | null)[] = [null, null];
  let streetBets: [number, number] = ctx.streetInv;
  let foldedP: number | null = null;
  for (let i = 0; i < Math.min(shown, round.steps.length); i++) {
    const s = round.steps[i];
    if (s.card !== null) {
      last[0] = null;
      last[1] = null;
    } else if (s.label) {
      last[s.actor] = s.label;
      if (s.label.key === "fold") foldedP = s.actor;
    }
  }
  // the move that just ended the hand is not part of a node's context
  if (shown > 0 && round.steps[shown - 1].toNode < 0 && round.steps[shown - 1].label) {
    const s = round.steps[shown - 1];
    const bump = streetBets.slice() as [number, number];
    const e = flop.nodes[s.nodeId].edges[s.edgeIndex];
    if (e.kind !== 0) bump[s.actor] = e.amount;
    streetBets = bump;
  }
  if (phase === "answered" && chosen !== null && round.q) {
    const n = flop.nodes[round.q.nodeId];
    const e = n.edges[chosen];
    last[n.actor] = labelEdge(flop, n.id, chosen);
    if (e.kind === 0) foldedP = n.actor;
    else {
      const bump = streetBets.slice() as [number, number];
      bump[n.actor] = e.amount;
      streetBets = bump;
    }
  }
  const extra = streetBets[0] - ctx.streetInv[0] + (streetBets[1] - ctx.streetInv[1]);
  const stacks: [number, number] = [flop.stack - node.inv[0] - streetBets[0] + ctx.streetInv[0], flop.stack - node.inv[1] - streetBets[1] + ctx.streetInv[1]];
  return { ctx, node, last, streetBets, foldedP, pot: ctx.pot + extra, nodeId, stacks };
}
