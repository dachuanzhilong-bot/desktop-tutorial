//! The training walk of a river tree, and of the river subtrees of a bigger tree, on the supports (REFACTOR_PLAN
//! 3-3-4, 4-2, 6-1).
//!
//! In plan B the device solves one river tree (a 5 card board, ~27 nodes) for every river card the user picks, and more
//! than 99% of the nodes of a 49 x 48 flop tree are in the river subtrees under its river cards.  Both are trained here
//! instead of by the general walk (`Part::walk`), several times faster:
//!
//! * **Support-wide vectors.**  Every node of a river (sub)tree has the same board, so player p's reach is nonzero only
//!   on one list of combos, the support (`Solver::support` of p's nodes: p's starting range off the board).  Reaches and
//!   values are vectors over that list (`k` ~500-700 for real ranges) instead of all 1,326 combos.  A value of a combo
//!   outside p's support never reaches a regret of p (it is multiplied by a reach of 0 or dropped), which is why the
//!   general walk can afford to compute it and this walk can skip it.
//! * **No allocation per node.**  A walk visits each node once, and a node's strategy depends only on its own regrets, so
//!   it is three passes over buffers that are kept: the strategies and reaches top-down (nodes in index order, parents
//!   first), the terminals, the values and regret updates bottom-up.
//! * **Terminals side by side** (`terminals.rs`): they share the board, so one pass over its hands values up to 16.
//!
//! The arithmetic is the general walk's (`Part::walk` with `Mode::Train`), in the same order, on the same values;
//! terms the general walk adds for combos outside a support are exact zeros.  The regrets and strategy sums are
//! therefore bit for bit those of the general walk (tests in `postflop.rs`: `river_walk_*`, `river_subtree_*`), and it
//! keeps them in the same layout (`na * k` over the node's support), so everything else (`finalize_avg`,
//! `exploitability`, `evaluate`, checkpoints) is unchanged and still uses the general walk.
use crate::engine::regret_match;
use crate::half::{sum_seed, Round, Row};
use crate::postflop::{blocked, mask_of, PKind, Tree, NC};
use crate::terminals::{self, Kind, Lanes, Side, Term};
use std::collections::HashMap;

/// The supports of the two players on one 5 card board of a tree (ascending combo indices), and what the terminals on
/// it need.
pub(crate) struct BoardPlan {
    sup: [Vec<u16>; 2],
    side: [Side; 2],
}

impl BoardPlan {
    /// `prior` are the solver's starting ranges, `table` the board's `Strength` (an index of `Tree::tables`) if a line of
    /// the tree is shown down on it.
    fn new(tree: &Tree, prior: &[Vec<f32>; 2], board: u64, table: Option<usize>) -> BoardPlan {
        let sup: [Vec<u16>; 2] = [0, 1].map(|p| (0..NC).filter(|&h| prior[p][h] != 0.0 && !blocked(board, h)).map(|h| h as u16).collect());
        let st = table.map(|t| &tree.tables[t]);
        BoardPlan { side: [0, 1].map(|p| Side::new(st, &sup, p)), sup }
    }
}

/// board -> its table (`Tree::tables`)
fn tables_by_board(tree: &Tree) -> HashMap<u64, usize> {
    tree.tables.iter().enumerate().map(|(i, t)| (t.mask, i)).collect()
}

/// only decisions, folds and showdowns: no chance node and no all-in run-out
fn plain(tree: &Tree, nodes: std::ops::Range<usize>) -> bool {
    tree.nodes[nodes].iter().all(|n| matches!(n.kind, PKind::Decision { .. } | PKind::Fold { .. } | PKind::Showdown { .. }))
}

/// Can the river walk train this whole tree: a 5 card board, no chance node and no all-in run-out.
pub(crate) fn applies(tree: &Tree) -> bool {
    tree.board.len() == 5 && plain(tree, 0..tree.nodes.len())
}

/// The walk of a river tree (the device's), with its board and buffers.
pub(crate) struct RiverWalk {
    plan: BoardPlan,
    scratch: SubScratch,
}

impl RiverWalk {
    pub(crate) fn new(tree: &Tree, prior: &[Vec<f32>; 2]) -> RiverWalk {
        assert!(applies(tree), "not a river tree");
        let board = mask_of(&tree.board);
        RiverWalk { plan: BoardPlan::new(tree, prior, board, tables_by_board(tree).get(&board).copied()), scratch: SubScratch::default() }
    }

