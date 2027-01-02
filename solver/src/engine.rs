//! Generic n-player *vector-form* CFR+ engine.
//!
//! Every player holds one of `k` abstract hands ("classes").  A node's reach is
//! kept as a vector `r_q[h]` per player (probability that q takes the path's
//! actions with hand h).  Because hands of different players block each other
//! (card removal), the probability that player q "gets here" given that hero
//! holds `a` is `m_q[a] = sum_b P_q[a][b] * r_q[b]`, where `P_q[a][b]` is the
//! probability that q holds b given hero holds a (rows are normalised).
//!
//! Terminal payoffs (net chips for the hand):
//!   * Fold   – last player standing wins `pot - inv`, every other loses `inv`.
//!   * Showdown(x, y) – two contestants; the other players folded earlier.
//!     u_x(a,b) = pot * s(a,b) - inv_x,   u_y(b,a) = pot * (1 - s(a,b)) - inv_y
//!     where s is the pot share (raw equity for all-in, a realisation model otherwise).
//!     The two "class" matrices hold `P * s` for each side so a showdown is two mat-vecs, or the share is the raw
//!     equity and something for each of the two hands (`Class::Added`), and all pots use the same matrices.
//!   * A node's `rake` leaves the pot before it is paid out (`pot - rake` replaces `pot` above), so the
//!     payouts add up to `pot - rake` (REFACTOR_PLAN 3-2; 0 everywhere but the preflop showdowns with rake).
//!   * A node's `dead` chips (antes) are part of `pot` and of nobody's `inv`: they were paid before the hand's first
//!     decision, so they are no part of anybody's result (REFACTOR_PLAN 5-13; 0 everywhere but the games with antes).
//!
//! Multi-player CFR has no Nash guarantee, but is zero-sum overall and behaves
//! well in practice (see docs/07-preflop-model.md).  For two players this is
//! plain CFR+ with linear averaging.

pub const MAXP: usize = 9;

/// How the pots that players come to without folding are shared
pub enum Class {
    /// Every pair of hands has its share
    Table {
        /// rows = x hands, cols = y hands: P_y[a][b] * s_x(a,b)
        a: Vec<f32>,
        /// rows = y hands, cols = x hands: P_x[b][a] * s_y(b,a)
        b: Vec<f32>,
    },
    /// The raw equity and what every hand is worth above it, by player (`x`, `y` or the three `p`), less what the others' hands are worth above theirs:
    /// s_x(a,b) = equity(a,b) + above_x[a] - above_y[b]; with three players a third of the two equities, and the mean of the two others.  And this much
    /// (0 to 1) of what the hands of one range take from each other.  All these pots use the matrices of `Game::added`
    Added { above: Vec<Vec<f32>>, crowd: f32 },
}

impl Class {
    fn crowded(&self) -> bool {
        matches!(self, Class::Added { crowd, .. } if *crowd > 0.0)
    }
}

/// What the pots of `Class::Added` have in common.  The players block each other in the same way (`Game::pm`)
///
/// The hands of one range take value from each other (REFACTOR_PLAN 6-11, docs/07 §2; measured on solved flops).  The more of a range is
/// one hand, or hands that play the same part on the flops, the better the opponent's answers fit it and the less it wins; a hand
/// that is hardly in the range is paid as if it were not there.  With `p` the parts of the range that gets here and `z` how many
/// times more of it than of all hands a hand is, the range as a whole loses `crowd * (2/3 own Σ p √z + 1/2 p'Kp)` of the pot to the
/// opponents, and what a hand wins is what a little more of it adds to the total of its range (that total is concave, as the value
/// of a game is in the range one plays: the test `a_hand_is_worth_what_it_adds_to_its_range`).
pub struct Added {
    /// by the hand `b` of a range, and in it by the opponent's hand `a`: P[a][b] times the equity of `a` against `b`
    pub even: Vec<f32>,
    /// what a hand loses to itself, at `z` 1
    pub own: f32,
    /// `K` (`k * k`, symmetric): what a hand loses to a range that is all the other hand
    pub alike: Vec<f32>,
    /// the hands are the 169 classes and block each other as cards do: `cards::unblocked` is `P` times a vector
    pub cards: bool,
}

pub enum Kind {
    Decision { player: usize, children: Vec<usize> },
    Fold { winner: usize },
    Showdown { x: usize, y: usize, class: usize },
    /// Three players see the flop.  `p` is ordered out-of-position first (earliest
    /// post-flop actor) to in-position last.  With a `Class::Table` each player's share of the pot is
    /// the average of the three heads-up shares:  S_i = (s_ij + s_ik) / 3  (zero-sum).
    Showdown3 { p: [usize; 3], class: usize },
    /// Everybody else folded: every player gets a fixed value (used by the ICM games, where the value
    /// is the prize-pool equity of the resulting stacks, so folding is *not* value neutral).
    Const { vals: [f32; MAXP] },
    /// Heads-up all-in showdown valued in absolute terms: `vx[q]` is player q's value if x wins,
    /// `vy[q]` if y wins; x's / y's chance of winning with a given hand pair is the class equity.
    /// Players who folded earlier still care about the winner (their stack, hence ICM equity, changes).
    Icm { x: usize, y: usize, class: usize, vx: [f32; MAXP], vy: [f32; MAXP] },
}

pub struct Node {
    pub kind: Kind,
    /// chips each player has invested when the node is reached
    pub inv: [f32; MAXP],
    /// the player whose bet / raise is being answered (for the display, and to tell the sizes of one raise)
    pub aggressor: Option<usize>,
    /// chips the house takes from the pot at this terminal (`rake::amount`); 0 at decision nodes and without rake
    pub rake: f32,
    /// chips that are in the pot from the start and that nobody counts as his own (the antes of a tournament,
    /// `preflop::Config::ante`); 0 without antes
    pub dead: f32,
}

impl Node {
    /// what everybody has put in and the dead chips (`x + 0.0 == x`: without antes the pot is the one before they existed)
    pub fn pot(&self) -> f32 {
        self.inv.iter().sum::<f32>() + self.dead
    }
}

pub struct Game {
    pub n_players: usize,
    pub k: usize,
    /// per player q: row-normalised `P_q[a][b]` (k*k)
    pub pm: Vec<Vec<f32>>,
    /// per player: prior over hands (sums to 1)
    pub prior: Vec<Vec<f32>>,
    pub classes: Vec<Class>,
    /// for `Class::Added`
    pub added: Option<Added>,
    pub nodes: Vec<Node>,
    /// raw all-in equity table (k*k) for display statistics
    pub raw_eq: Option<Vec<f32>>,
}

/// Build the row-normalised blocker matrix `P[a][b] ∝ compat[a][b] * prior[b]`.
pub fn build_pm(k: usize, compat: &[f32], prior: &[f32]) -> Vec<f32> {
    let mut pm = vec![0f32; k * k];
    for a in 0..k {
        let mut s = 0f64;
        for b in 0..k {
            s += (compat[a * k + b] * prior[b]) as f64;
        }
        if s > 0.0 {
            for b in 0..k {
                pm[a * k + b] = (compat[a * k + b] as f64 * prior[b] as f64 / s) as f32;
            }
        }
    }
    pm
}

#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut acc = [0f32; 8];
    let (ca, ra) = a.as_chunks::<8>();
    let (cb, rb) = b.as_chunks::<8>();
    for (x, y) in ca.iter().zip(cb) {
        for i in 0..8 {
            acc[i] += x[i] * y[i];
        }
    }
    let mut s: f32 = acc.iter().sum();
    for (x, y) in ra.iter().zip(rb) {
        s += x * y;
    }
    s
}

#[inline]
pub fn matvec(mat: &[f32], x: &[f32], k: usize, out: &mut [f32]) {
    for a in 0..k {
        out[a] = dot(&mat[a * k..(a + 1) * k], x);
    }
}

