//! The walks of a river tree, and of the river subtrees of a bigger tree, on the supports (REFACTOR_PLAN 3-3-4, 4-2, 6-1).
//!
//! In plan B the device solves one river tree (a 5 card board, ~27 nodes) for every river card the user picks, and more
//! than 99% of the nodes of a 49 x 48 flop tree are in the river subtrees under its river cards.  Both are trained here
//! instead of by the general walk (`Part::walk`), several times faster, and the subtrees are valued here too (the
//! strategies and the best responses, for the exploitability):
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
//! keeps them in the same layout (`na * k` over the node's support), so everything else (`finalize_avg`, `evaluate` of
//! river nodes, checkpoints) is unchanged and still uses the general walk.
use crate::engine::regret_match;
use crate::half::{sum_seed, Round, Row};
use crate::postflop::{blocked, mask_of, normalize_sums, PKind, Tree, NC};
use crate::suits::Suits;
use crate::terminals::{self, Kind, Lanes, Side, Term};
use std::collections::HashMap;
use std::ops::Range;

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

    /// One training walk from the starting ranges `prior`.
    pub(crate) fn train(&mut self, tree: &Tree, mut training: Training, prior: &[Vec<f32>; 2]) {
        walk(tree, &mut training, &self.plan, 0..tree.nodes.len(), [&prior[0], &prior[1]], &mut self.scratch);
    }
}

/// The river subtrees of a tree with chance nodes that `subtree` can walk, and their boards' plans.
pub(crate) struct RiverPlans {
    /// per node: the index in `plans` of a river subtree's root (the child of a river chance node), `u32::MAX` otherwise
    plan_of: Vec<u32>,
    plans: Vec<BoardPlan>,
}

impl RiverPlans {
    /// `None` for a tree with no river subtree under a chance node (e.g. a river tree, which `RiverWalk` trains).  The
    /// subtrees that `suits` leaves out (`Suits::is_image`) have no plan.
    pub(crate) fn new(tree: &Tree, prior: &[Vec<f32>; 2], subtree_end: &[u32], suits: Option<&Suits>) -> Option<RiverPlans> {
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
                if tree.nodes[c].board.len() != 5 || suits.is_some_and(|s| s.is_image(c)) || !plain(tree, c..subtree_end[c] as usize) {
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

/// What a walk is for: what the player who acts does at a decision node, and what the node learns from its values.
pub(crate) trait Task {
    /// the only player whose values are needed (`None`: both)
    fn only(&self) -> Option<usize>;
    /// the values teach the nodes something (`learn`); for that they need the reach of the player who acts
    const LEARNS: bool;
    /// player `p`, who acts at node `i`, takes the best action for every hand instead of playing a strategy
    fn best_responds(&self, i: usize, p: usize) -> bool;
    /// the strategy that is played at node `i`: `na * k` over the support `sup` of the player who acts
    fn strategy(&self, i: usize, na: usize, sup: &[u16], sigma: &mut [f32], row: &mut [Vec<f32>; 2]);
    /// The values at node `i` of the player who acts: `of(a)` after action `a`, `value` with the strategy `sigma`; `reach`
    /// is their reach of the node.
    fn learn<'v>(&mut self, i: usize, of: impl Fn(usize) -> &'v [f32], value: &[f32], sigma: &[f32], reach: &[f32], row: &mut Vec<f32>);
}

/// the entries of the support `sup` of a strategy of all the combos (`na * NC`)
fn on_support(all: &[f32], sup: &[u16], sigma: &mut [f32]) {
    for (to, from) in sigma.chunks_exact_mut(sup.len().max(1)).zip(all.as_chunks::<NC>().0) {
        to.iter_mut().zip(sup).for_each(|(x, &h)| *x = from[h as usize]);
    }
}

/// An iteration: what it reads of the solver, and the regrets and strategy sums that it updates.
pub(crate) struct Training<'a> {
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
    /// the rows of the nodes from `base` on (as a `Part` of the general walk has them)
    pub(crate) base: usize,
    pub(crate) regret: &'a mut [Row],
    pub(crate) ssum: &'a mut [Row],
}

impl Task for Training<'_> {
    const LEARNS: bool = true;
    fn only(&self) -> Option<usize> {
        self.train_only
    }
    fn best_responds(&self, _: usize, _: usize) -> bool {
        false
    }
    fn strategy(&self, i: usize, na: usize, sup: &[u16], sigma: &mut [f32], [row, _]: &mut [Vec<f32>; 2]) {
        let regret = &self.regret[i - self.base];
        debug_assert_eq!(regret.len(), na * sup.len(), "node {} keeps its regrets over its actor's support", i);
        match &self.locks[i] {
            Some(l) => on_support(l, sup, sigma),
            None => regret_match(regret.read(row), na, sup.len(), sigma),
        }
    }
    fn learn<'v>(&mut self, i: usize, of: impl Fn(usize) -> &'v [f32], value: &[f32], sigma: &[f32], reach: &[f32], row: &mut Vec<f32>) {
        if self.locks[i].is_some() {
            return;
        }
        let k = value.len().max(1);
        self.regret[i - self.base].update(row, Round::Nearest, |regret| {
            for (a, regret) in regret.chunks_exact_mut(k).enumerate() {
                let terms = regret.iter_mut().zip(of(a)).zip(value);
                match self.dcfr {
                    None => terms.for_each(|((r, &y), &x)| *r = (*r + y - x).max(0.0)),
                    Some((pos, neg, _)) => terms.for_each(|((r, &y), &x)| *r = *r * if *r > 0.0 { pos } else { neg } + (y - x)),
                }
            }
        });
        if self.has_avg[i] {
            self.ssum[i - self.base].update(row, Round::Stochastic(sum_seed(self.iter, i)), |ssum| {
                for (ssum, sigma) in ssum.chunks_exact_mut(k).zip(sigma.chunks_exact(k)) {
                    let terms = ssum.iter_mut().zip(reach).zip(sigma);
                    match self.dcfr {
                        None => terms.for_each(|((s, &r), &x)| *s += self.t * r * x),
                        Some((_, _, keep)) => terms.for_each(|((s, &r), &x)| *s = *s * keep + r * x),
                    }
                }
            });
        }
    }
}