    /// One training walk from the starting ranges `prior`; `regret` / `ssum` are the solver's.
    pub(crate) fn train(&mut self, ctx: &Training, regret: &mut [Row], ssum: &mut [Row], prior: &[Vec<f32>; 2]) {
        train(ctx, &self.plan, 0, ctx.tree.nodes.len(), 0, regret, ssum, [&prior[0], &prior[1]], &mut self.scratch);
    }
}

/// The river subtrees of a tree with chance nodes that `train_subtree` can walk, and their boards' plans.
pub(crate) struct RiverPlans {
    /// per node: the index in `plans` of a river subtree's root (the child of a river chance node), `u32::MAX` otherwise
    plan_of: Vec<u32>,
    plans: Vec<BoardPlan>,
}

impl RiverPlans {
    /// `None` for a tree with no river subtree under a chance node (e.g. a river tree, which `RiverWalk` trains).
    pub(crate) fn new(tree: &Tree, prior: &[Vec<f32>; 2], subtree_end: &[u32]) -> Option<RiverPlans> {
        if tree.board.len() >= 5 {
            return None;
        }
        let tables = tables_by_board(tree);
        let mut plan_of = vec![u32::MAX; tree.nodes.len()];
        let mut plans = Vec::new();
        let mut by_board: HashMap<u64, u32> = HashMap::new();
        for node in &tree.nodes {
            let PKind::Chance { children, .. } = &node.kind else { continue };
            for c in children.iter().map(|&c| c as usize) {
                if tree.nodes[c].board.len() != 5 || !plain(tree, c..subtree_end[c] as usize) {
                    continue;
                }
                let board = mask_of(&tree.nodes[c].board);
                plan_of[c] = *by_board.entry(board).or_insert_with(|| {
                    plans.push(BoardPlan::new(tree, prior, board, tables.get(&board).copied()));
                    (plans.len() - 1) as u32
                });
            }
        }
        (!plans.is_empty()).then_some(RiverPlans { plan_of, plans })
    }

    /// the plan of the river subtree whose root is `node`; `None` for any other node
    pub(crate) fn at(&self, node: usize) -> Option<&BoardPlan> {
        self.plans.get(self.plan_of[node] as usize)
    }
}

/// What a training walk reads of the solver, and how it updates.
pub(crate) struct Training<'a> {
    pub(crate) tree: &'a Tree,
    pub(crate) has_avg: &'a [bool],
    pub(crate) locks: &'a [Option<Vec<f32>>],
    /// the weight of this iteration in a CFR+ strategy average
    pub(crate) t: f32,
    /// an alternating walk: the player it updates (and computes the values of)
    pub(crate) train_only: Option<usize>,
    /// a DCFR walk: (positive regrets, negative regrets, strategy sums) discounts
    pub(crate) dcfr: Option<(f32, f32, f32)>,
    /// the iteration (`Solver::iters`): with the node, the seed of the stochastic rounding of 16 bit strategy sums
    pub(crate) iter: u32,
}

/// The buffers of a walk, kept from one (sub)tree to the next: they only grow, and hold what the last walk left.
#[derive(Default)]
pub(crate) struct SubScratch {
    /// the root's two reaches, then one per node: the reach after the action that leads to it, of the player who took it
    /// (over that player's support, a 0 after it)
    reach: Vec<Vec<f32>>,
    /// per node and player: the reach (an index of `reach`) the node is reached with
    reach_of: Vec<[u32; 2]>,
    /// per node and player: the counterfactual value of every support entry
    val: Vec<[Vec<f32>; 2]>,
    /// per decision node: the strategy of this iteration, `na * k` of the actor
    sigma: Vec<Vec<f32>>,
    /// the showdowns and the folds whose values each player needs
    terms: [[Vec<Term>; 2]; 2],
    lanes: Lanes,
    /// a 16 bit row's values in f32 (`Row::read` / `Row::update`)
    row: Vec<f32>,
}

/// `v[..n]`, whatever it holds
fn room(v: &mut Vec<f32>, n: usize) -> &mut [f32] {
    if v.len() < n {
        v.resize(n, 0.0);
    }
    &mut v[..n]
}

