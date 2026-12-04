//! Regrets and strategy sums in 16 bits (REFACTOR_PLAN 4-4, `docs/14` §20).  A `Row` holds one decision node's
//! `na * k` values (action-major: value `a * k + j` is action `a` of support entry, i.e. hand, `j`), as f32 or as 16 bit
//! integers with one power of two scale per hand: the hand's largest magnitude over its actions is kept with 15 bits
//! (16,384 to 32,767 steps), its other actions on the same steps.  A scale per hand, not per node: a node's hands differ
//! by many orders of magnitude (their reach), and binary16 with one scale per node (11 bits) left the solve at
//! 3 times the f32 exploitability (`docs/14` §20).
//!
//! A walk reads a 16 bit row into f32 (`Row::read`), does the same arithmetic as on an f32 row, and stores the result
//! rounded to nearest (`Row::update`); on an f32 row both are the row itself, so a solver without 16 bit rows computes
//! bit for bit what it did before.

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

/// adding and subtracting it rounds an f32 of magnitude below 2^22 to an integer, to nearest, ties to even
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
            Row::Q16 { exp, q } => {
                decode(exp, q, buf);
                buf
            }
        }
    }

    /// Change the values with `f`: an f32 row in place (the arithmetic of `f`, nothing else); a 16 bit row on its values
    /// in f32 (`buf`), then stored rounded (`store`).
    pub fn update(&mut self, buf: &mut Vec<f32>, f: impl FnOnce(&mut [f32])) {
        match self {
            Row::F32(v) => f(v),
            Row::Q16 { exp, q } => {
                decode(exp, q, buf);
                let n = q.len();
                f(&mut buf[..n]);
                encode(buf, exp, q);
            }
        }
    }

    /// Set the values (`v.len() == self.len()`): copied into an f32 row, rounded into a 16 bit row.
    pub fn store(&mut self, v: &[f32]) {
        assert_eq!(v.len(), self.len(), "a row keeps its length");
        match self {
            Row::F32(dst) => dst.copy_from_slice(v),
            Row::Q16 { exp, q } => {
                let mut buf = Vec::with_capacity(v.len() + exp.len());
                buf.extend_from_slice(v);
                encode(&mut buf, exp, q);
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

/// `q` with the scales `exp` into `out` (exactly: a 16 bit integer times a power of two)
fn decode(exp: &[i8], q: &[i16], out: &mut Vec<f32>) {
    let (n, k) = (q.len(), exp.len());
    out.clear();
    out.resize(n + k, 0.0);
    if k > 0 {
        let (vals, scale) = out.split_at_mut(n);
        for (s, &e) in scale.iter_mut().zip(exp) {
            *s = pow2(e as i32);
        }
        for (dst, src) in vals.chunks_exact_mut(k).zip(q.chunks_exact(k)) {
            for ((d, &x), &s) in dst.iter_mut().zip(src).zip(scale.iter()) {
                *d = x as f32 * s;
            }
        }
    }
    out.truncate(n);
}

/// `buf[..q.len()]` rounded into `q` with a scale per hand (`hand_exp` of its largest magnitude); `buf` is also the
/// scratch for the hands' scales
fn encode(buf: &mut Vec<f32>, exp: &mut [i8], q: &mut [i16]) {
    let (n, k) = (q.len(), exp.len());
    if k == 0 {
        return;
    }
    buf.truncate(n);
    buf.resize(n + k, 0.0);
    let (vals, inv) = buf.split_at_mut(n);
    // the largest magnitude of each hand, then its scale (`inv` holds 1 / scale)
    for row in vals.chunks_exact(k) {
        for (m, &x) in inv.iter_mut().zip(row) {
            *m = m.max(x.abs());
        }
    }
    for (m, e) in inv.iter_mut().zip(exp.iter_mut()) {
        *e = hand_exp(*m);
        *m = pow2(-(*e as i32));
    }
    for (dst, src) in q.chunks_exact_mut(k).zip(vals.chunks_exact(k)) {
        for ((d, &x), &s) in dst.iter_mut().zip(src).zip(inv.iter()) {
            // |x * s| < 2^15 + 1, so the rounding trick is exact; the largest may round to 32,768
            *d = ((x * s + ROUND) - ROUND).clamp(-32767.0, 32767.0) as i16;
        }
    }
    buf.truncate(n);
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
        row.update(&mut buf, |x| x.iter_mut().for_each(|y| *y = *y * 0.5 - 1e-4));
        let want2 = reference(&want.iter().map(|y| y * 0.5 - 1e-4).collect::<Vec<_>>(), k);
        assert_eq!(row.read(&mut buf), &want2[..]);
        row.fill_zero();
        assert!(row.read(&mut buf).iter().all(|&x| x == 0.0));
        // an empty row (an empty support) stays empty
        let mut empty = Row::zeros(na, 0, true);
        empty.update(&mut buf, |x| assert!(x.is_empty()));
        assert!(empty.is_empty() && empty.read(&mut buf).is_empty());
    }

    #[test]
    fn an_f32_row_is_changed_in_place_with_nothing_else() {
        let v: Vec<f32> = (0..50).map(|i| (i as f32).sqrt() * 0.1).collect();
        let mut row = Row::F32(v.clone());
        let mut buf = Vec::new();
        row.update(&mut buf, |x| x.iter_mut().for_each(|y| *y = *y * 0.3 + 1e-3));
        let want: Vec<f32> = v.iter().map(|y| y * 0.3 + 1e-3).collect();
        assert_eq!(row.f32(), &want[..]);
        assert!(buf.is_empty(), "an f32 row needs no copy");
        assert_eq!(row.bytes(), 200);
    }
}
