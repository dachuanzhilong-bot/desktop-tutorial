//! Regrets and strategy sums in 16 bits (REFACTOR_PLAN 4-4, `docs/14` §20).  A `Row` holds one decision node's
//! `na * k` values (action-major: value `a * k + j` is action `a` of support entry, i.e. hand, `j`), as f32 or as 16 bit
//! integers with one power of two scale per hand: the hand's largest magnitude over its actions is kept with 15 bits
//! (16,384 to 32,767 steps), its other actions on the same steps.  A scale per hand, not per node: a node's hands differ
//! by many orders of magnitude (their reach), and binary16 with one scale per node (11 bits) left the solve at
//! 3 times the f32 exploitability (`docs/14` §20).
//!
//! A walk reads a 16 bit row into f32 (`Row::read`), does the same arithmetic as on an f32 row, and stores the result
//! rounded (`Row::update`); on an f32 row both are the row itself, so a solver without 16 bit rows computes bit for bit
//! what it did before.
//!
//! Regrets are rounded to nearest, strategy sums stochastically (`Round`).  A strategy sum grows by about 3 / t of
//! itself an iteration (DCFR's weights), and an action a hand rarely takes holds a small sum on its hand's steps (2^-15
//! of the hand's largest): rounded to nearest, its additions are lost (a small tree: 82 % more exploitability than f32
//! at 800 iterations; binary16-like values with 11 or 12 bits, 2.4 to 5 times at 1,600).  Rounded stochastically the
//! sums stay unbiased (within f32's own jitter, 1 to 2 %); regrets to nearest are within 0.5 % (`docs/14` §20).  The
//! random numbers come from the iteration and the node (`sum_seed`), so the bits do not depend on the threads.

/// One decision node's regrets or strategy sums (`Solver::regret` / `Solver::ssum`), `na * k` values.
#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    F32(Vec<f32>),
    /// value `a * k + j` is `q[a * k + j] * 2^exp[j]` (`k = exp.len()`)
    Q16 { exp: Box<[i8]>, q: Box<[i16]> },
}

impl Default for Row {
    fn default() -> Self {
        Row::F32(Vec::new())
    }
}

/// How `Row::update` rounds into a 16 bit row (an f32 row is not rounded).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Round {
    /// to nearest, ties to even (regrets)
    Nearest,
    /// down or up with the probabilities of the distances, unbiased, with the random numbers of this seed (`sum_seed`;
    /// strategy sums)
    Stochastic(u64),
}