/// An evaluation: what the strategies win, or what a player's best response to the opponent's strategy wins.
pub(crate) struct Valuing<'a> {
    pub(crate) has_avg: &'a [bool],
    pub(crate) locks: &'a [Option<Vec<f32>>],
    /// `Solver::avg`: the average strategies (an empty one is made from the strategy sums)
    pub(crate) avg: &'a [Vec<f32>],
    /// the river plays its current strategies (`Solver::set_current_strategy_from`)
    pub(crate) current: bool,
    /// the player who best-responds where they are not locked; only their values are computed
    pub(crate) best: Option<usize>,
    /// as in `Training`
    pub(crate) base: usize,
    pub(crate) regret: &'a [Row],
    pub(crate) ssum: &'a [Row],
}

impl Task for Valuing<'_> {
    const LEARNS: bool = false;
    fn only(&self) -> Option<usize> {
        self.best
    }
    fn best_responds(&self, i: usize, p: usize) -> bool {
        self.best == Some(p) && self.locks[i].is_none()
    }
    fn strategy(&self, i: usize, na: usize, sup: &[u16], sigma: &mut [f32], [row, sums]: &mut [Vec<f32>; 2]) {
        let average = self.has_avg[i] && !self.current;
        match (&self.locks[i], self.avg.get(i)) {
            (Some(l), _) => on_support(l, sup, sigma),
            (None, Some(avg)) if average && !avg.is_empty() => on_support(avg, sup, sigma),
            _ => {
                regret_match(self.regret[i - self.base].read(row), na, sup.len(), sigma);
                if average {
                    normalize_sums(self.ssum[i - self.base].read(sums), na, sup.len(), sigma);
                }
            }
        }
    }
    fn learn<'v>(&mut self, _: usize, _: impl Fn(usize) -> &'v [f32], _: &[f32], _: &[f32], _: &[f32], _: &mut Vec<f32>) {}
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
    /// the values of 16 bit rows in f32 (`Row::read` / `Row::update`)
    row: [Vec<f32>; 2],
}

/// `v[..n]`, whatever it holds
fn room(v: &mut Vec<f32>, n: usize) -> &mut [f32] {
    if v.len() < n {
        v.resize(n, 0.0);
    }
    &mut v[..n]
}

/// Where the values at the root of a river subtree go (1,326 wide): `weight` times each is added.
pub(crate) struct Sink<'a> {
    pub(crate) weight: f32,
    /// they are added again for the hand that every hand becomes in each of these maps: the river cards whose subtrees are
    /// images of this one (`suits.rs`)
    pub(crate) images: &'a [&'a [u16]],
    /// per player, what the hands win
    pub(crate) v: &'a mut [Vec<f32>; 2],
    /// per player, the mass of the opponent's hands that they meet, if that is wanted
    pub(crate) m: Option<&'a mut [Vec<f32>; 2]>,
}

