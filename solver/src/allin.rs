//! All-ins before the river as one product (REFACTOR_PLAN 6-1, `docs/14` §27).
//!
//! An all-in on the turn or the flop is worth the mean of the showdowns on its run-outs: the 48 river cards, or the 1,176
//! pairs of a turn and a river.  Between two hands that mean never changes, so it is counted once per board; a terminal is
//! then the product of these numbers with the opponent's reach, instead of a showdown per run-out.
use crate::postflop::{blocked, compat_mass, ct, mask_of, Strength, NC};

/// What the hands of player 0 get from those of player 1, all-in on a flop or turn, over every run-out.
pub(crate) struct AllIn {
    /// the players' supports (ascending combo indices)
    sup: [Vec<u16>; 2],
    /// per hand of player 0 (a row) and of player 1: the share of the pot that player 0 gets on average (0 for hands that
    /// share a card: they never meet)
    share: Vec<f32>,
}

impl AllIn {
    /// The number of run-outs of a flop or a turn.
    pub(crate) fn run_outs(board: &[u8]) -> usize {
        if board.len() == 4 { 48 } else { 1176 }
    }

    /// `prior` are the starting ranges, `run_outs` the strengths on every run-out of `board`.
    pub(crate) fn new(board: &[u8], prior: &[Vec<f32>; 2], run_outs: &[&Strength]) -> AllIn {
        assert_eq!(run_outs.len(), Self::run_outs(board));
        let sup: [Vec<u16>; 2] = [0, 1].map(|p| (0..NC).filter(|&h| prior[p][h] != 0.0 && !blocked(mask_of(board), h)).map(|h| h as u16).collect());
        // per run-out, the place of every hand in the order of strengths; above all of them if a card of the run-out is in it
        const BLOCKED: i16 = i16::MAX;
        let ranks: Vec<[Vec<i16>; 2]> = run_outs
            .iter()
            .map(|st| {
                let mut rank = vec![BLOCKED; NC];
                for (g, w) in st.starts.windows(2).enumerate() {
                    st.order[w[0] as usize..w[1] as usize].iter().for_each(|&h| rank[h as usize] = g as i16);
                }
                [0, 1].map(|p: usize| sup[p].iter().map(|&h| rank[h as usize]).collect())
            })
            .collect();
        // the run-outs that two hands leave: C(44, 1) or C(45, 2)
        let met = if board.len() == 4 { 44.0 } else { 990.0 };
        let cards = &ct().cards;
        let mut share = Vec::with_capacity(sup[0].len() * sup[1].len());
        let mut halves = vec![0u16; sup[1].len()];
        for (i, &h) in sup[0].iter().enumerate() {
            halves.fill(0);
            for [own, theirs] in &ranks {
                let x = own[i];
                if x != BLOCKED {
                    halves.iter_mut().zip(theirs).for_each(|(n, &y)| *n += 2 * (x > y) as u16 + (x == y) as u16);
                }
            }
            let mine = mask_of(&[cards[h as usize].0, cards[h as usize].1]);
            share.extend(halves.iter().zip(&sup[1]).map(|(&n, &o)| if blocked(mine, o as usize) { 0.0 } else { n as f32 / (2.0 * met) }));
        }
        AllIn { sup, share }
    }

    /// Per hand of player `p`'s support: the opponent's mass that it beats and half of what it ties with, averaged over the
    /// run-outs (`postflop::showdown`'s share).  `r` is the opponent's reach and `mass` its `compat_mass` on the board.
    pub(crate) fn shares(&self, p: usize, r: &[f32], mass: &[f32], out: &mut [f32]) {
        let k = self.sup[1].len();
        if p == 0 {
            let r: Vec<f32> = self.sup[1].iter().map(|&h| r[h as usize]).collect();
            self.sup[0].iter().zip(self.share.chunks_exact(k.max(1))).for_each(|(&h, row)| out[h as usize] = dot(row, &r));
        } else {
            let mut lost = vec![0f32; k];
            for (&h, row) in self.sup[0].iter().zip(self.share.chunks_exact(k.max(1))) {
                let r = r[h as usize];
                if r != 0.0 {
                    lost.iter_mut().zip(row).for_each(|(x, &s)| *x += r * s);
                }
            }
            self.sup[1].iter().zip(lost).for_each(|(&h, x)| out[h as usize] = mass[h as usize] - x);
        }
    }