/// Train the river subtree of `root` (its nodes are `root..end`, its board's plan is `plan`) entered with the 1,326 wide
/// reaches `r` (the combos with the river card may be in them: they are off the supports); `regret` / `ssum` hold the
/// nodes from `base` on (as a `Part` of the general walk).  The values of both players at `root` (1,326 wide; nothing off
/// the supports, nothing for the player an alternating walk does not update) go to `out`: `out[p][h] += w * value` with
/// `Some(w)` (what a chance node's `add_scaled` adds, in the same expression), `out[p][h] = value` with `None`.  On the
/// supports they are the values the general walk would return; one of a combo outside a player's support is either 0 there
/// too (the combo is on the board) or of a combo outside the player's range, which no regret or strategy sum ever reads.
#[allow(clippy::too_many_arguments)] // the subtree, where its regrets are, its reaches, its buffers and where its values go
pub(crate) fn train_subtree(ctx: &Training, plan: &BoardPlan, root: usize, end: usize, base: usize, regret: &mut [Row], ssum: &mut [Row], r: [&[f32]; 2], sc: &mut SubScratch, out: &mut [Vec<f32>; 2], w: Option<f32>) {
    train(ctx, plan, root, end, base, regret, ssum, r, sc);
    for p in (0..2).filter(|&p| ctx.train_only.is_none_or(|o| o == p)) {
        let values = plan.sup[p].iter().zip(&sc.val[0][p]);
        match w {
            Some(w) => values.for_each(|(&h, &v)| out[p][h as usize] += w * v),
            None => values.for_each(|(&h, &v)| out[p][h as usize] = v),
        }
    }
}