/// `out` = the matrix with these columns times `x`, column by column: faster than `matvec`, which has to add up every row, and a hand that the
/// range does not have costs nothing
fn by_columns(columns: &[f32], x: &[f32], out: &mut [f32]) {
    let k = x.len();
    out.fill(0.0);
    // (without a branch: which hands these are is hard to guess)
    let (mut has, mut n) = (vec![0usize; k], 0);
    for (b, x) in x.iter().enumerate() {
        has[n] = b;
        n += (*x != 0.0) as usize;
    }
    let column = |b: usize| &columns[b * k..(b + 1) * k];
    let (fours, rest) = has[..n].as_chunks::<4>();
    for &[a, b, c, d] in fours {
        let x = [x[a], x[b], x[c], x[d]];
        for ((((out, a), b), c), d) in out.iter_mut().zip(column(a)).zip(column(b)).zip(column(c)).zip(column(d)) {
            *out += x[0] * a + x[1] * b + x[2] * c + x[3] * d;
        }
    }
    for &b in rest {
        out.iter_mut().zip(column(b)).for_each(|(out, a)| *out += x[b] * a);
    }
}

/// Regret matching: `sigma` (`na * k`, action-major) = every hand's positive regrets over their sum, even if it is about 0.
/// Action by action in blocks of hands, so that the compiler can use vectors; a hand's sum adds its actions in order.
pub fn regret_match(regret: &[f32], na: usize, k: usize, sigma: &mut [f32]) {
    const BLOCK: usize = 64;
    let even = 1.0 / na as f32;
    for from in (0..k).step_by(BLOCK) {
        let mut sum = [0f32; BLOCK];
        let sum = &mut sum[..BLOCK.min(k - from)];
        for a in 0..na {
            for (s, &r) in sum.iter_mut().zip(&regret[a * k + from..(a + 1) * k]) {
                *s += r.max(0.0);
            }
        }
        for a in 0..na {
            for ((x, &r), &s) in sigma[a * k + from..(a + 1) * k].iter_mut().zip(&regret[a * k + from..(a + 1) * k]).zip(&*sum) {
                let share = r.max(0.0) / s;
                *x = if s > 1e-12 { share } else { even };
            }
        }
    }
}

/// Every action is played in proportion to `exp(worth / alpha)`, by action and hand
fn soft_best(worth: &[f32], k: usize, alpha: f32, out: &mut [f32]) {
    let mut sum = vec![0f32; k];
    for (to, from) in out.chunks_exact_mut(k).zip(worth.chunks_exact(k)) {
        for ((x, w), s) in to.iter_mut().zip(from).zip(&mut sum) {
            *x = (w / alpha).exp();
            *s += *x;
        }
    }
    for to in out.chunks_exact_mut(k) {
        to.iter_mut().zip(&sum).for_each(|(x, s)| *x /= s);
    }
}

#[derive(Clone, Copy)]
enum Mode {
    /// the regrets there are times `keep` and what is new; the strategy goes into the average `counts` times
    Train { keep: f32, counts: f32 },
    /// `Solver::rest`; `ahead`: how much of the last change of the values is expected once more
    Rest { alpha: f32, step: f32, ahead: f32 },
    Eval,
    Br(usize),
}

struct State {
    r: Vec<f32>,
    m: Vec<f32>,
    /// `r` with all sizes of a raise taken for one: the range that takes value from a hand (`Added`; empty when no pot has it)
    seen: Vec<f32>,
    /// what the range of each player means for all the pots of `Class::Added` it can come to, from the first one until the player acts again
    kept: Vec<Option<Kept>>,
    /// the players who are settled (`Solver::settled`), and the product of their marginals
    gone: u16,
    rest: Vec<f32>,
}

impl State {
    /// the players come with `r` (`n * k`)
    fn new(g: &Game, r: Vec<f32>) -> State {
        let mut m = vec![0f32; r.len()];
        for q in 0..g.n_players {
            g.marginal(q, &r[q * g.k..(q + 1) * g.k], &mut m[q * g.k..(q + 1) * g.k]);
        }
        let seen = if g.classes.iter().any(Class::crowded) { r.clone() } else { Vec::new() };
        State { r, m, seen, kept: (0..g.n_players).map(|_| None).collect(), gone: 0, rest: vec![1.0; g.k] }
    }

    fn live(&self, q: usize) -> bool {
        self.gone >> q & 1 == 0
    }

    /// How likely all players but `these` come here, by the hand of one of `these`: the product of their marginals
    fn others(&self, these: &[usize]) -> Vec<f32> {
        let k = self.rest.len();
        let mut f = self.rest.clone();
        for q in (0..self.m.len() / k).filter(|q| self.live(*q) && !these.contains(q)) {
            f.iter_mut().zip(&self.m[q * k..(q + 1) * k]).for_each(|(f, m)| *f *= m);
        }
        f
    }
}

struct Kept {
    /// what an opponent wins of a pot on his equity against it, by his hand (0 where the range has no hand)
    even: Vec<f32>,
    /// what every hand wins more, as a share of the pot, because of what else is in the range (`Added`; empty until it is needed)
    more: Vec<f32>,
}

impl Game {
    /// `P_q` times `x`: how likely player `q` holds what `x` counts, by the hand of an opponent
    fn marginal(&self, q: usize, x: &[f32], out: &mut [f32]) {
        match &self.added {
            Some(added) if added.cards => crate::cards::unblocked(x, out),
            _ => matvec(&self.pm[q], x, self.k, out),
        }
    }
}

/// Per decision node report produced by `Solver::evaluate`.
#[derive(Clone, Default)]
pub struct NodeEval {
    pub player: usize,
    /// own reach r_p(h)
    pub weight: Vec<f32>,
    /// average strategy, na*k
    pub freq: Vec<f32>,
    /// conditional EV (net chips) of each action, na*k
    pub ev: Vec<f32>,
    /// raw equity vs the aggressor's range (random hand if none), k
    pub eq: Vec<f32>,
    /// probability that the action sequence leading here happens (all players' ranges)
    pub reach: f32,
}

pub struct Solver<'g> {
    g: &'g Game,
    pub regret: Vec<Vec<f32>>,
    pub ssum: Vec<Vec<f32>>,
    pub avg: Vec<Vec<f32>>,
    pub iters: u32,
    /// Training-time "logit tremble": with total probability `explore` every action is
    /// additionally played proportionally to exp(lambda * EV).  This keeps off-path
    /// subtrees trained against a *sensible* (EV-structured) deviating range, which
    /// avoids degenerate equilibria such as "nobody ever flat-calls because the untrained
    /// squeeze response is punishing".  Switch it off for the final averaging phase.
    pub explore: f32,
    pub lambda: f32,
    /// `[alpha, gamma]`: before iteration `t` adds to them the regrets are multiplied by `t^alpha / (t^alpha + 1)`, and its strategy counts
    /// `t^gamma` in the average.  What was learned long ago, or with the tremble on, is forgotten.  `None`: plain CFR+ (nothing, and `t`)
    pub discount: Option<[f32; 2]>,
    qlast: Vec<Vec<f32>>,
    /// the children of every decision that are sizes of one raise (none or at least two)
    sizes: Vec<Vec<usize>>,
    /// by node: who has folded (bits).  He loses the same at every end below it, so his value is known where he folds and is not carried to all of
    /// them: most players of a full table have folded nearly everywhere.  Empty without `Game::added` (the sums stay the same, bit for bit)
    pub(crate) settled: Vec<u16>,
}