    /// All-in equity of every hand of player `p`'s support against the opponent's reach `r` on `board` (0.5 where it meets
    /// nothing; 0 or 1 for hands outside the support, which nobody holds).
    pub(crate) fn equities(&self, p: usize, board: &[u8], r: &[f32]) -> Vec<f32> {
        let (mut mass, mut share) = (vec![0f32; NC], vec![0f32; NC]);
        compat_mass(mask_of(board), r, &mut mass);
        self.shares(p, r, &mass, &mut share);
        share.iter().zip(&mass).map(|(&s, &m)| if m > 0.0 { s / m } else { 0.5 }).collect()
    }
}

/// The sum of products, in 16 lanes whatever the machine's vectors are (the same bits everywhere).
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let ((a, a_rest), (b, b_rest)) = (a.as_chunks::<16>(), b.as_chunks::<16>());
    let mut sum = [0f32; 16];
    for (a, b) in a.iter().zip(b) {
        for i in 0..16 {
            sum[i] += a[i] * b[i];
        }
    }
    sum.iter().sum::<f32>() + a_rest.iter().zip(b_rest).map(|(x, y)| x * y).sum::<f32>()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::postflop::showdown;
    use crate::rng::Rng;

    fn cards(s: &str) -> Vec<u8> {
        let card = |c: &str| {
            let b = c.as_bytes();
            (b"23456789TJQKA".iter().position(|&x| x == b[0]).unwrap() * 4 + b"cdhs".iter().position(|&x| x == b[1]).unwrap()) as u8
        };
        s.split_whitespace().map(card).collect()
    }

    /// the strengths on every run-out of a flop or turn
    fn every_run_out(board: &[u8]) -> Vec<Strength> {
        let rem: Vec<u8> = (0..52).filter(|c| !board.contains(c)).collect();
        let five = |more: &[u8]| Strength::new(&[board, more].concat().try_into().unwrap());
        match board.len() {
            4 => rem.iter().map(|&r| five(&[r])).collect(),
            _ => rem.iter().enumerate().flat_map(|(i, &t)| rem[i + 1..].iter().map(move |&r| [t, r])).map(|x| five(&x)).collect(),
        }
    }

    /// The product is the mean of the showdowns on the run-outs, for both players, on a turn and on a flop, for ranges that
    /// overlap in part and reaches of different sizes.
    #[test]
    fn the_product_is_the_mean_of_the_run_outs() {
        let mut rng = Rng::new(5);
        for (b, share_of_hands) in [("9s 9d 3c Kh", 10), ("As Qs 8h 5d", 6), ("Td 9d 8d", 3), ("Ks 7d 2c", 1)] {
            let b = cards(b);
            let sts = every_run_out(&b);
            let mut range = || (0..NC).map(|_| if rng.below(10) < share_of_hands { 0.05 + rng.unit() as f32 } else { 0.0 }).collect::<Vec<f32>>();
            let prior = [range(), range()];
            let eq = AllIn::new(&b, &prior, &sts.iter().collect::<Vec<_>>());
            let met = if b.len() == 4 { 44.0 } else { 990.0 };
            for p in 0..2 {
                // a reach within the range, a third of it 0
                let r: Vec<f32> = prior[1 - p].iter().enumerate().map(|(h, &x)| if blocked(mask_of(&b), h) || rng.below(3) == 0 { 0.0 } else { x * rng.unit() as f32 }).collect();
                let (mut want, mut want_mass) = (vec![0f64; NC], vec![0f64; NC]);
                let (mut share, mut mass) = (vec![0f32; NC], vec![0f32; NC]);
                for st in &sts {
                    let r: Vec<f32> = r.iter().enumerate().map(|(h, &x)| if blocked(st.mask, h) { 0.0 } else { x }).collect();
                    showdown(st, &r, &mut share, &mut mass);
                    for &h in &st.order {
                        want[h as usize] += share[h as usize] as f64 / met;
                        want_mass[h as usize] += mass[h as usize] as f64 / met;
                    }
                }
                let mut m = vec![0f32; NC];
                compat_mass(mask_of(&b), &r, &mut m);
                let mut got = vec![0f32; NC];
                eq.shares(p, &r, &m, &mut got);
                let total: f32 = r.iter().sum();
                let mut hands = 0;
                for h in (0..NC).filter(|&h| prior[p][h] != 0.0 && !blocked(mask_of(&b), h)) {
                    hands += 1;
                    assert!((got[h] as f64 - want[h]).abs() < 1e-6 * total as f64, "player {} hand {}: {} and {} of {}", p, h, got[h], want[h], total);
                    assert!((m[h] as f64 - want_mass[h]).abs() < 1e-6 * total as f64);
                }
                assert!(hands > 80);
                assert!((0..NC).all(|h| prior[p][h] != 0.0 || got[h] == 0.0), "nothing off the support");
            }
        }
    }
}