/// Walk the river subtree `nodes` (its board's plan is `plan`), entered with the 1,326 wide reaches `r` (the combos with the
/// river card may be in them: they are off the supports).  Its values go to `sink`, for the hands of the supports, of the
/// player(s) that `task` needs them of.  In training they are the general walk's, added in the expression of a chance
/// node's `add_scaled`; the value of a combo outside a player's support is either 0 there too (the combo is on the board)
/// or that of a combo outside the player's range, which nothing reads.
pub(crate) fn subtree<T: Task>(tree: &Tree, task: &mut T, plan: &BoardPlan, nodes: Range<usize>, r: [&[f32]; 2], sc: &mut SubScratch, sink: Sink) {
    let n = nodes.len();
    walk(tree, task, plan, nodes, r, sc);
    let Sink { weight, images, v, mut m } = sink;
    for p in (0..2).filter(|&p| task.only().is_none_or(|o| o == p)) {
        let add = |to: &mut [f32], values: &[f32]| {
            let values = || plan.sup[p].iter().zip(values);
            values().for_each(|(&h, &x)| to[h as usize] += weight * x);
            for map in images {
                values().for_each(|(&h, &x)| to[map[h as usize] as usize] += weight * x);
            }
        };
        add(&mut v[p], &sc.val[0][p]);
        if let Some(m) = &mut m {
            // the mass that a hand meets is what it wins if the opponent folds a pot of 1 here (in the place after the nodes)
            let fold = [Term { node: n as u32, reach: 1 - p as u32, a: 1.0, b: 0.0 }];
            room(&mut sc.val[n][p], plan.sup[p].len());
            terminals::values(Kind::Fold, &plan.side[p], &fold, &sc.reach, &mut sc.val, p, &mut sc.lanes);
            add(&mut m[p], &sc.val[n][p]);
        }
    }
}

/// Walk a river (sub)tree entered with the 1,326 wide reaches `r`; the values at its root are left in `sc.val[0]`.
fn walk<T: Task>(tree: &Tree, task: &mut T, plan: &BoardPlan, nodes: Range<usize>, r: [&[f32]; 2], sc: &mut SubScratch) {
    let (root, n) = (nodes.start, nodes.len());
    let k = [plan.sup[0].len(), plan.sup[1].len()];
    let only = task.only();
    let wants = |q: usize| only.is_none_or(|o| o == q);
    if sc.reach_of.len() < n {
        sc.reach.resize_with(n + 1, Vec::new);
        sc.reach_of.resize(n, [0; 2]);
        sc.val.resize_with(n + 1, Default::default);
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
                let best = task.best_responds(i, p);
                let sg = room(&mut sigma[li], na * kp);
                if !best {
                    task.strategy(i, na, &plan.sup[p], sg, row);
                }
                let from = reach_of[li];
                for (a, &c) in children.iter().enumerate() {
                    let lc = c as usize - root;
                    reach_of[lc] = from;
                    reach_of[lc][p] = lc as u32 + 1;
                    // what reads the actor's reach: the opponent's values, and what the actor learns further down
                    let learns = T::LEARNS && matches!(tree.nodes[c as usize].kind, PKind::Decision { .. });
                    if best || !(wants(1 - p) || learns) {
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
    // values, children first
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
        let best = task.best_responds(i, p);
        for (a, c) in children() {
            let y = &val[c][p][..kp];
            if best {
                if a == 0 {
                    v0.copy_from_slice(y);
                } else {
                    v0.iter_mut().zip(y).for_each(|(x, &y)| *x = x.max(y));
                }
                continue;
            }
            let terms = v0.iter_mut().zip(y).zip(&sg[a * kp..(a + 1) * kp]);
            if a == 0 {
                terms.for_each(|((x, &y), &s)| *x = 0.0 + s * y);
            } else {
                terms.for_each(|((x, &y), &s)| *x += s * y);
            }
        }
        if T::LEARNS {
            let of = |a: usize| &val[children().nth(a).expect("an action").1][p][..kp];
            task.learn(i, of, v0, &sg[..children().len() * kp], &reach[reach_of[li][p] as usize][..kp], &mut row[0]);
        }
        val[li][p] = v;
    }
}