/// `Solver::settled`: the players that no end of the hand below a node gives a share of the pot, and who do not act any more
fn settled(g: &Game) -> Vec<u16> {
    fn below(g: &Game, ni: usize, out: &mut [u16]) -> u16 {
        let but = |stay: &[usize]| stay.iter().fold((1u16 << g.n_players) - 1, |all, q| all & !(1 << q));
        out[ni] = match &g.nodes[ni].kind {
            Kind::Decision { player, children } => children.iter().fold(but(&[*player]), |all, &c| all & below(g, c, out)),
            Kind::Fold { winner } => but(&[*winner]),
            Kind::Showdown { x, y, .. } => but(&[*x, *y]),
            Kind::Showdown3 { p, .. } => but(p),
            Kind::Const { .. } | Kind::Icm { .. } => 0,
        };
        out[ni]
    }
    let mut out = Vec::new();
    if g.added.is_some() {
        out.resize(g.nodes.len(), 0);
        below(g, 0, &mut out);
    }
    out
}

/// The children of every decision that raise to different sizes and can lead to a flop where the hands of a range take value from each other.
/// The hands that raise to any of them count as one range there: a size that is hardly ever used has an odd range, and a hand that is not in it
/// would be worth more for that alone (REFACTOR_PLAN 6-11)
fn sizes(g: &Game) -> Vec<Vec<usize>> {
    fn crowded(g: &Game, ni: usize, known: &mut [bool]) -> bool {
        known[ni] = match &g.nodes[ni].kind {
            Kind::Decision { children, .. } => children.iter().filter(|&&c| crowded(g, c, known)).count() > 0, // (all of them are looked at)
            Kind::Showdown { class, .. } | Kind::Showdown3 { class, .. } => g.classes[*class].crowded(),
            _ => false,
        };
        known[ni]
    }
    let mut known = vec![false; g.nodes.len()];
    crowded(g, 0, &mut known);
    let raises = |n: &Node| match &n.kind {
        Kind::Decision { player, children } => {
            let to: Vec<usize> = (0..children.len()).filter(|&a| known[children[a]] && g.nodes[children[a]].aggressor == Some(*player)).collect();
            if to.len() > 1 { to } else { Vec::new() }
        }
        _ => Vec::new(),
    };
    g.nodes.iter().map(raises).collect()
}

impl<'g> Solver<'g> {
    pub fn new(g: &'g Game) -> Self {
        let mut regret = Vec::with_capacity(g.nodes.len());
        let mut ssum = Vec::with_capacity(g.nodes.len());
        let mut qlast = Vec::with_capacity(g.nodes.len());
        for n in &g.nodes {
            if let Kind::Decision { children, .. } = &n.kind {
                regret.push(vec![0f32; children.len() * g.k]);
                ssum.push(vec![0f32; children.len() * g.k]);
                qlast.push(vec![0f32; children.len() * g.k]);
            } else {
                regret.push(Vec::new());
                ssum.push(Vec::new());
                qlast.push(Vec::new());
            }
        }
        Solver { g, regret, ssum, avg: Vec::new(), iters: 0, explore: 0.0, lambda: 4.0, discount: None, qlast, sizes: sizes(g), settled: settled(g) }
    }

    /// Forget the strategy sums (keeps regrets) so the next phase averages from scratch.
    pub fn reset_average(&mut self) {
        for v in self.ssum.iter_mut() {
            for x in v.iter_mut() {
                *x = 0.0;
            }
        }
        self.iters = 0;
    }

    /// Write the training state (regrets, strategy sums, the action values the tremble remembers, the iteration count)
    /// to `path`, with `note` (what was being solved) and two numbers of the caller's (its phase and step). The file is
    /// written next to `path` and renamed over it, so a run stopped while saving keeps the previous one. A long solve
    /// saves this now and then and resumes from it after a restart (REFACTOR_PLAN 3-6: 9 seats take about 6 hours).
    pub fn save_state(&self, path: &str, note: &str, phase: u32, step: u32) -> std::io::Result<()> {
        use std::io::Write;
        let tmp = format!("{}.tmp", path);
        {
            let mut w = std::io::BufWriter::new(std::fs::File::create(&tmp)?);
            w.write_all(b"TSCK")?;
            for x in [1u32, note.len() as u32] {
                w.write_all(&x.to_le_bytes())?;
            }
            w.write_all(note.as_bytes())?;
            for x in [phase, step, self.iters, self.g.nodes.len() as u32] {
                w.write_all(&x.to_le_bytes())?;
            }
            for table in [&self.regret, &self.ssum, &self.qlast] {
                for v in table.iter() {
                    w.write_all(&(v.len() as u32).to_le_bytes())?;
                    for x in v {
                        w.write_all(&x.to_bits().to_le_bytes())?;
                    }
                }
            }
            w.flush()?;
        }
        std::fs::rename(&tmp, path)
    }

    /// Read a state written by `save_state` for the same game and `note`; returns the caller's (phase, step). A file of
    /// another game or note is refused (an error), and nothing is changed then.
    pub fn load_state(&mut self, path: &str, note: &str) -> std::io::Result<(u32, u32)> {
        let bad = |m: String| std::io::Error::new(std::io::ErrorKind::InvalidData, format!("{}: {}", path, m));
        let bytes = std::fs::read(path)?;
        let mut o = 0usize;
        let u32_at = |o: &mut usize| -> std::io::Result<u32> {
            let b = bytes.get(*o..*o + 4).ok_or_else(|| bad("too short".into()))?;
            *o += 4;
            Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        };
        if bytes.get(0..4) != Some(b"TSCK".as_slice()) {
            return Err(bad("not a solver state".into()));
        }
        o += 4;
        let version = u32_at(&mut o)?;
        let len = u32_at(&mut o)? as usize;
        if version != 1 {
            return Err(bad(format!("version {}", version)));
        }
        let saved = bytes.get(o..o + len).ok_or_else(|| bad("too short".into()))?;
        if saved != note.as_bytes() {
            return Err(bad(format!("saved for \"{}\", not \"{}\"", String::from_utf8_lossy(saved), note)));
        }
        o += len;
        let (phase, step, iters, nodes) = (u32_at(&mut o)?, u32_at(&mut o)?, u32_at(&mut o)?, u32_at(&mut o)?);
        if nodes as usize != self.g.nodes.len() {
            return Err(bad(format!("{} nodes, this game has {}", nodes, self.g.nodes.len())));
        }
        let mut tables = [self.regret.clone(), self.ssum.clone(), self.qlast.clone()];
        for table in tables.iter_mut() {
            for v in table.iter_mut() {
                let n = u32_at(&mut o)? as usize;
                if n != v.len() {
                    return Err(bad(format!("a node has {} values, here {}", n, v.len())));
                }
                for x in v.iter_mut() {
                    *x = f32::from_bits(u32_at(&mut o)?);
                }
            }
        }
        if o != bytes.len() {
            return Err(bad(format!("{} bytes left over", bytes.len() - o)));
        }
        let [regret, ssum, qlast] = tables;
        (self.regret, self.ssum, self.qlast, self.iters) = (regret, ssum, qlast, iters);
        Ok((phase, step))
    }

    fn fresh_state(&self) -> State {
        State::new(self.g, vec![1f32; self.g.n_players * self.g.k])
    }

    pub fn iterate(&mut self) {
        self.iters += 1;
        let t = self.iters as f32;
        let mut st = self.fresh_state();
        let mut out = vec![0f32; self.g.n_players * self.g.k];
        let mut none: Vec<Option<NodeEval>> = Vec::new();
        let (keep, counts) = match self.discount {
            None => (1.0, t),
            Some([alpha, gamma]) => (t.powf(alpha) / (t.powf(alpha) + 1.0), t.powf(gamma)),
        };
        self.walk(0, &mut st, &mut out, Mode::Train { keep, counts }, &mut none);
    }

