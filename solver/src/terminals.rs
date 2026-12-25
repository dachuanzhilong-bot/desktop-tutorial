//! The values of many terminals of one 5 card board at once (REFACTOR_PLAN 6-1, `docs/14` §27).
//!
//! A river subtree has up to 13 showdowns and 12 folds, all on one board.  One pass over the board's hands computes up
//! to 16 of them side by side (`N` groups of 4 lanes, a lane per terminal), so the compiler uses the machine's vectors
//! (SSE2, AVX, WebAssembly SIMD) where a pass per terminal is a chain of scalar additions.  Every lane does the general
//! walk's arithmetic (`postflop::showdown`, `postflop::compat_mass`) in the same order on the same values, so its bits
//! do not depend on the batch or the machine.  What is left out are additions of 0: a hand outside the opponent's
//! support adds nothing, and `total` and the cards' masses are what the running sums end at.
use crate::postflop::{ct, Strength, NC};
use std::ops::{Add, Mul, Sub};

/// One hand's numbers at four terminals.
#[derive(Clone, Copy, Default)]
#[repr(C, align(16))]
struct F32x4([f32; 4]);

/// One hand's (or card's) sums at four terminals.
#[derive(Clone, Copy, Default)]
#[repr(C, align(32))]
struct F64x4([f64; 4]);

macro_rules! lane_by_lane {
    ($t:ident, $($op:ident $f:ident $x:tt),*) => {$(
        impl $op for $t {
            type Output = $t;
            #[inline(always)]
            fn $f(self, o: $t) -> $t {
                let (a, b) = (self.0, o.0);
                $t([a[0] $x b[0], a[1] $x b[1], a[2] $x b[2], a[3] $x b[3]])
            }
        }
    )*};
}
lane_by_lane!(F32x4, Sub sub -, Mul mul *);
lane_by_lane!(F64x4, Add add +, Sub sub -, Mul mul *);

impl F32x4 {
    #[inline(always)]
    fn wide(self) -> F64x4 {
        let a = self.0;
        F64x4([a[0] as f64, a[1] as f64, a[2] as f64, a[3] as f64])
    }
}

impl F64x4 {
    #[inline(always)]
    fn narrow(self) -> F32x4 {
        let a = self.0;
        F32x4([a[0] as f32, a[1] as f32, a[2] as f32, a[3] as f32])
    }
}

const HALF: F64x4 = F64x4([0.5; 4]);

/// A hand of a player's support: its cards, its index in that support, and the index of the same combo in the opponent's
/// support (one past its end, the zero slot of a reach vector, if it is not in it).
struct Hand {
    a: u8,
    b: u8,
    at: u16,
    opp: u16,
}

impl Hand {
    /// the indices of its cards (below 64, so that a table of 64 needs no bounds check)
    #[inline(always)]
    fn cards(&self) -> (usize, usize) {
        ((self.a & 63) as usize, (self.b & 63) as usize)
    }
}

/// What the values of one player at the terminals of a 5 card board need of the board and the two supports.
pub(crate) struct Side {
    /// the player's support and the opponent's, in their own order
    own: Vec<Hand>,
    theirs: Vec<Hand>,
    /// the same hands by strength, weakest first (empty without a showdown on the board)
    own_ranked: Vec<Hand>,
    theirs_ranked: Vec<Hand>,
    /// (0, 0), then where every group of equal strength ends in `own_ranked` and `theirs_ranked`
    groups: Vec<(u32, u32)>,
}