/// a 64 bit mix (splitmix64's finalizer)
fn mix(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

/// The seed of the stochastic rounding of node `node`'s strategy sums at iteration `iter`: the same in every walk
/// and with any number of threads.
pub fn sum_seed(iter: u32, node: usize) -> u64 {
    mix(((iter as u64) << 32 ^ node as u64) ^ 0x5851_f42d_4c95_7f2d)
}

/// The random number of value `i`, 0 to 65,535 (in 2^-16 of a step): the top bits of a Weyl sequence, `i` golden sections
/// after a start that the seed gives.  A value's numbers are uniform and independent from one iteration to the next,
/// because `sum_seed` hashes the iteration into the start; that is all an unbiased sum needs.  Within a row they are
/// spread evenly instead of independent, and cost one addition instead of a hash of their own (a third of a training
/// iteration's time was spent on those: `docs/14` §27).
#[inline(always)]
fn uniform(seed: u64, i: usize) -> i32 {
    (((seed >> 32) as u32).wrapping_add((i as u32).wrapping_mul(0x9e37_79b9)) >> 16) as i32
}

/// 1.5 * 2^23: an f32 in [2^23, 2^24) is an integer, so adding it to a number of magnitude below 2^22 rounds that number to
/// an integer, to nearest, ties to even (`nearest`)
const ROUND: f32 = 12_582_912.0;

fn pow2(e: i32) -> f32 {
    f32::from_bits(((e + 127).clamp(1, 254) as u32) << 23)
}

/// the scale exponent of a hand whose largest magnitude is `m`: `m / 2^e` in [2^14, 2^15) for a normal `m`
fn hand_exp(m: f32) -> i8 {
    let e = ((m.to_bits() >> 23) & 0xff) as i32 - 127;
    (e - 14).clamp(-128, 127) as i8
}

impl Row {
    /// `na * k` zeros, in 16 bits or f32
    pub fn zeros(na: usize, k: usize, half: bool) -> Row {
        if half {
            Row::Q16 { exp: vec![0i8; k].into_boxed_slice(), q: vec![0i16; na * k].into_boxed_slice() }
        } else {
            Row::F32(vec![0f32; na * k])
        }
    }

    pub fn len(&self) -> usize {
        match self {
            Row::F32(v) => v.len(),
            Row::Q16 { q, .. } => q.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn is_half(&self) -> bool {
        matches!(self, Row::Q16 { .. })
    }

    /// bytes the values (and the scales) take
    pub fn bytes(&self) -> usize {
        match self {
            Row::F32(v) => v.len() * 4,
            Row::Q16 { exp, q } => q.len() * 2 + exp.len(),
        }
    }

    /// The values of an f32 row.  A 16 bit row has no f32 values to lend: read it with `read`.
    pub fn f32(&self) -> &[f32] {
        match self {
            Row::F32(v) => v,
            Row::Q16 { .. } => panic!("a 16 bit row is read with Row::read"),
        }
    }

    /// The values of an f32 row, to change in place.  A 16 bit row is changed with `update` / `store`.
    pub fn f32_mut(&mut self) -> &mut [f32] {
        match self {
            Row::F32(v) => v,
            Row::Q16 { .. } => panic!("a 16 bit row is changed with Row::update"),
        }
    }

    /// The values in f32: an f32 row's own, or a 16 bit row's decoded into `buf` (exact).
    pub fn read<'a>(&'a self, buf: &'a mut Vec<f32>) -> &'a [f32] {
        match self {
            Row::F32(v) => v,
            Row::Q16 { exp, q } => decode(exp, q, buf),
        }
    }

    /// Change the values with `f`: an f32 row in place (the arithmetic of `f`, nothing else); a 16 bit row on its values
    /// in f32 (`buf`), then stored rounded as `round` says.
    pub fn update(&mut self, buf: &mut Vec<f32>, round: Round, f: impl FnOnce(&mut [f32])) {
        match self {
            Row::F32(v) => f(v),
            Row::Q16 { exp, q } => {
                f(decode(exp, q, buf));
                encode(buf, exp, q, round);
            }
        }
    }

    /// Set the values (`v.len() == self.len()`): copied into an f32 row, rounded to nearest into a 16 bit row.
    pub fn store(&mut self, v: &[f32]) {
        assert_eq!(v.len(), self.len(), "a row keeps its length");
        match self {
            Row::F32(dst) => dst.copy_from_slice(v),
            Row::Q16 { exp, q } => {
                let mut buf = v.to_vec();
                buf.resize(v.len() + exp.len(), 0.0);
                encode(&mut buf, exp, q, Round::Nearest);
            }
        }
    }

    /// set every value to 0
    pub fn fill_zero(&mut self) {
        match self {
            Row::F32(v) => v.fill(0.0),
            Row::Q16 { exp, q } => {
                exp.fill(0);
                q.fill(0);
            }
        }
    }
}

/// `q` with the scales `exp` in f32 (exactly: a 16 bit integer times a power of two), at the start of `buf`; the hands'
/// scales come after it
fn decode<'a>(exp: &[i8], q: &[i16], buf: &'a mut Vec<f32>) -> &'a mut [f32] {
    let (n, k) = (q.len(), exp.len());
    if buf.len() < n + k {
        buf.resize(n + k, 0.0);
    }
    let (vals, scale) = buf[..n + k].split_at_mut(n);
    for (s, &e) in scale.iter_mut().zip(exp) {
        *s = pow2(e as i32);
    }
    if k > 0 {
        for (dst, src) in vals.chunks_exact_mut(k).zip(q.chunks_exact(k)) {
            for ((d, &x), &s) in dst.iter_mut().zip(src).zip(&*scale) {
                *d = x as f32 * s;
            }
        }
    }
    vals
}

/// `buf[..q.len()]` rounded into `q` with a scale per hand (`hand_exp` of its largest magnitude); the `exp.len()` entries
/// of `buf` after them are scratch for the hands' scales.  Plain loops over the hands, which the compiler turns into
/// vectors.
fn encode(buf: &mut [f32], exp: &mut [i8], q: &mut [i16], round: Round) {
    let (n, k) = (q.len(), exp.len());
    if k == 0 {
        return;
    }
    let (vals, inv) = buf[..n + k].split_at_mut(n);
    // the largest magnitude of each hand, then its scale (`inv` holds 1 / scale)
    inv.fill(0.0);
    for row in vals.chunks_exact(k) {
        for (m, x) in inv.iter_mut().zip(row) {
            *m = if x.abs() > *m { x.abs() } else { *m };
        }
    }
    for (m, e) in inv.iter_mut().zip(exp.iter_mut()) {
        *e = hand_exp(*m);
        *m = pow2(-(*e as i32));
    }
    // a value in its hand's steps: below 2^15, and at most the last step (a hair above it would round to 32,768)
    let steps = |x: f32, s: f32| (x * s).clamp(-32767.0, 32767.0);
    match round {
        Round::Nearest => {
            for (dst, src) in q.chunks_exact_mut(k).zip(vals.chunks_exact(k)) {
                for ((d, &x), &s) in dst.iter_mut().zip(src).zip(&*inv) {
                    *d = nearest(steps(x, s)) as i16;
                }
            }
        }
        Round::Stochastic(seed) => {
            for (a, (dst, src)) in q.chunks_exact_mut(k).zip(vals.chunks_exact(k)).enumerate() {
                for (j, ((d, &x), &s)) in dst.iter_mut().zip(src).zip(&*inv).enumerate() {
                    // floor(y + u), u uniform in [0, 1): y's lower step with the probability of the distance to the upper.
                    // The nearest step and what is left (exact), which is kept to 2^-16 of a step, as u is
                    let y = steps(x, s);
                    let whole = nearest(y);
                    let part = nearest((y - whole as f32) * 65536.0);
                    *d = (whole + ((part + uniform(seed, a * k + j)) >> 16)) as i16;
                }
            }
        }
    }
}

/// the integer nearest to `x` (ties to even), for |x| < 2^22: adding `ROUND` leaves it in the low bits of the sum
#[inline(always)]
fn nearest(x: f32) -> i32 {
    (x + ROUND).to_bits() as i32 - ROUND.to_bits() as i32
}

/// A row's (or an f32 vector's) bits as u32 words, for tests that compare solvers bit for bit: an f32 row as its
/// length and its values' bits (what the tests compared before 16 bit rows existed); a 16 bit row as its length with
/// the top bit set, its scales and its values.
#[cfg(test)]
pub(crate) trait Words {
    fn words(&self) -> Vec<u32>;
}

#[cfg(test)]
impl Words for Vec<f32> {
    fn words(&self) -> Vec<u32> {
        std::iter::once(self.len() as u32).chain(self.iter().map(|x| x.to_bits())).collect()
    }
}

#[cfg(test)]
impl Words for Row {
    fn words(&self) -> Vec<u32> {
        match self {
            Row::F32(v) => v.words(),
            Row::Q16 { exp, q } => std::iter::once(q.len() as u32 | 1 << 31).chain(exp.iter().map(|&e| e as u32)).chain(q.iter().map(|&x| x as u32)).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// what a 16 bit row keeps of `v` (na x k), computed in f64 without the row's code: each hand's values to the
    /// nearest multiple of 2^(floor(log2 m) - 14), m its largest magnitude
    fn reference(v: &[f32], k: usize) -> Vec<f32> {
        let mut out = v.to_vec();
        for j in 0..k {
            let m = v.iter().skip(j).step_by(k).fold(0f64, |m, &x| m.max((x as f64).abs()));
            if m == 0.0 {
                continue;
            }
            let step = 2f64.powi(m.log2().floor() as i32 - 14);
            for x in out.iter_mut().skip(j).step_by(k) {
                let r = (*x as f64 / step).round_ties_even().clamp(-32767.0, 32767.0);
                *x = (r * step) as f32;
            }
        }
        out
    }

    fn sample(na: usize, k: usize) -> Vec<f32> {
        // hands of very different sizes (as reaches make them), signs mixed, a zero hand and exact ties
        (0..na * k)
            .map(|i| {
                let (a, j) = (i / k, i % k);
                let size = 10f32.powi((j % 9) as i32 - 6);
                if j == 3 {
                    0.0
                } else if j == 5 {
                    (a as f32 + 0.5) * 2f32.powi(-10)
                } else {
                    ((i as f32) * 0.731).sin() * size
                }
            })
            .collect()
    }

    #[test]
    fn a_16_bit_row_keeps_each_hand_to_15_bits_and_reads_back_exactly() {
        let (na, k) = (3, 40);
        let v = sample(na, k);
        let mut row = Row::zeros(na, k, true);
        assert_eq!((row.len(), row.bytes()), (na * k, na * k * 2 + k));
        row.store(&v);
        let mut buf = Vec::new();
        let want = reference(&v, k);
        let got = row.read(&mut buf).to_vec();
        assert_eq!(got.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), want.iter().map(|x| x.to_bits()).collect::<Vec<_>>());
        // every hand keeps its own precision: within 2^-15 of its largest value
        for j in 0..k {
            let m = v.iter().skip(j).step_by(k).fold(0f32, |m, &x| m.max(x.abs()));
            for a in 0..na {
                assert!((got[a * k + j] - v[a * k + j]).abs() <= m * 2f32.powi(-15), "hand {} action {}", j, a);
            }
        }
        // storing what was read changes nothing (the largest magnitudes, and so the scales, are the same)
        let before = row.clone();
        row.store(&got);
        assert_eq!(row, before);
        // an update is a read, the arithmetic, and a store
        row.update(&mut buf, Round::Nearest, |x| x.iter_mut().for_each(|y| *y = *y * 0.5 - 1e-4));
        let want2 = reference(&want.iter().map(|y| y * 0.5 - 1e-4).collect::<Vec<_>>(), k);
        assert_eq!(row.read(&mut buf), &want2[..]);
        row.fill_zero();
        assert!(row.read(&mut buf).iter().all(|&x| x == 0.0));
        // an empty row (an empty support) stays empty
        let mut empty = Row::zeros(na, 0, true);
        empty.update(&mut buf, Round::Nearest, |x| assert!(x.is_empty()));
        empty.update(&mut buf, Round::Stochastic(1), |x| assert!(x.is_empty()));
        assert!(empty.is_empty() && empty.read(&mut buf).is_empty());
    }

    /// a hand whose largest value is a hair below a power of two would round up to 32,768 steps: it stays on the last one
    #[test]
    fn the_largest_value_rounds_to_the_last_step_at_most() {
        let x = f32::from_bits(2f32.to_bits() - 1);
        let step = 2f32.powi(-14);
        let mut buf = Vec::new();
        for round in (0..50).map(Round::Stochastic).chain([Round::Nearest]) {
            let mut row = Row::zeros(2, 20, true);
            row.update(&mut buf, round, |v| v.iter_mut().enumerate().for_each(|(i, y)| *y = if i % 20 < 10 { x } else { 1.0 }));
            for (i, &y) in row.read(&mut buf).iter().enumerate() {
                assert_eq!(y, if i % 20 < 10 { 32767.0 * step } else { 1.0 }, "{:?} value {}", round, i);
            }
        }
        let mut row = Row::zeros(1, 1, true);
        row.store(&[-x]);
        assert_eq!(row.read(&mut buf), [-32767.0 * step]);
    }

    /// every value of a row is rounded without bias from one iteration to the next, whatever its place in the row
    #[test]
    fn stochastic_rounding_is_unbiased_at_every_place_of_a_row() {
        let (na, k, n) = (3, 70, 4_000u32);
        let step = 2f64.powi(-14); // the first action holds every hand's largest value, 1
        let part = |a: usize, j: usize| if a == 0 { 0.0 } else { (0.05 + 0.9 * j as f64 / k as f64) * if a == 1 { 1.0 } else { 0.01 } };
        let v: Vec<f32> = (0..na * k).map(|i| if i < k { 1.0 } else { (100.0 * step + part(i / k, i % k) * step) as f32 }).collect();
        let (mut row, mut buf) = (Row::zeros(na, k, true), Vec::new());
        let mut up = vec![0u32; na * k];
        for t in 0..n {
            row.update(&mut buf, Round::Stochastic(sum_seed(t, 1234)), |x| x.copy_from_slice(&v));
            for (i, &y) in row.read(&mut buf).iter().enumerate().skip(k) {
                let steps = y as f64 / step - 100.0;
                assert!(steps == 0.0 || steps == 1.0, "value {}: {} steps", i, steps);
                up[i] += steps as u32;
            }
        }
        for i in k..na * k {
            let (p, n) = (part(i / k, i % k), n as f64);
            // 5 sigma, 140 values (a value next to 100 steps is an f32: it keeps the part to 2^-17 of a step)
            let slack = 5.0 * (p * (1.0 - p) / n).sqrt() + 2f64.powi(-16);
            assert!((up[i] as f64 / n - p).abs() <= slack, "value {}: up {} of {} times for a part of {}", i, up[i], n, p);
        }
    }

    #[test]
    fn an_f32_row_is_changed_in_place_with_nothing_else() {
        let v: Vec<f32> = (0..50).map(|i| (i as f32).sqrt() * 0.1).collect();
        let mut row = Row::F32(v.clone());
        let mut buf = Vec::new();
        row.update(&mut buf, Round::Nearest, |x| x.iter_mut().for_each(|y| *y = *y * 0.3 + 1e-3));
        let want: Vec<f32> = v.iter().map(|y| y * 0.3 + 1e-3).collect();
        assert_eq!(row.f32(), &want[..]);
        row.update(&mut buf, Round::Stochastic(7), |x| x.iter_mut().for_each(|y| *y *= 2.0));
        assert_eq!(row.f32(), &want.iter().map(|y| y * 2.0).collect::<Vec<_>>()[..]);
        assert!(buf.is_empty(), "an f32 row needs no copy");
        assert_eq!(row.bytes(), 200);
    }

    #[test]
    fn stochastic_rounding_is_unbiased_fixed_by_its_seed_and_keeps_small_additions() {
        let mut buf = Vec::new();
        // a value on its hand's steps stays as it is, whatever the seed
        let (na, k) = (3, 40);
        let v = reference(&sample(na, k), k);
        for seed in 0..5 {
            let mut row = Row::zeros(na, k, true);
            row.update(&mut buf, Round::Stochastic(seed), |x| x.copy_from_slice(&v));
            assert_eq!(row.read(&mut buf), &v[..]);
        }
        // between two steps: one of the two, the upper with the probability of the distance (mean within 4 sigma)
        // (a hand whose largest is 1: steps of 2^(0 - 14))
        let (m, x) = (1.0f32, 0.3f32 + 0.37 * 2f32.powi(-14));
        let step = 2f64.powi(-14);
        let (lo, hi) = ((x as f64 / step).floor() * step, (x as f64 / step).floor() * step + step);
        let n = 20_000;
        let mut sum = 0f64;
        for seed in 0..n {
            let mut row = Row::zeros(2, 1, true);
            row.update(&mut buf, Round::Stochastic(sum_seed(seed, 9)), |r| r.copy_from_slice(&[m, x]));
            let got = row.read(&mut buf)[1] as f64;
            assert!(got == lo || got == hi, "{} is not {} or {}", got, lo, hi);
            sum += got;
        }
        let p = (x as f64 - lo) / step;
        let sigma = step * (p * (1.0 - p) / n as f64).sqrt();
        assert!((sum / n as f64 - x as f64).abs() < 4.0 * sigma, "mean {} for {}", sum / n as f64, x);
        // the same seed gives the same bits, another iteration or node others (one seed in 200 starts so close to this one
        // that it rounds this small row alike)
        let w: Vec<f32> = sample(na, k).iter().map(|y| y * 0.999).collect();
        let round = |seed: u64| {
            let mut row = Row::zeros(na, k, true);
            row.update(&mut Vec::new(), Round::Stochastic(seed), |x| x.copy_from_slice(&w));
            row
        };
        assert_eq!(round(sum_seed(3, 5)), round(sum_seed(3, 5)));
        let alike = |seeds: &mut dyn Iterator<Item = u64>| seeds.filter(|&s| round(s) == round(sum_seed(3, 5))).count();
        assert!(alike(&mut (4..204).map(|t| sum_seed(t, 5))) <= 4);
        assert!(alike(&mut (6..206).map(|node| sum_seed(3, node))) <= 4);
        // a sum that grows by less than half a step an iteration (a rarely taken action next to a common one): to
        // nearest it stops early; stochastically it follows the exact sum (the mean of 1,000 hands within 10 %, 7 sigma)
        let (k, iters) = (1000, 2000u32);
        let (mut near, mut sto) = (Row::zeros(2, k, true), Row::zeros(2, k, true));
        let mut exact = [0f64; 2];
        for t in 0..iters {
            let add = |x: &mut [f32]| {
                x[..k].iter_mut().for_each(|y| *y += 1.0);
                x[k..].iter_mut().for_each(|y| *y += 1e-4);
            };
            near.update(&mut buf, Round::Nearest, add);
            sto.update(&mut buf, Round::Stochastic(sum_seed(t, 0)), add);
            exact[0] += 1.0;
            exact[1] += 1e-4;
        }
        let mean = |r: &Row, buf: &mut Vec<f32>| r.read(buf)[k..].iter().map(|&y| y as f64).sum::<f64>() / k as f64;
        let (mn, ms) = (mean(&near, &mut buf), mean(&sto, &mut buf));
        assert!(mn < 0.5 * exact[1], "to nearest {} for {}: the small additions are lost", mn, exact[1]);
        assert!((ms - exact[1]).abs() < 0.1 * exact[1], "stochastically {} for {}", ms, exact[1]);
        assert_eq!(sto.read(&mut buf)[0] as f64, exact[0], "the common action's sum is on its steps");
    }
}