    /// From here `rest` moves the average strategy (needs `finalize_avg`).  What the training has learned is given up: `regret` holds what every
    /// action is worth lately, by what is at stake, next to the best one.  `alpha` is that of the first `rest`
    pub fn start_rest(&mut self, alpha: f32) {
        for (worth, avg) in self.regret.iter_mut().zip(&self.avg) {
            worth.iter_mut().zip(avg).for_each(|(w, x)| *w = alpha * x.max(1e-3).ln());
        }
        self.iters = 0;
        self.go_on_resting(alpha);
    }

    /// What is played, from a state saved between two `rest`s (`load_state`); `alpha` is that of the last one
    pub fn go_on_resting(&mut self, alpha: f32) {
        let k = self.g.k;
        self.avg = self.regret.iter().map(|worth| vec![0f32; worth.len()]).collect();
        for (avg, worth) in self.avg.iter_mut().zip(&self.regret) {
            soft_best(worth, k, alpha, avg);
        }
    }

    /// One step to the strategies that stand still.  CFR+ goes round and round an equilibrium, and only the average of what was played comes near it.
    /// Where three players meet, or the hands of a range take value from each other, that average is not the best there is against the averages of
    /// the others, however long it runs: single decisions stay 0.1 to 0.8 bb apart.  Here everybody plays `avg`, and every hand turns to what is worth
    /// more against the others' `avg`, until it plays an action that is worth less by `alpha` of what is at stake (the pot, and twice the largest bet)
    /// e times more rarely.  What an action is worth is the mean of about the last `1 / (alpha x step)` iterations, and the next one is expected to
    /// change as much as the last one did: without that the circles do not get smaller.
    pub fn rest(&mut self, alpha: f32, step: f32) {
        self.iters += 1;
        let ahead = if self.iters == 1 { 0.0 } else { 1.0 };
        let mut st = self.fresh_state();
        let mut out = vec![0f32; self.g.n_players * self.g.k];
        self.walk(0, &mut st, &mut out, Mode::Rest { alpha, step, ahead }, &mut Vec::new());
    }

    /// Freeze the average strategy (falls back to the current regret-matching
    /// strategy for hands that never reach a node).
    pub fn finalize_avg(&mut self) {
        let k = self.g.k;
        self.avg = Vec::with_capacity(self.g.nodes.len());
        for (i, n) in self.g.nodes.iter().enumerate() {
            if let Kind::Decision { children, .. } = &n.kind {
                let na = children.len();
                let mut fb = vec![0f32; na * k];
                regret_match(&self.regret[i], na, k, &mut fb);
                let mut sg = vec![0f32; na * k];
                for h in 0..k {
                    let mut s = 0f32;
                    for a in 0..na {
                        s += self.ssum[i][a * k + h];
                    }
                    for a in 0..na {
                        sg[a * k + h] = if s > 1e-20 { self.ssum[i][a * k + h] / s } else { fb[a * k + h] };
                    }
                }
                self.avg.push(sg);
            } else {
                self.avg.push(Vec::new());
            }
        }
    }

    /// EV of each player at the root under the average strategy (needs `finalize_avg`).
    pub fn root_values(&mut self) -> Vec<f32> {
        let (n, k) = (self.g.n_players, self.g.k);
        let mut st = self.fresh_state();
        let mut out = vec![0f32; n * k];
        let mut none = Vec::new();
        self.walk(0, &mut st, &mut out, Mode::Eval, &mut none);
        (0..n).map(|p| dot(&self.g.prior[p], &out[p * k..(p + 1) * k])).collect()
    }

    /// Best-response gain per player against everybody else's average strategy,
    /// in chips (needs `finalize_avg`).  For 2-player zero-sum games the sum of
    /// the gains is the exploitability.
    pub fn br_gaps(&mut self) -> Vec<f32> {
        let (n, k) = (self.g.n_players, self.g.k);
        let vals = self.root_values();
        let mut gaps = Vec::new();
        for p in 0..n {
            let mut st = self.fresh_state();
            let mut out = vec![0f32; n * k];
            let mut none = Vec::new();
            self.walk(0, &mut st, &mut out, Mode::Br(p), &mut none);
            let br = dot(&self.g.prior[p], &out[p * k..(p + 1) * k]);
            gaps.push((br - vals[p]).max(0.0));
        }
        gaps
    }

    /// Full per-node report under the average strategy (needs `finalize_avg`).
    pub fn evaluate(&mut self) -> Vec<Option<NodeEval>> {
        let (n, k) = (self.g.n_players, self.g.k);
        let mut st = self.fresh_state();
        let mut out = vec![0f32; n * k];
        let mut ev: Vec<Option<NodeEval>> = vec![None; self.g.nodes.len()];
        self.walk(0, &mut st, &mut out, Mode::Eval, &mut ev);
        ev
    }

    /// The values (net chips, `n * k`) of terminal `ni` when every player can hold every hand (all reaches 1), as
    /// `walk` computes them there.  For tests of the payoffs (the rake tests in `preflop.rs`).
    #[cfg(test)]
    pub(crate) fn terminal_values(&self, ni: usize) -> Vec<f32> {
        let mut st = self.fresh_state();
        let mut out = vec![0f32; self.g.n_players * self.g.k];
        self.terminal(ni, &mut st, &mut out);
        out
    }

    /// What every hand of player `q` wins more (or less), as a share of the pot, because of what else is in its range (`Added`)
    fn crowding(&self, q: usize, added: &Added, st: &State) -> Vec<f32> {
        let (k, prior) = (self.g.k, &self.g.prior[q]);
        let r = &st.seen[q * k..(q + 1) * k];
        let width = dot(prior, r);
        if width <= 0.0 {
            return vec![0.0; k];
        }
        let p: Vec<f32> = prior.iter().zip(r).map(|(n, r)| n * r / width).collect();
        // a hand that is most of a tiny range: the measured ranges have 0.4% of all hands and more
        let own: Vec<f32> = r.iter().map(|r| added.own * (r / width).min(250.0).sqrt()).collect();
        let mut alike = vec![0f32; k];
        by_columns(&added.alike, &p, &mut alike);
        let even = dot(&p, &own) / 3.0 + dot(&p, &alike) / 2.0;
        own.iter().zip(&alike).map(|(o, a)| even - o - a).collect()
    }

    /// Have what the ranges of `players` mean for a pot of `Class::Added`
    fn keep(&self, players: &[usize], crowd: f32, st: &mut State) {
        let (k, added) = (self.g.k, self.g.added.as_ref().expect("Class::Added without Game::added"));
        for &q in players {
            let mut kept = st.kept[q].take().unwrap_or_else(|| {
                let mut even = vec![0f32; k];
                by_columns(&added.even, &st.r[q * k..(q + 1) * k], &mut even);
                Kept { even, more: Vec::new() }
            });
            if crowd > 0.0 && kept.more.is_empty() {
                kept.more = self.crowding(q, added, st);
            }
            st.kept[q] = Some(kept);
        }
    }

    /// What every hand of player `q` wins above its equity in a pot of `Class::Added`, as a share of it, when the line gives it `line`; and
    /// what an opponent expects to lose by it, by his own hand
    fn above(&self, q: usize, line: &[f32], crowd: f32, st: &State) -> [Vec<f32>; 2] {
        let k = self.g.k;
        let mut above = line.to_vec();
        if crowd > 0.0 {
            above.iter_mut().zip(&st.kept[q].as_ref().unwrap().more).for_each(|(a, m)| *a += crowd * m);
        }
        let met: Vec<f32> = st.r[q * k..(q + 1) * k].iter().zip(&above).map(|(r, a)| r * a).collect();
        let mut lost = vec![0f32; k];
        self.g.marginal(q, &met, &mut lost);
        [above, lost]
    }

