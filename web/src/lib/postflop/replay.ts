import type { PfEdge, PfFlop, PfNode } from "./decode";

export interface PfStep {
  node: PfNode;
  edgeIndex: number;
  edge: PfEdge;
}

/** nodes from the root to `id` (inclusive) */
export function pathTo(flop: PfFlop, id: number): PfNode[] {
  const out: PfNode[] = [];
  let cur: PfNode | undefined = flop.nodes[id];
  while (cur) {
    out.push(cur);
    cur = cur.parent >= 0 ? flop.nodes[cur.parent] : undefined;
  }
  return out.reverse();
}

export function stepsTo(flop: PfFlop, id: number): PfStep[] {
  const path = pathTo(flop, id);
  const steps: PfStep[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const ei = path[i + 1].parentEdge;
    steps.push({ node: path[i], edgeIndex: ei, edge: path[i].edges[ei] });
  }
  return steps;
}

export interface NodeContext {
  /** board cards dealt so far (card codes) */
  board: number[];
  pot: number;
  /** chips each player has on the current street */
  streetInv: [number, number];
  /** chips the actor must put in to continue */
  toCall: number;
  /** pot before the actor's decision */
  potNow: number;
}

/** board, pot and street bets at a node, reconstructed from the path */
export function contextAt(flop: PfFlop, id: number): NodeContext {
  const path = pathTo(flop, id);
  const board = [...flop.board];
  let streetInv: [number, number] = [0, 0];
  for (let i = 0; i < path.length - 1; i++) {
    const n = path[i];
    const e = n.edges[path[i + 1].parentEdge];
    if (n.type === "chance") {
      board.push(e.kind);
      streetInv = [0, 0];
    } else if (e.kind !== 0) {
      streetInv = n.actor === 0 ? [e.amount, streetInv[1]] : [streetInv[0], e.amount];
    }
  }
  const node = flop.nodes[id];
  const potNow = flop.pot + node.inv[0] + node.inv[1];
  const a = node.type === "decision" ? node.actor : 0;
  const toCall = node.type === "decision" ? Math.max(0, streetInv[1 - a] - streetInv[a]) : 0;
  return { board, pot: potNow, streetInv, toCall, potNow };
}

/** a street that is over: what was done on it, from the first bet on (nothing: both players checked) */
export interface PastStreet {
  street: number;
  moves: { actor: 0 | 1; label: EdgeLabel }[];
}

/**
 * The streets before the one of node `id`. The table shows only the moves of the street that is played, so these are
 * what a question has to tell besides. (A check before a bet is not named: the bet of the player in position tells it.)
 */
export function pastStreets(flop: PfFlop, id: number): PastStreet[] {
  const out: PastStreet[] = [];
  let moves: PastStreet["moves"] = [];
  for (const { node, edgeIndex } of stepsTo(flop, id)) {
    if (node.type === "chance") {
      out.push({ street: node.street, moves });
      moves = [];
      continue;
    }
    const label = labelEdge(flop, node.id, edgeIndex);
    if (label.key !== "check") moves.push({ actor: node.actor as 0 | 1, label });
  }
  return out;
}

/** the cards dealt at a chance node, each as likely: those of the file, or every live card where the river is solved on the device */
const dealt = (n: PfNode): number => (n.riverStart ? live(n) : n.edges.length);
/** the cards not on the board at a chance node (`street`: the one that ends there) */
const live = (n: PfNode): number => 49 - n.street;
const chancesBefore = (flop: PfFlop, id: number): PfNode[] => pathTo(flop, id).filter((n) => n.type === "chance" && n.id !== id);

/** how many boards the line to `id` can have, each as likely: 1 on the flop, 49 on the turn, 49 x 48 on the river */
export const boardsTo = (flop: PfFlop, id: number): number => chancesBefore(flop, id).reduce((x, n) => x * dealt(n), 1);

/**
 * How often the line to `id` is played on its own board. A node's `reach` (docs/03) is the chance of the line and of
 * these very cards: with every turn card in the file, 1/49 of the line's own on the turn and 1/2352 on the river. That is
 * not the number to pick practice spots by or to show. (A card in a player's hand is not dealt: the last factor.)
 */
export const lineReach = (flop: PfFlop, id: number): number => Math.min(1, chancesBefore(flop, id).reduce((r, n) => (r * dealt(n) * live(n)) / (live(n) - 4), flop.nodes[id].reach));

/**
 * The text about the cards a solution was worked out over: all of them (the shipped flops), a sample of them (a flop or a
 * turn solved on the Solve screen), or null where none was to come (a river solved there).
 */
export const cardsNote = (flop: PfFlop) => (flop.version === 3 ? "pf.approxAll" : flop.board.length < 5 ? "pf.approx" : null);

export interface EdgeLabel {
  /** i18n-free key: fold | check | call | bet | raise | allin */
  key: "fold" | "check" | "call" | "bet" | "raise" | "allin";
  /** chips added by the actor with this action */
  add: number;
  /** add / pot before the action (bets and raises only) */
  pct: number;
}

export function labelEdge(flop: PfFlop, nodeId: number, edgeIndex: number): EdgeLabel {
  const node = flop.nodes[nodeId];
  const e = node.edges[edgeIndex];
  const ctx = contextAt(flop, nodeId);
  const a = node.actor;
  const mine = ctx.streetInv[a];
  const facing = ctx.toCall > 0;
  const add = e.kind === 0 ? 0 : Math.max(0, e.amount - mine);
  if (e.kind === 0) return { key: "fold", add: 0, pct: 0 };
  if (e.kind === 1) return { key: facing ? "call" : "check", add, pct: 0 };
  if (e.kind === 3) return { key: "allin", add, pct: add / ctx.potNow };
  return { key: facing ? "raise" : "bet", add, pct: add / ctx.potNow };
}