impl Side {
    /// Player `p`'s side of a board with the supports `sup` (off the board); `st` is the board's `Strength`, `None` if no
    /// line ends in a showdown.
    pub(crate) fn new(st: Option<&Strength>, sup: &[Vec<u16>; 2], p: usize) -> Side {
        let cards = &ct().cards;
        // combo -> index in each support (its length = not in it)
        let pos = [0, 1].map(|q: usize| {
            let mut pos = vec![sup[q].len() as u16; NC];
            sup[q].iter().enumerate().for_each(|(j, &h)| pos[h as usize] = j as u16);
            pos
        });
        let hand = |q: usize, h: u16| Hand { a: cards[h as usize].0, b: cards[h as usize].1, at: pos[q][h as usize], opp: pos[1 - q][h as usize] };
        let ranked = |q: usize, hands: &[u16]| hands.iter().filter(|&&h| (pos[q][h as usize] as usize) < sup[q].len()).map(|&h| hand(q, h)).collect::<Vec<_>>();
        let mut side = Side { own: ranked(p, &sup[p]), theirs: ranked(1 - p, &sup[1 - p]), own_ranked: Vec::new(), theirs_ranked: Vec::new(), groups: vec![(0, 0)] };
        for g in st.iter().flat_map(|st| st.starts.windows(2).map(|g| &st.order[g[0] as usize..g[1] as usize])) {
            side.own_ranked.extend(ranked(p, g));
            side.theirs_ranked.extend(ranked(1 - p, g));
            let end = (side.own_ranked.len() as u32, side.theirs_ranked.len() as u32);
            if side.groups.last() != Some(&end) {
                side.groups.push(end);
            }
        }
        side
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    /// a value is `a * share - b * mass` (`a` the pot, `b` what the player put in), as `postflop::showdown` has them
    Showdown,
    /// a value is `a * mass` (`a` what the player wins, or minus what they lose), as `postflop::compat_mass` has it
    Fold,
}

/// One terminal: the node whose values these are, the opponent's reach (an index), and the numbers of its `Kind`.
pub(crate) struct Term {
    pub node: u32,
    pub reach: u32,
    pub a: f32,
    pub b: f32,
}

/// The buffers of a batch, kept from one to the next: per hand, a number for every lane.
#[derive(Default)]
pub(crate) struct Lanes {
    reach: Vec<F32x4>,
    share: Vec<F32x4>,
    out: Vec<F32x4>,
}

/// The first `n` rows of `N` groups of lanes (whatever they held).
fn rows<const N: usize>(v: &mut Vec<F32x4>, n: usize) -> &mut [[F32x4; N]] {
    if v.len() < n * N {
        v.resize(n * N, F32x4::default());
    }
    &mut v.as_chunks_mut::<N>().0[..n]
}

/// Player `p`'s values at `terms` into `val[term.node][p]` (the support's entries).  `reach[term.reach]` holds the
/// opponent's reach over their support and a 0 after it.
pub(crate) fn values(kind: Kind, side: &Side, terms: &[Term], reach: &[Vec<f32>], val: &mut [[Vec<f32>; 2]], p: usize, buf: &mut Lanes) {
    for t in terms.chunks(16) {
        match t.len().div_ceil(4) {
            1 => batch::<1>(kind, side, t, reach, val, p, buf),
            2 => batch::<2>(kind, side, t, reach, val, p, buf),
            3 => batch::<3>(kind, side, t, reach, val, p, buf),
            _ => batch::<4>(kind, side, t, reach, val, p, buf),
        }
    }
}

fn batch<const N: usize>(kind: Kind, side: &Side, terms: &[Term], reach: &[Vec<f32>], val: &mut [[Vec<f32>; 2]], p: usize, buf: &mut Lanes) {
    let (k, ko) = (side.own.len(), side.theirs.len());
    let r = rows::<N>(&mut buf.reach, ko + 1);
    let (mut a, mut b) = ([F32x4::default(); N], [F32x4::default(); N]);
    for i in 0..4 * N {
        let (n, l) = (i / 4, i % 4);
        let t = &terms[i.min(terms.len() - 1)]; // the lanes left over repeat the last terminal
        (a[n].0[l], b[n].0[l]) = (t.a, t.b);
        for (row, &x) in r.iter_mut().zip(&reach[t.reach as usize][..ko + 1]) {
            row[n].0[l] = x;
        }
    }
    let out = rows::<N>(&mut buf.out, k);
    match kind {
        Kind::Showdown => showdown(side, r, &a, &b, rows::<N>(&mut buf.share, k), out),
        Kind::Fold => fold(side, r, &a, out),
    }
    for (i, t) in terms.iter().enumerate() {
        let (n, l) = (i / 4, i % 4);
        for (x, row) in val[t.node as usize][p][..k].iter_mut().zip(&*out) {
            *x = row[n].0[l];
        }
    }
}

/// `sum[n] += r[n]` for every group of lanes
#[inline(always)]
fn add<const N: usize>(sum: &mut [F64x4; N], r: &[F32x4; N]) {
    for n in 0..N {
        sum[n] = sum[n] + r[n].wide();
    }
}

/// `postflop::showdown` in every lane: `share` = the opponent's mass a hand beats + half of what it ties with.
fn showdown<const N: usize>(side: &Side, r: &[[F32x4; N]], pot: &[F32x4; N], inv: &[F32x4; N], share: &mut [[F32x4; N]], out: &mut [[F32x4; N]]) {
    // the opponent's mass weaker than the current group, in all and by card; the mass of the group itself by card
    let mut total = [F64x4::default(); N];
    let mut card = [[F64x4::default(); N]; 64];
    let mut group_card = [[F64x4::default(); N]; 64];
    for g in side.groups.windows(2) {
        let own = &side.own_ranked[g[0].0 as usize..g[1].0 as usize];
        let theirs = &side.theirs_ranked[g[0].1 as usize..g[1].1 as usize];
        if !own.is_empty() {
            let mut group = [F64x4::default(); N];
            for h in theirs {
                let (r, (a, b)) = (&r[h.at as usize], h.cards());
                add(&mut group, r);
                add(&mut group_card[a], r);
                add(&mut group_card[b], r);
            }
            for h in own {
                let (r, (a, b)) = (&r[h.opp as usize], h.cards());
                let (ca, cb, ga, gb) = (&card[a], &card[b], &group_card[a], &group_card[b]);
                let s = &mut share[h.at as usize];
                for n in 0..N {
                    let lower = total[n] - ca[n] - cb[n];
                    let tie = group[n] - ga[n] - gb[n] + r[n].wide();
                    s[n] = (lower + HALF * tie).narrow();
                }
            }
        }
        for h in theirs {
            let (r, (a, b)) = (&r[h.at as usize], h.cards());
            add(&mut total, r);
            add(&mut card[a], r);
            add(&mut card[b], r);
            group_card[a] = [F64x4::default(); N];
            group_card[b] = [F64x4::default(); N];
        }
    }
    // the sums now hold every hand
    for ((h, s), v) in side.own.iter().zip(&*share).zip(out) {
        let (r, (a, b)) = (&r[h.opp as usize], h.cards());
        let (ca, cb) = (&card[a], &card[b]);
        for n in 0..N {
            v[n] = pot[n] * s[n] - inv[n] * (total[n] - ca[n] - cb[n] + r[n].wide()).narrow();
        }
    }
}

/// `postflop::compat_mass` in every lane, times what the fold is worth.
fn fold<const N: usize>(side: &Side, r: &[[F32x4; N]], worth: &[F32x4; N], out: &mut [[F32x4; N]]) {
    let mut total = [F64x4::default(); N];
    let mut card = [[F64x4::default(); N]; 64];
    for (h, r) in side.theirs.iter().zip(r) {
        let (a, b) = h.cards();
        add(&mut total, r);
        add(&mut card[a], r);
        add(&mut card[b], r);
    }
    for (h, v) in side.own.iter().zip(out) {
        let (r, (a, b)) = (&r[h.opp as usize], h.cards());
        let (ca, cb) = (&card[a], &card[b]);
        for n in 0..N {
            v[n] = worth[n] * (total[n] - ca[n] - cb[n] + r[n].wide()).narrow();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::postflop::{blocked, compat_mass, mask_of, showdown, NC};
    use crate::rng::Rng;

    fn board(s: &str) -> [u8; 5] {
        let card = |c: &str| {
            let b = c.as_bytes();
            (b"23456789TJQKA".iter().position(|&x| x == b[0]).unwrap() * 4 + b"cdhs".iter().position(|&x| x == b[1]).unwrap()) as u8
        };
        s.split_whitespace().map(card).collect::<Vec<_>>().try_into().unwrap()
    }

    /// every terminal count that fills the batches differently
    const COUNTS: [usize; 9] = [1, 3, 4, 5, 8, 11, 13, 16, 19];

    /// `check(st, side, sup, p, terms, reach, k)` for boards of every texture, both players and `COUNTS` terminals, with
    /// supports that overlap in part and reaches of very different sizes, a third of them 0
    fn each_case(seed: u64, mut check: impl FnMut(&Strength, &Side, &[Vec<u16>; 2], usize, &[Term], &[Vec<f32>])) {
        let mut rng = Rng::new(seed);
        // rainbow, paired, four to a flush, a straight on the board (every hand ties), quads on the board
        for b in ["Ah 8d 7c 2s 3d", "Kd Kh 9c 4s 4d", "As Qs 8s 5s 2c", "9c Tc Jd Qh Ks", "7c 7d 7h 7s 2c"] {
            let b = board(b);
            let (st, mask) = (Strength::new(&b), mask_of(&b));
            for density in [2, 6, 10] {
                let mut one = || (0..NC as u16).filter(|&h| !blocked(mask, h as usize) && rng.below(10) < density).collect::<Vec<u16>>();
                let sup = [one(), one()];
                for p in 0..2 {
                    let side = Side::new(Some(&st), &sup, p);
                    for n in COUNTS {
                        let ko = sup[1 - p].len();
                        let reach: Vec<Vec<f32>> = (0..n)
                            .map(|_| {
                                let mut r: Vec<f32> = (0..ko).map(|_| if rng.below(3) == 0 { 0.0 } else { rng.unit() as f32 * 10f32.powi(-(rng.below(12) as i32)) }).collect();
                                r.push(0.0);
                                r
                            })
                            .collect();
                        let terms: Vec<Term> = (0..n).map(|t| Term { node: t as u32, reach: (n - 1 - t) as u32, a: 1.0 + rng.unit() as f32 * 100.0, b: rng.unit() as f32 * 50.0 }).collect();
                        check(&st, &side, &sup, p, &terms, &reach);
                    }
                }
            }
        }
    }

    /// the support's reaches in a 1,326 wide vector
    fn wide(sup: &[u16], r: &[f32]) -> Vec<f32> {
        let mut v = vec![0f32; NC];
        sup.iter().zip(r).for_each(|(&h, &x)| v[h as usize] = x);
        v
    }

    #[test]
    fn showdowns_in_a_batch_are_the_general_walks_bit_for_bit() {
        let mut buf = Lanes::default();
        each_case(1, |st, side, sup, p, terms, reach| {
            let mut val: Vec<[Vec<f32>; 2]> = terms.iter().map(|_| [vec![f32::NAN; sup[0].len()], vec![f32::NAN; sup[1].len()]]).collect();
            values(Kind::Showdown, side, terms, reach, &mut val, p, &mut buf);
            for t in terms {
                let (mut share, mut mass) = (vec![0f32; NC], vec![0f32; NC]);
                showdown(st, &wide(&sup[1 - p], &reach[t.reach as usize]), &mut share, &mut mass);
                for (j, &h) in sup[p].iter().enumerate() {
                    let want = t.a * share[h as usize] - t.b * mass[h as usize];
                    assert_eq!(val[t.node as usize][p][j].to_bits(), want.to_bits(), "player {} terminal {} of {} hand {}", p, t.node, terms.len(), h);
                }
            }
        });
    }

    #[test]
    fn folds_in_a_batch_are_the_general_walks_bit_for_bit() {
        let mut buf = Lanes::default();
        each_case(2, |st, side, sup, p, terms, reach| {
            let mut val: Vec<[Vec<f32>; 2]> = terms.iter().map(|_| [vec![f32::NAN; sup[0].len()], vec![f32::NAN; sup[1].len()]]).collect();
            values(Kind::Fold, side, terms, reach, &mut val, p, &mut buf);
            for t in terms {
                let mut mass = vec![0f32; NC];
                compat_mass(st.mask, &wide(&sup[1 - p], &reach[t.reach as usize]), &mut mass);
                for (j, &h) in sup[p].iter().enumerate() {
                    let want = t.a * mass[h as usize];
                    assert_eq!(val[t.node as usize][p][j].to_bits(), want.to_bits(), "player {} terminal {} of {} hand {}", p, t.node, terms.len(), h);
                }
            }
        });
    }
}