    /// out[q][h] = -inv_q * prod_{q' != q} m_q'[h]: player `q` loses what he has put in at node `ni`
    fn lose(&self, ni: usize, q: usize, st: &State, out: &mut [f32]) {
        let (k, inv) = (self.g.k, self.g.nodes[ni].inv[q]);
        let out = &mut out[q * k..(q + 1) * k];
        if inv == 0.0 {
            out.fill(-inv);
        } else {
            out.iter_mut().zip(st.others(&[q])).for_each(|(o, f)| *o = -inv * f);
        }
    }

    fn terminal(&self, ni: usize, st: &mut State, out: &mut [f32]) {
        let g = self.g;
        let (n, k) = (g.n_players, g.k);
        let node = &g.nodes[ni];
        // the pot the players share; `x - 0.0 == x`, so without rake every value is the same as before, bit for bit
        let pot = node.pot() - node.rake;
        // the "everybody else" payoff (whoever is settled has his already)
        for q in (0..n).filter(|&q| st.live(q)) {
            self.lose(ni, q, st, out);
        }
        match &node.kind {
            Kind::Fold { winner } => {
                let w = *winner;
                out[w * k..(w + 1) * k].iter_mut().zip(st.others(&[w])).for_each(|(o, f)| *o = (pot - node.inv[w]) * f);
            }
            Kind::Showdown { x, y, class } => {
                let (x, y) = (*x, *y);
                let f = st.others(&[x, y]);
                match &g.classes[*class] {
                    Class::Table { a, b } => {
                        let mut tmp = vec![0f32; k];
                        matvec(a, &st.r[y * k..(y + 1) * k], k, &mut tmp);
                        for h in 0..k {
                            out[x * k + h] = f[h] * (pot * tmp[h] - node.inv[x] * st.m[y * k + h]);
                        }
                        matvec(b, &st.r[x * k..(x + 1) * k], k, &mut tmp);
                        for h in 0..k {
                            out[y * k + h] = f[h] * (pot * tmp[h] - node.inv[y] * st.m[x * k + h]);
                        }
                    }
                    Class::Added { above, crowd } => {
                        self.keep(&[x, y], *crowd, st);
                        let (won, lost) = (self.above(x, &above[0], *crowd, st), self.above(y, &above[1], *crowd, st));
                        for (q, o, [above, _], [_, lost]) in [(x, y, &won, &lost), (y, x, &lost, &won)] {
                            let (even, m) = (&st.kept[o].as_ref().unwrap().even[..k], &st.m[o * k..(o + 1) * k]);
                            let out = &mut out[q * k..(q + 1) * k];
                            for h in 0..k {
                                out[h] = f[h] * (pot * (even[h] + above[h] * m[h] - lost[h]) - node.inv[q] * m[h]);
                            }
                        }
                    }
                }
            }
            Kind::Showdown3 { p: trio, class } => {
                let f = st.others(trio);
                match &g.classes[*class] {
                    Class::Table { a, b } => {
                        // s[i][h] accumulates sum_j (Mat_ij r_j)(h) * m_third(h), for trio slot i
                        let mut sacc = [vec![0f32; k], vec![0f32; k], vec![0f32; k]];
                        let mut tmp = vec![0f32; k];
                        for (oi, ii) in [(0usize, 1usize), (0, 2), (1, 2)] {
                            let (oop, ip) = (trio[oi], trio[ii]);
                            let third = trio[3 - oi - ii];
                            // IP hand vs OOP range
                            matvec(a, &st.r[oop * k..(oop + 1) * k], k, &mut tmp);
                            for h in 0..k {
                                sacc[ii][h] += tmp[h] * st.m[third * k + h];
                            }
                            // OOP hand vs IP range
                            matvec(b, &st.r[ip * k..(ip + 1) * k], k, &mut tmp);
                            for h in 0..k {
                                sacc[oi][h] += tmp[h] * st.m[third * k + h];
                            }
                        }
                        for slot in 0..3 {
                            let i = trio[slot];
                            let (j, l) = (trio[(slot + 1) % 3], trio[(slot + 2) % 3]);
                            for h in 0..k {
                                out[i * k + h] = f[h] * (pot / 3.0 * sacc[slot][h] - node.inv[i] * st.m[j * k + h] * st.m[l * k + h]);
                            }
                        }
                    }
                    Class::Added { above, crowd } => {
                        self.keep(trio, *crowd, st);
                        let worth = [0, 1, 2].map(|slot: usize| self.above(trio[slot], &above[slot], *crowd, st));
                        for slot in 0..3 {
                            let [(even1, lost1, m1), (even2, lost2, m2)] = [(slot + 1) % 3, (slot + 2) % 3].map(|o| {
                                let q = trio[o];
                                (&st.kept[q].as_ref().unwrap().even[..k], &worth[o][1][..k], &st.m[q * k..(q + 1) * k])
                            });
                            let (above, inv) = (&worth[slot][0][..k], node.inv[trio[slot]]);
                            let out = &mut out[trio[slot] * k..(trio[slot] + 1) * k];
                            for h in 0..k {
                                let share = (even1[h] * m2[h] + even2[h] * m1[h]) / 3.0 + above[h] * m1[h] * m2[h] - 0.5 * (lost1[h] * m2[h] + lost2[h] * m1[h]);
                                out[h] = f[h] * (pot * share - inv * m1[h] * m2[h]);
                            }
                        }
                    }
                }
            }
            Kind::Const { vals } => {
                for h in 0..k {
                    for q in 0..n {
                        let mut p = 1f32;
                        for q2 in 0..n {
                            if q2 != q {
                                p *= st.m[q2 * k + h];
                            }
                        }
                        out[q * k + h] = vals[q] * p;
                    }
                }
            }
            Kind::Icm { x, y, class, vx, vy } => {
                let (x, y) = (*x, *y);
                let Class::Table { a, b } = &g.classes[*class] else { panic!("an ICM all-in needs a table") };
                let mut tmp_x = vec![0f32; k];
                let mut tmp_y = vec![0f32; k];
                // tmp_x[a] = sum_b P_y[a][b] s(a,b) r_y[b]      (x holds a: prob. of "y has a hand and x wins")
                matvec(a, &st.r[y * k..(y + 1) * k], k, &mut tmp_x);
                matvec(b, &st.r[x * k..(x + 1) * k], k, &mut tmp_y);
                // folded players: F(h) = prod of the other folded players' marginals
                let folded: Vec<usize> = (0..n).filter(|&q| q != x && q != y).collect();
                // joint (x, y) factors seen by a folded player holding h:
                //   mxy[h] = sum_a P_x[h][a] r_x[a] m_y[a]      sx[h] = sum_a P_x[h][a] r_x[a] tmp_x[a]
                let mut rx_my = vec![0f32; k];
                let mut rx_tx = vec![0f32; k];
                for a in 0..k {
                    let w = st.r[x * k + a];
                    rx_my[a] = w * st.m[y * k + a];
                    rx_tx[a] = w * tmp_x[a];
                }
                let mut mxy = vec![0f32; k];
                let mut sx = vec![0f32; k];
                matvec(&g.pm[x], &rx_my, k, &mut mxy);
                matvec(&g.pm[x], &rx_tx, k, &mut sx);
                for h in 0..k {
                    // contestants: other folded players' marginals only
                    let mut f = 1f32;
                    for &q in &folded {
                        f *= st.m[q * k + h];
                    }
                    out[x * k + h] = f * (vy[x] * st.m[y * k + h] + (vx[x] - vy[x]) * tmp_x[h]);
                    out[y * k + h] = f * (vx[y] * st.m[x * k + h] + (vy[y] - vx[y]) * tmp_y[h]);
                    for &q in &folded {
                        let mut fq = 1f32;
                        for &q2 in &folded {
                            if q2 != q {
                                fq *= st.m[q2 * k + h];
                            }
                        }
                        out[q * k + h] = fq * (vy[q] * mxy[h] + (vx[q] - vy[q]) * sx[h]);
                    }
                }
            }
            Kind::Decision { .. } => unreachable!(),
        }
    }