/// The walk of `train_subtree`; it leaves the values at `root` in `sc.val[0]`.
#[allow(clippy::too_many_arguments)] // as `train_subtree`
fn train(ctx: &Training, plan: &BoardPlan, root: usize, end: usize, base: usize, regret: &mut [Row], ssum: &mut [Row], r: [&[f32]; 2], sc: &mut SubScratch) {
    let (tree, n) = (ctx.tree, end - root);
    let k = [plan.sup[0].len(), plan.sup[1].len()];
    let wants = |q: usize| ctx.train_only.is_none_or(|o| o == q);
    if sc.reach_of.len() < n {
        sc.reach.resize_with(n + 1, Vec::new);
        sc.reach_of.resize(n, [0; 2]);
        sc.val.resize_with(n, Default::default);
        sc.sigma.resize_with(n, Vec::new);
    }
    let SubScratch { reach, reach_of, val, sigma, terms, lanes, row } = sc;
    terms.iter_mut().flatten().for_each(Vec::clear);
    // strategies and reaches, parents first
    for p in 0..2 {
        let dst = room(&mut reach[p], k[p] + 1);
        dst.iter_mut().zip(&plan.sup[p]).for_each(|(x, &h)| *x = r[p][h as usize]);
        dst[k[p]] = 0.0;
    }
    reach_of[0] = [0, 1];
    for li in 0..n {
        let i = root + li;
        let node = &tree.nodes[i];
        // what a terminal pays out (the pot minus the rake, as the general walk pays it)
        let pot = tree.cfg.pot_paid(node.inv);
        match &node.kind {
            PKind::Decision { player, children, .. } => {
                let p = *player as usize;
                let (kp, na) = (k[p], children.len());
                debug_assert_eq!(regret[i - base].len(), na * kp, "node {} keeps its regrets over its actor's support", i);
                let sg = room(&mut sigma[li], na * kp);
                match &ctx.locks[i] {
                    // the support's entries of the locked strategy (na * NC)
                    Some(l) => (0..na).for_each(|a| sg[a * kp..].iter_mut().zip(&plan.sup[p]).for_each(|(x, &h)| *x = l[a * NC + h as usize])),
                    None => regret_match(regret[i - base].read(row), na, kp, sg),
                }
                let from = reach_of[li];
                for (a, &c) in children.iter().enumerate() {
                    let lc = c as usize - root;
                    reach_of[lc] = from;
                    reach_of[lc][p] = lc as u32 + 1;
                    // at a terminal nothing reads the actor's reach but the opponent's values
                    if !wants(1 - p) && !matches!(tree.nodes[c as usize].kind, PKind::Decision { .. }) {
                        continue;
                    }
                    let mut to = std::mem::take(&mut reach[lc + 1]);
                    let dst = room(&mut to, kp + 1);
                    for ((x, &r), &s) in dst[..kp].iter_mut().zip(&reach[from[p] as usize][..kp]).zip(&sg[a * kp..(a + 1) * kp]) {
                        *x = r * s;
                    }
                    dst[kp] = 0.0;
                    reach[lc + 1] = to;
                }
            }
            PKind::Showdown { .. } => {
                for p in (0..2).filter(|&p| wants(p)) {
                    terms[0][p].push(Term { node: li as u32, reach: reach_of[li][1 - p], a: pot, b: node.inv[p] });
                }
            }
            PKind::Fold { winner } => {
                for p in (0..2).filter(|&p| wants(p)) {
                    let worth = if p == *winner as usize { pot - node.inv[p] } else { -node.inv[p] };
                    terms[1][p].push(Term { node: li as u32, reach: reach_of[li][1 - p], a: worth, b: 0.0 });
                }
            }
            _ => unreachable!("river subtrees have no chance nodes or run-outs"),
        }
    }
    for p in (0..2).filter(|&p| wants(p)) {
        for (kind, terms) in [Kind::Showdown, Kind::Fold].into_iter().zip(&*terms) {
            terms[p].iter().for_each(|t| _ = room(&mut val[t.node as usize][p], k[p]));
            terminals::values(kind, &plan.side[p], &terms[p], reach, val, p, lanes);
        }
    }
    // values and regrets, children first
    for li in (0..n).rev() {
        let i = root + li;
        let PKind::Decision { player, children, .. } = &tree.nodes[i].kind else { continue };
        let p = *player as usize;
        let children = || children.iter().map(|&c| c as usize - root).enumerate();
        // the opponent's values add up, the actor's are weighted by the strategy (from 0, as in the general walk: a sum is
        // never -0)
        if wants(1 - p) {
            let ko = k[1 - p];
            let mut v = std::mem::take(&mut val[li][1 - p]);
            let v0 = room(&mut v, ko);
            for (a, c) in children() {
                let terms = v0.iter_mut().zip(&val[c][1 - p][..ko]);
                if a == 0 {
                    terms.for_each(|(x, &y)| *x = 0.0 + y);
                } else {
                    terms.for_each(|(x, &y)| *x += y);
                }
            }
            val[li][1 - p] = v;
        }
        if !wants(p) {
            continue;
        }
        let (kp, sg) = (k[p], &sigma[li]);
        let mut v = std::mem::take(&mut val[li][p]);
        let v0 = room(&mut v, kp);
        for (a, c) in children() {
            let terms = v0.iter_mut().zip(&val[c][p][..kp]).zip(&sg[a * kp..(a + 1) * kp]);
            if a == 0 {
                terms.for_each(|((x, &y), &s)| *x = 0.0 + s * y);
            } else {
                terms.for_each(|((x, &y), &s)| *x += s * y);
            }
        }
        if ctx.locks[i].is_none() {
            regret[i - base].update(row, Round::Nearest, |reg| {
                for (a, c) in children() {
                    let terms = reg[a * kp..(a + 1) * kp].iter_mut().zip(&val[c][p][..kp]).zip(&*v0);
                    match ctx.dcfr {
                        None => terms.for_each(|((r, &y), &x)| *r = (*r + y - x).max(0.0)),
                        Some((pos, neg, _)) => terms.for_each(|((r, &y), &x)| *r = *r * if *r > 0.0 { pos } else { neg } + (y - x)),
                    }
                }
            });
            if ctx.has_avg[i] {
                let rp = &reach[reach_of[li][p] as usize][..kp];
                ssum[i - base].update(row, Round::Stochastic(sum_seed(ctx.iter, i)), |ss| {
                    for a in 0..children().count() {
                        let terms = ss[a * kp..(a + 1) * kp].iter_mut().zip(rp).zip(&sg[a * kp..(a + 1) * kp]);
                        match ctx.dcfr {
                            None => terms.for_each(|((s, &r), &x)| *s += ctx.t * r * x),
                            Some((_, _, keep)) => terms.for_each(|((s, &r), &x)| *s = *s * keep + r * x),
                        }
                    }
                });
            }
        }
        val[li][p] = v;
    }
}