    fn walk(&mut self, ni: usize, st: &mut State, out: &mut [f32], mode: Mode, ev: &mut Vec<Option<NodeEval>>) {
        let folded = self.settled.get(ni).map_or(0, |s| s & !st.gone);
        if folded == 0 {
            return self.play(ni, st, out, mode, ev);
        }
        let before = (st.gone, st.rest.clone());
        let folded: Vec<usize> = (0..self.g.n_players).filter(|q| folded >> q & 1 == 1).collect();
        for &q in &folded {
            self.lose(ni, q, st, out);
        }
        let k = self.g.k;
        for &q in &folded {
            st.rest.iter_mut().zip(&st.m[q * k..(q + 1) * k]).for_each(|(f, m)| *f *= m);
            st.gone |= 1 << q;
        }
        self.play(ni, st, out, mode, ev);
        (st.gone, st.rest) = before;
    }

    /// `walk` for the players who are not settled
    fn play(&mut self, ni: usize, st: &mut State, out: &mut [f32], mode: Mode, ev: &mut Vec<Option<NodeEval>>) {
        let g: &'g Game = self.g;
        let (n, k) = (g.n_players, g.k);
        let node = &g.nodes[ni];
        let (p, children) = match &node.kind {
            Kind::Decision { player, children } => (*player, children),
            _ => {
                self.terminal(ni, st, out);
                return;
            }
        };
        let na = children.len();
        let mut sigma = vec![0f32; na * k];
        match mode {
            Mode::Train { .. } => {
                regret_match(&self.regret[ni], na, k, &mut sigma);
                if self.explore > 0.0 && na <= 8 {
                    let (eps, lam) = (self.explore, self.lambda);
                    for h in 0..k {
                        let mut mx = f32::MIN;
                        for a in 0..na {
                            mx = mx.max(self.qlast[ni][a * k + h]);
                        }
                        let mut ex = [0f32; 8];
                        let mut tot = 0f32;
                        for a in 0..na {
                            ex[a] = ((self.qlast[ni][a * k + h] - mx) * lam).exp();
                            tot += ex[a];
                        }
                        for a in 0..na {
                            sigma[a * k + h] = (1.0 - eps) * sigma[a * k + h] + eps * ex[a] / tot;
                        }
                    }
                }
            }
            _ => sigma.copy_from_slice(&self.avg[ni]),
        }
        let old_r: Vec<f32> = st.r[p * k..(p + 1) * k].to_vec();
        let old_m: Vec<f32> = st.m[p * k..(p + 1) * k].to_vec();
        let old_seen: Option<Vec<f32>> = st.seen.get(p * k..(p + 1) * k).map(|r| r.to_vec());
        let old_kept = st.kept[p].take();
        let z = st.others(&[p]);
        let live: Vec<usize> = (0..n).filter(|&q| q != p && st.live(q)).collect();
        for &q in &live {
            out[q * k..(q + 1) * k].fill(0.0);
        }
        let mut child_p = vec![0f32; na * k];
        let mut child_out = vec![0f32; n * k];
        for a in 0..na {
            for h in 0..k {
                st.r[p * k + h] = old_r[h] * sigma[a * k + h];
            }
            if let Some(old) = &old_seen {
                let sizes = &self.sizes[ni];
                let one = if sizes.contains(&a) { sizes.as_slice() } else { &[a] };
                let seen = &mut st.seen[p * k..(p + 1) * k];
                seen.fill(0.0);
                for b in one {
                    seen.iter_mut().zip(&sigma[b * k..(b + 1) * k]).for_each(|(s, x)| *s += x);
                }
                seen.iter_mut().zip(old).for_each(|(s, r)| *s *= r);
            }
            g.marginal(p, &st.r[p * k..(p + 1) * k], &mut st.m[p * k..(p + 1) * k]);
            st.kept[p] = None;
            self.walk(children[a], st, &mut child_out, mode, ev);
            for &q in &live {
                out[q * k..(q + 1) * k].iter_mut().zip(&child_out[q * k..(q + 1) * k]).for_each(|(sum, x)| *sum += x);
            }
            child_p[a * k..(a + 1) * k].copy_from_slice(&child_out[p * k..(p + 1) * k]);
        }
        st.r[p * k..(p + 1) * k].copy_from_slice(&old_r);
        st.m[p * k..(p + 1) * k].copy_from_slice(&old_m);
        st.kept[p] = old_kept;
        if let Some(old) = &old_seen {
            st.seen[p * k..(p + 1) * k].copy_from_slice(old);
        }

        let mut own = vec![0f32; k];
        for h in 0..k {
            own[h] = match mode {
                Mode::Br(bp) if bp == p => (0..na).map(|a| child_p[a * k + h]).fold(f32::MIN, f32::max),
                _ => (0..na).map(|a| sigma[a * k + h] * child_p[a * k + h]).sum(),
            };
        }
        out[p * k..(p + 1) * k].copy_from_slice(&own);

        match mode {
            Mode::Train { keep, counts } => {
                for a in 0..na {
                    for h in 0..k {
                        let i = a * k + h;
                        if z[h] > 1e-9 {
                            self.qlast[ni][i] = child_p[i] / z[h];
                        }
                        self.regret[ni][i] = (self.regret[ni][i] * keep + child_p[i] - own[h]).max(0.0);
                        self.ssum[ni][i] += counts * old_r[h] * sigma[i];
                    }
                }
            }
            Mode::Rest { alpha, step, ahead } => {
                let at_stake = node.pot() + 2.0 * node.inv.iter().fold(0f32, |m, &x| m.max(x));
                let rate = alpha * step / (1.0 + alpha * step);
                let worth = &mut self.regret[ni];
                // (a hand that the others never let get here keeps what it has)
                for h in (0..k).filter(|&h| z[h] > 1e-12) {
                    let mut most = f32::MIN;
                    for a in 0..na {
                        let i = a * k + h;
                        let now = child_p[i] / z[h];
                        let last = std::mem::replace(&mut self.qlast[ni][i], now);
                        worth[i] += rate * ((now + ahead * (now - last)) / at_stake - worth[i]);
                        most = most.max(worth[i]);
                    }
                    // (nothing is played less than once in e^12 times)
                    (0..na).for_each(|a| worth[a * k + h] = (worth[a * k + h] - most).max(-12.0 * alpha));
                }
                soft_best(worth, k, alpha, &mut self.avg[ni]);
            }
            Mode::Eval => {
                if ev.len() == g.nodes.len() {
                    let mut e = NodeEval { player: p, weight: old_r.clone(), freq: sigma.clone(), ..Default::default() };
                    e.ev = vec![0f32; na * k];
                    for a in 0..na {
                        for h in 0..k {
                            e.ev[a * k + h] = if z[h] > 1e-12 { child_p[a * k + h] / z[h] } else { 0.0 };
                        }
                    }
                    e.reach = (0..n).map(|q| dot(&g.prior[q], &st.r[q * k..(q + 1) * k])).product();
                    if let Some(eq) = &g.raw_eq {
                        let mut v = vec![0.5f32; k];
                        let opp = node.aggressor.unwrap_or((p + 1) % n);
                        for h in 0..k {
                            let mut num = 0f64;
                            let mut den = 0f64;
                            for b in 0..k {
                                let w = g.pm[opp][h * k + b] as f64
                                    * if node.aggressor.is_some() { st.r[opp * k + b] as f64 } else { 1.0 };
                                num += w * eq[h * k + b] as f64;
                                den += w;
                            }
                            if den > 1e-12 {
                                v[h] = (num / den) as f32;
                            }
                        }
                        e.eq = v;
                    }
                    ev[ni] = Some(e);
                }
            }
            Mode::Br(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    /// Two or three players, four hands that do not block each other, one showdown for a pot of 10 (2 of it dead): what the first player wins
    /// goes with his hand's number (a tenth of the pot each, whatever the others hold).
    fn one_showdown(players: usize, crowd: Option<[f32; 2]>) -> Game {
        let k = 4;
        let pm = build_pm(k, &vec![1.0; k * k], &[0.1, 0.2, 0.3, 0.4]);
        let (kind, first) = if players == 2 { (Kind::Showdown { x: 0, y: 1, class: 0 }, 0) } else { (Kind::Showdown3 { p: [2, 1, 0], class: 0 }, 2) };
        let mut inv = [0f32; MAXP];
        inv[..players].fill(8.0 / players as f32);
        let [own, alike] = crowd.unwrap_or_default();
        Game {
            n_players: players,
            k,
            classes: vec![Class::Added { above: (0..players).map(|slot| (0..k).map(|h| if slot == first { 0.1 * h as f32 } else { 0.0 }).collect()).collect(), crowd: if crowd.is_some() { 0.5 } else { 0.0 } }],
            // hands 0 and 1 play the same part, 2 and 3 another; every hand is alike to itself
            added: Some(Added { even: (0..16).map(|i| 0.5 * pm[i % 4 * 4 + i / 4]).collect(), own, alike: (0..16).map(|i| if (i / 4) / 2 == (i % 4) / 2 { alike } else { 0.0 }).collect(), cards: false }),
            pm: vec![pm; players],
            prior: vec![vec![0.1, 0.2, 0.3, 0.4]; players],
            nodes: vec![Node { kind, inv, aggressor: None, rake: 0.0, dead: 2.0 }],
            raw_eq: None,
        }
    }

    /// what every hand of every player wins at the showdown when the players come to it with `reach`
    fn won(g: &Game, reach: &[[f32; 4]]) -> Vec<[f32; 4]> {
        let mut out = vec![0f32; g.n_players * g.k];
        Solver::new(g).terminal(0, &mut State::new(g, reach.concat()), &mut out);
        out.as_chunks::<4>().0.to_vec()
    }

    /// what a hand loses to itself, and to a range that is all hands like it
    fn crowd(own: f32, alike: f32) -> Option<[f32; 2]> {
        Some([own, alike])
    }

    /// Shares that are the equity and something for each hand are paid as counted deal by deal, and (for two players) as a table pays that says the
    /// same for every pair of hands: with others who folded, and hands that block each other
    #[test]
    fn added_shares_pay_what_every_deal_pays() {
        let (mut rng, k) = (Rng::new(21), 6);
        let mut some = |n: usize, from: f32, to: f32| -> Vec<f32> { (0..n).map(|_| from + (to - from) * rng.unit() as f32).collect() };
        for who in [&[3, 1][..], &[3, 0, 2]] {
            let prior: Vec<f32> = vec![1.0 / k as f32; k];
            let pm = build_pm(k, &some(k * k, 0.5, 1.0), &prior);
            let e = some(k * k, 0.2, 0.8);
            let equity = |a: usize, b: usize| if a < b { e[a * k + b] } else if a > b { 1.0 - e[b * k + a] } else { 0.5 };
            let above: Vec<Vec<f32>> = who.iter().map(|_| some(k, -0.1, 0.2)).collect();
            let added = Added { even: (0..k * k).map(|i| pm[i % k * k + i / k] * equity(i % k, i / k)).collect(), own: 0.0, alike: vec![0.0; k * k], cards: false };
            let (rake, inv) = (0.3, [3.0, 3.0, 3.0, 3.0, 0.5, 0.0, 0.0, 0.0, 0.0]);
            let game = |class: Class, added: Option<Added>| Game {
                n_players: 5,
                k,
                pm: vec![pm.clone(); 5],
                prior: vec![prior.clone(); 5],
                classes: vec![class],
                added,
                nodes: vec![Node { kind: if let &[x, y, z] = who { Kind::Showdown3 { p: [x, y, z], class: 0 } } else { Kind::Showdown { x: who[0], y: who[1], class: 0 } }, inv, aggressor: None, rake, dead: 0.0 }],
                raw_eq: None,
            };
            let reach = some(5 * k, 0.0, 1.0);
            let paid = |g: Game| {
                let mut out = vec![0f32; 5 * k];
                Solver::new(&g).terminal(0, &mut State::new(&g, reach.clone()), &mut out);
                out
            };
            let by_sum = paid(game(Class::Added { above: above.clone(), crowd: 0.0 }, Some(added)));
            // every deal of the others who are in, times how likely those who folded are to have done so
            let pot = inv.iter().sum::<f32>() - rake;
            let met = |q: usize, a: usize, b: usize| pm[a * k + b] * reach[q * k + b];
            for (i, &q) in who.iter().enumerate() {
                let others: Vec<usize> = (0..who.len()).filter(|&j| j != i).collect();
                for a in 0..k {
                    let folded: f32 = (0..5).filter(|p| !who.contains(p)).map(|p| (0..k).map(|b| met(p, a, b)).sum::<f32>()).product();
                    let mut wins = 0.0;
                    for deal in 0..k.pow(others.len() as u32) {
                        let theirs: Vec<(usize, usize)> = others.iter().enumerate().map(|(n, &j)| (j, deal / k.pow(n as u32) % k)).collect();
                        let of = theirs.len() as f32;
                        let share: f32 = above[i][a] + theirs.iter().map(|&(j, b)| equity(a, b) * 2.0 / (of * (of + 1.0)) - above[j][b] / of).sum::<f32>();
                        wins += theirs.iter().map(|&(j, b)| met(who[j], a, b)).product::<f32>() * (pot * share - inv[q]);
                    }
                    assert!((by_sum[q * k + a] - folded * wins).abs() < 2e-5, "player {}, hand {}: {} by the sum, {} deal by deal", q, a, by_sum[q * k + a], folded * wins);
                }
            }
            if let [x, y] = &above[..] {
                let share = |a: usize, b: usize| equity(a, b) + x[a] - y[b];
                let by_table = paid(game(Class::Table { a: (0..k * k).map(|i| pm[i] * share(i / k, i % k)).collect(), b: (0..k * k).map(|i| pm[i] * (1.0 - share(i % k, i / k))).collect() }, None));
                assert!(by_table.iter().any(|v| v.abs() > 0.05), "{:?}", by_table);
                for (i, (t, s)) in by_table.iter().zip(&by_sum).enumerate() {
                    assert!((t - s).abs() < 2e-6, "player {}, hand {}: {} by the table, {} by the sum", i / k, i % k, t, s);
                }
            }
        }
    }

    /// REFACTOR_PLAN 6-11: hands of one range take value from each other.  A hand that is not played wins more than the same hand played
    /// always, a hand like the ones that are played wins less than one that is not, and only the mix counts, not how often it comes
    #[test]
    fn hands_of_a_range_take_value_from_each_other() {
        let all = [1.0; 4];
        let plain = won(&one_showdown(2, None), &[[1.0, 0.0, 0.0, 0.0], all]);
        // only hand 0 is played: a tenth of all hands, ten times as much of the range
        let own = won(&one_showdown(2, crowd(0.03, 0.0)), &[[1.0, 0.0, 0.0, 0.0], all]);
        // half (`part`) of 0.03 x sqrt(10) x (1/3 for any hand, 1/3 - 1 for the hand itself), and y has all hands: 0.03 x 0.5 x 2/3 from each of x's
        let (s, y) = (0.5 * 0.03 * 10f32.sqrt(), 0.5 * 0.03 * 2.0 / 3.0);
        for (h, want) in [(0, s * (1.0 / 3.0 - 1.0)), (1, s / 3.0), (2, s / 3.0), (3, s / 3.0)] {
            assert!((own[0][h] - plain[0][h] - 10.0 * (want + y)).abs() < 1e-5, "hand {}: {} more", h, own[0][h] - plain[0][h]);
        }
        let alike = won(&one_showdown(2, crowd(0.0, 0.2)), &[[1.0, 0.0, 0.0, 0.0], all]);
        let more = |h: usize| alike[0][h] - plain[0][h];
        assert!((more(0) - more(1)).abs() < 1e-6 && (more(2) - more(3)).abs() < 1e-6, "hands that play the same part are worth the same");
        assert!((more(2) - more(0) - 10.0 * 0.5 * 0.2).abs() < 1e-5, "{} against {}", more(2), more(0));
        // a third as often, the same mix
        let g = one_showdown(2, crowd(0.03, 0.2));
        let (often, seldom) = (won(&g, &[[0.9, 0.3, 0.0, 0.6], all]), won(&g, &[[0.3, 0.1, 0.0, 0.2], all]));
        for h in 0..4 {
            assert!((often[0][h] - seldom[0][h]).abs() < 1e-5 && (often[1][h] - 3.0 * seldom[1][h]).abs() < 1e-5, "hand {}", h);
        }
        // a range nobody comes with
        assert!(won(&g, &[[0.0; 4], all]).concat().iter().all(|v| v.is_finite()));
    }

    /// What a hand wins is what a little more of it adds to the total of its range (the value of a game in the range one plays), that total
    /// is concave (mixed ranges win at least the mean of their parts), and what one player wins more the others lose.
    #[test]
    fn a_hand_is_worth_what_it_adds_to_its_range() {
        let mut rng = Rng::new(9);
        for players in [2, 3] {
            let g = one_showdown(players, crowd(0.05, 0.3));
            let mut range = || [0; 4].map(|_| 0.1 + 0.8 * rng.unit() as f32);
            for _ in 0..20 {
                let others: Vec<[f32; 4]> = (1..players).map(|_| range()).collect();
                let with = |x: [f32; 4]| won(&g, &[&[x][..], &others].concat());
                let total = |x: [f32; 4]| with(x)[0].iter().zip(x).zip(&g.prior[0]).map(|((v, r), p)| (v * r * p) as f64).sum::<f64>();
                let (x, z) = (range(), range());
                let values = with(x);
                for h in 0..4 {
                    let (mut up, mut down) = (x, x);
                    (up[h], down[h]) = (x[h] + 0.05, x[h] - 0.05);
                    let adds = (total(up) - total(down)) / (0.1 * g.prior[0][h] as f64);
                    assert!((adds - values[0][h] as f64).abs() < 0.01 * others.len() as f64, "{} players, hand {}: wins {}, adds {}", players, h, values[0][h], adds);
                }
                let middle = [0, 1, 2, 3].map(|h| 0.5 * (x[h] + z[h]));
                assert!(total(middle) >= 0.5 * (total(x) + total(z)) - 1e-6, "{} players: not concave", players);

                let reach = [&[x][..], &others].concat();
                let held = |q: usize| (0..4).map(|h| g.prior[q][h] * reach[q][h]).sum::<f32>();
                let sum: f32 = (0..players).map(|q| (0..4).map(|h| g.prior[q][h] * reach[q][h] * values[q][h]).sum::<f32>()).sum();
                let dead = 2.0 * (0..players).map(held).product::<f32>();
                assert!((sum - dead).abs() < 1e-5, "{} players win {} of the {} dead chips", players, sum, dead);
            }
        }
    }

    /// Player 0 folds or raises to one of two sizes, player 1 calls: `one_showdown` twice behind a decision
    fn two_sizes(crowd: Option<[f32; 2]>) -> Game {
        let mut g = one_showdown(2, crowd);
        let inv = g.nodes[0].inv;
        let flop = || (Kind::Showdown { x: 0, y: 1, class: 0 }, Some(0));
        let nodes = [(Kind::Decision { player: 0, children: vec![1, 2, 3] }, None), (Kind::Fold { winner: 1 }, None), flop(), flop()];
        g.nodes = nodes.into_iter().map(|(kind, aggressor)| Node { kind, inv, aggressor, rake: 0.0, dead: 2.0 }).collect();
        g
    }

    /// REFACTOR_PLAN 6-11: a raise that nearly nobody makes to that size is not worth more because its range is odd: the hands that raise to
    /// any size count as one range
    #[test]
    fn all_sizes_of_a_raise_are_one_range() {
        let g = two_sizes(crowd(0.05, 0.3));
        let mut s = Solver::new(&g);
        // hands 0 and 1 raise to the first size, hand 2 to the second one, hand 3 folds
        s.avg = vec![vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0], vec![], vec![], vec![]];
        let e = s.evaluate()[0].clone().unwrap();
        let whole = won(&one_showdown(2, crowd(0.05, 0.3)), &[[1.0, 1.0, 1.0, 0.0], [1.0; 4]]);
        for h in 0..4 {
            assert!((e.ev[4 + h] - whole[0][h]).abs() < 1e-5 && (e.ev[8 + h] - whole[0][h]).abs() < 1e-5, "hand {}: {} and {}, not {}", h, e.ev[4 + h], e.ev[8 + h], whole[0][h]);
        }
    }

    /// What the training did long ago fades with `discount`: a hand that begins with a large regret for the worse action turns to the better one
    /// much sooner, and the strategy played on average with it
    #[test]
    fn old_regrets_fade_with_a_discount() {
        let g = two_sizes(None);
        let after = |discount: Option<[f32; 2]>| {
            let mut s = Solver::new(&g);
            s.discount = discount;
            s.regret[0][0..4].fill(100.0); // for the fold, which is 5 to 9 chips worse
            for _ in 0..60 {
                s.iterate();
            }
            s.finalize_avg();
            s.avg[0][0..4].iter().fold(0f32, |m, &f| m.max(f))
        };
        let (plain, faded) = (after(None), after(Some([1.5, 3.0])));
        assert!(faded < 0.01 && plain > 10.0 * faded, "folds {} without, {} with", plain, faded);
    }

    /// regret matching one hand at a time: the definition
    fn by_hand(regret: &[f32], na: usize, k: usize) -> Vec<f32> {
        let mut sigma = vec![0f32; na * k];
        for h in 0..k {
            let mut s = 0f32;
            for a in 0..na {
                s += regret[a * k + h].max(0.0);
            }
            for a in 0..na {
                sigma[a * k + h] = if s > 1e-12 { regret[a * k + h].max(0.0) / s } else { 1.0 / na as f32 };
            }
        }
        sigma
    }

    #[test]
    fn regret_matching_is_the_definition_bit_for_bit() {
        let mut rng = Rng::new(5);
        for na in 1..=6 {
            for k in [0, 1, 7, 63, 64, 65, 169, 700] {
                let regret: Vec<f32> = (0..na * k)
                    .map(|_| match rng.below(8) {
                        0 => 0.0,
                        1 => -0.0,
                        2 => rng.unit() as f32 * 1e-12, // sums on both sides of the threshold
                        3 => rng.unit() as f32 * 1e30,
                        _ => (rng.unit() as f32 - 0.6) * 10f32.powi(rng.below(9) as i32 - 6),
                    })
                    .collect();
                // what the buffer held does not matter
                let mut sigma = vec![f32::NAN; na * k];
                regret_match(&regret, na, k, &mut sigma);
                let bits = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
                assert_eq!(bits(&sigma), bits(&by_hand(&regret, na, k)), "{} actions, {} hands", na, k);
            }
        }
    }
}
