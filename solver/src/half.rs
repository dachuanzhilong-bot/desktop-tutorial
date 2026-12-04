//! Regrets and strategy sums in 16 bits (REFACTOR_PLAN 4-4).  A `Row` holds one decision node's `na * k` values, as
//! f32 or as IEEE 754 binary16 times one power of two per row (`block_scale` of the row's largest magnitude, so the
//! largest value keeps the full 11 bit precision and a value 2^-24 of it is still kept).  The conversions round to
//! nearest, ties to even, as the F16C instructions.  A walk reads a 16 bit row into f32 (`Row::read`), does the same
//! arithmetic as on an f32 row, and stores the result rounded (`Row::update`); on an f32 row both are the row itself, so
//! a solver without 16 bit rows computes bit for bit what it did before.

/// f32 -> binary16 bits, round to nearest, ties to even (overflow: infinity), as the F16C instructions
pub fn f32_to_f16(x: f32) -> u16 {
    let b = x.to_bits();
    let sign = ((b >> 16) & 0x8000) as u16;
    let exp = ((b >> 23) & 0xff) as i32;
    let man = b & 0x7f_ffff;
    if exp == 0xff {
        // infinity; a NaN quiet, with the top of its payload (as the F16C instructions convert it)
        return sign | 0x7c00 | if man != 0 { 0x200 | (man >> 13) as u16 } else { 0 };
    }
    let e = exp - 127 + 15;
    if e >= 0x1f {
        return sign | 0x7c00;
    }
    if e <= 0 {
        if e < -10 {
            return sign;
        }
        let m = man | 0x80_0000;
        let shift = (14 - e) as u32;
        let half = 1u32 << (shift - 1);
        let mut r = m >> shift;
        let rem = m & ((1u32 << shift) - 1);
        if rem > half || (rem == half && (r & 1) == 1) {
            r += 1;
        }
        return sign | r as u16;
    }
    let mut r = ((e as u32) << 10) | (man >> 13);
    let rem = man & 0x1fff;
    if rem > 0x1000 || (rem == 0x1000 && (r & 1) == 1) {
        r += 1;
    }
    sign | r as u16
}

/// binary16 bits -> f32 (exact)
pub fn f16_to_f32(h: u16) -> f32 {
    let neg = h & 0x8000 != 0;
    let exp = ((h >> 10) & 0x1f) as u32;
    let man = (h & 0x3ff) as u32;
    let v = if exp == 0 {
        man as f32 * f32::from_bits((127 - 24) << 23)
    } else if exp == 0x1f {
        f32::from_bits(0x7f80_0000 | (man << 13))
    } else {
        f32::from_bits(((exp + 127 - 15) << 23) | (man << 13))
    };
    if neg { -v } else { v }
}

/// The power of two scale of a block whose largest magnitude is `m` (> 0): `m / scale` in [2^14, 2^15), below the
/// largest binary16 (65,504)
pub fn block_scale(m: f32) -> f32 {
    let e = ((m.to_bits() >> 23) & 0xff) as i32 - 127; // floor(log2 m) for a normal m
    f32::from_bits(((e - 14 + 127).clamp(1, 254) as u32) << 23)
}

/// Round every value of `v` to what binary16 times the block's scale (`block_scale` of its largest magnitude) keeps.
pub fn round_block(v: &mut [f32]) {
    let m = v.iter().fold(0f32, |m, &x| m.max(x.abs()));
    if !(m > 0.0 && m.is_finite()) {
        return;
    }
    let s = block_scale(m);
    let inv = 1.0 / s;
    for x in v.iter_mut() {
        *x = f16_to_f32(f32_to_f16(*x * inv)) * s;
    }
}

/// the exponent of `block_scale(m)` (`scale == 2^exp`); 0 for a row of zeros
fn scale_exp(m: f32) -> i16 {
    if m > 0.0 { ((block_scale(m).to_bits() >> 23) as i32 - 127) as i16 } else { 0 }
}

fn pow2(exp: i16) -> f32 {
    f32::from_bits(((exp as i32 + 127) as u32) << 23)
}

/// One decision node's regrets or strategy sums (`Solver::regret` / `Solver::ssum`), `na * k` values.
#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    F32(Vec<f32>),
    /// 16 bits a value: value `i` is `f16_to_f32(bits[i]) * 2^exp`
    F16 { exp: i16, bits: Box<[u16]> },
}

impl Default for Row {
    fn default() -> Self {
        Row::F32(Vec::new())
    }
}

impl Row {
    /// `n` zeros, in 16 bits or f32
    pub fn zeros(n: usize, half: bool) -> Row {
        if half { Row::F16 { exp: 0, bits: vec![0u16; n].into_boxed_slice() } } else { Row::F32(vec![0f32; n]) }
    }

    pub fn len(&self) -> usize {
        match self {
            Row::F32(v) => v.len(),
            Row::F16 { bits, .. } => bits.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn is_half(&self) -> bool {
        matches!(self, Row::F16 { .. })
    }

    /// bytes the values take
    pub fn bytes(&self) -> usize {
        match self {
            Row::F32(v) => v.len() * 4,
            Row::F16 { bits, .. } => bits.len() * 2,
        }
    }

    /// The values of an f32 row.  A 16 bit row has no f32 values to lend: read it with `read`.
    pub fn f32(&self) -> &[f32] {
        match self {
            Row::F32(v) => v,
            Row::F16 { .. } => panic!("a 16 bit row is read with Row::read"),
        }
    }

    /// The values of an f32 row, to change in place.  A 16 bit row is changed with `update` / `store`.
    pub fn f32_mut(&mut self) -> &mut [f32] {
        match self {
            Row::F32(v) => v,
            Row::F16 { .. } => panic!("a 16 bit row is changed with Row::update"),
        }
    }

    /// The values in f32: an f32 row's own, or a 16 bit row's decoded into `buf` (exact).
    pub fn read<'a>(&'a self, buf: &'a mut Vec<f32>) -> &'a [f32] {
        match self {
            Row::F32(v) => v,
            Row::F16 { exp, bits } => {
                decode(bits, *exp, buf);
                buf
            }
        }
    }

    /// Change the values with `f`: an f32 row in place (the arithmetic of `f`, nothing else); a 16 bit row on its values
    /// in f32 (`buf`), then stored rounded (`store`).
    pub fn update(&mut self, buf: &mut Vec<f32>, f: impl FnOnce(&mut [f32])) {
        match self {
            Row::F32(v) => f(v),
            Row::F16 { exp, bits } => {
                decode(bits, *exp, buf);
                f(buf);
                *exp = encode(buf, bits);
            }
        }
    }

    /// Set the values (`v.len() == self.len()`): copied into an f32 row, rounded into a 16 bit row (to nearest, with the
    /// scale of `v`'s largest magnitude).
    pub fn store(&mut self, v: &[f32]) {
        assert_eq!(v.len(), self.len(), "a row keeps its length");
        match self {
            Row::F32(dst) => dst.copy_from_slice(v),
            Row::F16 { exp, bits } => *exp = encode(v, bits),
        }
    }

    /// set every value to 0
    pub fn fill_zero(&mut self) {
        match self {
            Row::F32(v) => v.fill(0.0),
            Row::F16 { exp, bits } => {
                *exp = 0;
                bits.fill(0);
            }
        }
    }
}

fn decode(bits: &[u16], exp: i16, out: &mut Vec<f32>) {
    let s = pow2(exp);
    out.clear();
    out.resize(bits.len(), 0.0);
    #[cfg(target_arch = "x86_64")]
    if simd::available() {
        // SAFETY: the CPU has F16C and AVX (checked at run time)
        unsafe { simd::decode(bits, s, out) };
        return;
    }
    decode_soft(bits, s, out);
}

fn decode_soft(bits: &[u16], s: f32, out: &mut [f32]) {
    for (o, &b) in out.iter_mut().zip(bits) {
        *o = f16_to_f32(b) * s;
    }
}

/// `v` into `bits` with the scale of its largest magnitude; returns the scale's exponent
fn encode(v: &[f32], bits: &mut [u16]) -> i16 {
    let m = v.iter().fold(0f32, |m, &x| m.max(x.abs()));
    let exp = scale_exp(m);
    let inv = pow2(-exp);
    if exp_sr() {
        for (b, &x) in bits.iter_mut().zip(v) {
            *b = f32_to_f16_sr(x * inv);
        }
        return exp;
    }
    #[cfg(target_arch = "x86_64")]
    if simd::available() {
        // SAFETY: the CPU has F16C and AVX (checked at run time)
        unsafe { simd::encode(v, inv, bits) };
        return exp;
    }
    encode_soft(v, inv, bits);
    exp
}

/// EXPERIMENT: TESSERA_HALF_SR=1 rounds stochastically (thread-local xorshift)
pub fn exp_sr() -> bool {
    static SR: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SR.get_or_init(|| std::env::var("TESSERA_HALF_SR").is_ok_and(|v| v == "1"))
}

/// EXPERIMENT: TESSERA_HALF_ROWS = both (default) | regret | ssum
pub fn exp_rows() -> (bool, bool) {
    static R: std::sync::OnceLock<(bool, bool)> = std::sync::OnceLock::new();
    *R.get_or_init(|| match std::env::var("TESSERA_HALF_ROWS").unwrap_or_default().as_str() {
        "regret" => (true, false),
        "ssum" => (false, true),
        _ => (true, true),
    })
}

thread_local! {
    static RNG: std::cell::Cell<u64> = std::cell::Cell::new({
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        std::thread::current().id().hash(&mut h);
        (h.finish() | 1) ^ 0x9e37_79b9_7f4a_7c15
    });
}

fn next_rand() -> u32 {
    RNG.with(|c| {
        let mut r = c.get();
        r ^= r << 13;
        r ^= r >> 7;
        r ^= r << 17;
        c.set(r);
        (r >> 32) as u32
    })
}

/// stochastic rounding to binary16 (normal and subnormal range down to 2^-24; below that, to nearest)
fn f32_to_f16_sr(y: f32) -> u16 {
    let b = y.to_bits();
    let mag = b & 0x7fff_ffff;
    let e = ((mag >> 23) as i32) - 127;
    if !(y.is_finite()) || mag == 0 || !(-24..=15).contains(&e) {
        return f32_to_f16(y);
    }
    let d = if e >= -14 { 13 } else { 13 + (-14 - e) } as u32;
    let mask = (1u32 << d) - 1;
    let m2 = (mag + (next_rand() & mask)) & !mask;
    f32_to_f16(f32::from_bits((b & 0x8000_0000) | m2))
}

/// EXPERIMENT: TESSERA_SIM_I16 = regret | ssum | both: round f32 rows as 16 bit integers with a power of two scale per
/// hand (per support entry j over its na actions, layout a * k + j)
pub fn sim_i16(kind_regret: bool) -> bool {
    static M: std::sync::OnceLock<(bool, bool)> = std::sync::OnceLock::new();
    let (r, s) = *M.get_or_init(|| match std::env::var("TESSERA_SIM_I16").unwrap_or_default().as_str() {
        "regret" => (true, false),
        "ssum" => (false, true),
        "both" => (true, true),
        _ => (false, false),
    });
    if kind_regret { r } else { s }
}

/// EXPERIMENT: TESSERA_SIM_BITS = N (1..22): round every f32 row value to N mantissa bits (to nearest, ties to even)
/// after each update, a perturbation of f32 at its own rounding level (N = 22: one bit less than f32)
pub fn sim_bits() -> u32 {
    static B: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *B.get_or_init(|| std::env::var("TESSERA_SIM_BITS").ok().and_then(|v| v.parse().ok()).filter(|&b| (1..23).contains(&b)).unwrap_or(0))
}

pub fn round_mant(x: f32, b: u32) -> f32 {
    let drop = 23 - b;
    let bits = x.to_bits();
    let lsb = (bits >> drop) & 1;
    f32::from_bits((bits + (1 << (drop - 1)) - 1 + lsb) & !((1u32 << drop) - 1))
}

/// EXPERIMENT (tests): overrides the env variables when not u32::MAX: bits & 0xff = mantissa bits (0: none),
/// 0x100 = i16 regret, 0x200 = i16 ssum, 0x400 = the river only
pub static SIM_OVERRIDE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(u32::MAX);

/// the experiments' rounding after an update of a row (`regret`: a regret row, else a strategy sum row)
pub fn sim_round(row: &mut Row, k: usize, regret: bool, street: u8) {
    let o = SIM_OVERRIDE.load(std::sync::atomic::Ordering::Relaxed);
    let (i16r, b, sr) = if o == u32::MAX {
        (sim_i16(regret), sim_bits(), false)
    } else {
        if o & 0x400 != 0 && street < 2 {
            return;
        }
        // 0x800: the mantissa bits for strategy sums only; 0x1000: strategy sums to 16 bit integers stochastically
        let b = if regret && o & 0x800 != 0 { 0 } else { o & 0xff };
        (o & if regret { 0x100 } else { 0x200 } != 0, b, !regret && o & 0x1000 != 0)
    };
    if !i16r && b == 0 {
        // nothing to simulate: a 16 bit row (`--half`) is left to its own rounding
        return;
    }
    let v = row.f32_mut();
    if i16r {
        if sr {
            round_i16_hand_sr(v, k);
        } else {
            round_i16_hand(v, k);
        }
    }
    if b > 0 {
        v.iter_mut().for_each(|x| *x = round_mant(*x, b));
    }
}

/// `round_i16_hand` with stochastic rounding (unbiased: down or up with the probabilities of the distances)
pub fn round_i16_hand_sr(v: &mut [f32], k: usize) {
    if k == 0 {
        return;
    }
    let na = v.len() / k;
    for j in 0..k {
        let m = (0..na).fold(0f32, |m, a| m.max(v[a * k + j].abs()));
        if !(m > 0.0 && m.is_finite()) {
            continue;
        }
        let mut e = (m / 32767.0).log2().ceil() as i32;
        if m / 2f32.powi(e) > 32767.0 {
            e += 1;
        }
        let sc = 2f32.powi(e);
        for a in 0..na {
            let x = &mut v[a * k + j];
            let u = (next_rand() >> 8) as f32 * (1.0 / 16_777_216.0);
            *x = (*x / sc + u).floor().clamp(-32767.0, 32767.0) * sc;
        }
    }
}

pub fn round_i16_hand(v: &mut [f32], k: usize) {
    if k == 0 {
        return;
    }
    let na = v.len() / k;
    for j in 0..k {
        let m = (0..na).fold(0f32, |m, a| m.max(v[a * k + j].abs()));
        if !(m > 0.0 && m.is_finite()) {
            continue;
        }
        // smallest power of two scale with m / scale <= 32767
        let mut e = (m / 32767.0).log2().ceil() as i32;
        if m / 2f32.powi(e) > 32767.0 {
            e += 1;
        }
        let sc = 2f32.powi(e);
        for a in 0..na {
            let x = &mut v[a * k + j];
            *x = (*x / sc).round_ties_even().clamp(-32767.0, 32767.0) * sc;
        }
    }
}

fn encode_soft(v: &[f32], inv: f32, bits: &mut [u16]) {
    for (b, &x) in bits.iter_mut().zip(v) {
        *b = f32_to_f16(x * inv);
    }
}

/// The conversions with the F16C instructions, 8 values at a time: the same multiplications and the same rounding (to
/// nearest, ties to even) as `decode_soft` / `encode_soft`, so the same bits (test `the_f16c_path_gives_the_bits_of_the_software_one`).
#[cfg(target_arch = "x86_64")]
mod simd {
    use std::arch::x86_64::*;

    pub fn available() -> bool {
        std::arch::is_x86_feature_detected!("f16c") && std::arch::is_x86_feature_detected!("avx")
    }

    #[target_feature(enable = "f16c,avx")]
    pub unsafe fn decode(bits: &[u16], s: f32, out: &mut [f32]) {
        let n = bits.len().min(out.len());
        let n8 = n / 8 * 8;
        let vs = _mm256_set1_ps(s);
        let mut i = 0;
        while i < n8 {
            let h = _mm_loadu_si128(bits.as_ptr().add(i) as *const __m128i);
            _mm256_storeu_ps(out.as_mut_ptr().add(i), _mm256_mul_ps(_mm256_cvtph_ps(h), vs));
            i += 8;
        }
        super::decode_soft(&bits[n8..n], s, &mut out[n8..n]);
    }

    #[target_feature(enable = "f16c,avx")]
    pub unsafe fn encode(v: &[f32], inv: f32, bits: &mut [u16]) {
        let n = bits.len().min(v.len());
        let n8 = n / 8 * 8;
        let vi = _mm256_set1_ps(inv);
        let mut i = 0;
        while i < n8 {
            let x = _mm256_mul_ps(_mm256_loadu_ps(v.as_ptr().add(i)), vi);
            _mm_storeu_si128(bits.as_mut_ptr().add(i) as *mut __m128i, _mm256_cvtps_ph::<_MM_FROUND_TO_NEAREST_INT>(x));
            i += 8;
        }
        super::encode_soft(&v[n8..n], inv, &mut bits[n8..n]);
    }
}

/// A row's (or an f32 vector's) bits as u32 words, for tests that compare solvers bit for bit: an f32 row as its
/// length and its values' bits (what the tests compared before 16 bit rows existed); a 16 bit row as its length with
/// the top bit set, its exponent and its values.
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
            Row::F16 { exp, bits } => [bits.len() as u32 | 1 << 31, *exp as u32].into_iter().chain(bits.iter().map(|&b| b as u32)).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversions_round_to_nearest_even_and_keep_every_half() {
        for h in 0u16..=0xffff {
            let x = f16_to_f32(h);
            if x.is_nan() {
                continue;
            }
            assert_eq!(f32_to_f16(x), h, "{:#06x} -> {} -> back", h, x);
        }
        assert_eq!(f32_to_f16(1.0), 0x3c00);
        assert_eq!(f32_to_f16(65504.0), 0x7bff);
        assert_eq!(f32_to_f16(1e6), 0x7c00);
        assert_eq!(f16_to_f32(f32_to_f16(1.0 + 1.0 / 4096.0)), 1.0, "a tie goes to the even mantissa");
        assert_eq!(f16_to_f32(f32_to_f16(1.0 + 3.0 / 2048.0)), 1.0 + 2.0 / 1024.0, "1.5 steps: the tie goes up to the even mantissa");
        assert_eq!(f16_to_f32(1), 2f32.powi(-24));
    }

    #[test]
    fn a_rounded_block_is_within_half_a_step_of_its_scale() {
        let mut v: Vec<f32> = (0..1000).map(|i| ((i as f32) * 0.731).sin() * 37.5 + if i % 7 == 0 { 1e-6 } else { 0.0 }).collect();
        let before = v.clone();
        round_block(&mut v);
        let m = before.iter().fold(0f32, |m, &x| m.max(x.abs()));
        for (a, b) in before.iter().zip(&v) {
            assert!((a - b).abs() <= a.abs().max(m * 2f32.powi(-28)) * 2f32.powi(-11) * 1.0001, "{} -> {}", a, b);
        }
    }

    #[test]
    fn a_16_bit_row_keeps_what_round_block_keeps_and_reads_back_exactly() {
        let v: Vec<f32> = (0..500).map(|i| ((i as f32) * 1.37).cos() * 1234.5 - if i % 5 == 0 { 3e-4 } else { 0.0 }).collect();
        let mut row = Row::zeros(v.len(), true);
        assert_eq!(row.bytes(), 1000);
        row.store(&v);
        let mut want = v.clone();
        round_block(&mut want);
        let mut buf = Vec::new();
        assert_eq!(row.read(&mut buf).iter().map(|x| x.to_bits()).collect::<Vec<_>>(), want.iter().map(|x| x.to_bits()).collect::<Vec<_>>());
        // storing what was read changes nothing: the largest magnitude, and so the scale, is the same
        let again = row.read(&mut buf).to_vec();
        let before = row.clone();
        row.store(&again);
        assert_eq!(row, before);
        // an update is a read, the arithmetic, and a store
        row.update(&mut buf, |x| x.iter_mut().for_each(|y| *y = *y * 0.5 + 1.0));
        let mut want2: Vec<f32> = want.iter().map(|y| y * 0.5 + 1.0).collect();
        round_block(&mut want2);
        assert_eq!(row.read(&mut buf), &want2[..]);
        row.fill_zero();
        assert!(row.read(&mut buf).iter().all(|&x| x == 0.0));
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

    #[cfg(target_arch = "x86_64")]
    #[test]
    fn the_f16c_path_gives_the_bits_of_the_software_one() {
        if !simd::available() {
            eprintln!("no F16C here: nothing to compare");
            return;
        }
        // every half's neighbourhood (below, at, between and above it, both signs) and random f32 bits, at several scales
        let mut xs: Vec<f32> = Vec::new();
        for h in 0u16..0x7c00 {
            let x = f16_to_f32(h);
            let next = f16_to_f32(h + 1);
            for y in [x, (x + next) / 2.0, f32::from_bits(x.to_bits().wrapping_sub(1)), f32::from_bits(x.to_bits() + 1)] {
                xs.push(y);
                xs.push(-y);
            }
        }
        let mut r = 0x9e37_79b9_7f4a_7c15u64;
        for _ in 0..200_000 {
            r ^= r << 13;
            r ^= r >> 7;
            r ^= r << 17;
            let x = f32::from_bits(r as u32);
            if x.is_finite() {
                xs.push(x);
            }
        }
        for inv in [1.0f32, 2f32.powi(-20), 2f32.powi(30)] {
            let (mut a, mut b) = (vec![0u16; xs.len()], vec![0u16; xs.len()]);
            encode_soft(&xs, inv, &mut a);
            unsafe { simd::encode(&xs, inv, &mut b) };
            if let Some(i) = (0..a.len()).find(|&i| a[i] != b[i]) {
                panic!("encode at scale {}: {:e} ({:#010x}) -> soft {:#06x}, f16c {:#06x}", inv, xs[i], xs[i].to_bits(), a[i], b[i]);
            }
            let (mut fa, mut fb) = (vec![0f32; a.len()], vec![0f32; a.len()]);
            decode_soft(&a, 1.0 / inv, &mut fa);
            unsafe { simd::decode(&a, 1.0 / inv, &mut fb) };
            assert!(fa.iter().zip(&fb).all(|(x, y)| x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan())), "decode at scale {}", inv);
        }
    }

    #[test]
    fn exp_sr_is_unbiased() {
        for &x in &[1.0f32 + 1.0 / 3000.0, -123.456, 3.0e-6, 7.7e-8, 20000.5] {
            let n = 200_000;
            let mean: f64 = (0..n).map(|_| f16_to_f32(f32_to_f16_sr(x)) as f64).sum::<f64>() / n as f64;
            let lo = f16_to_f32(f32_to_f16(x));
            eprintln!("{} -> mean {} (RN {})", x, mean, lo);
            assert!(((mean - x as f64) / x as f64).abs() < 3e-3, "{} {}", x, mean);
        }
    }
}

#[cfg(test)]
mod exp_tests {
    #[test]
    fn round_mant_rounds_to_nearest_even() {
        use super::round_mant;
        assert_eq!(round_mant(1.0, 22), 1.0);
        let x = f32::from_bits(0x3f80_0001); // 1 + 2^-23: a tie between 1 and 1 + 2^-22, to even
        assert_eq!(round_mant(x, 22), 1.0);
        let y = f32::from_bits(0x3f80_0003); // 1 + 3 * 2^-23: a tie, to even (1 + 4 * 2^-23)
        assert_eq!(round_mant(y, 22).to_bits(), 0x3f80_0004);
        assert_eq!(round_mant(-1.75, 1), -2.0);
        assert_eq!(round_mant(f32::from_bits(0x3fff_ffff), 22), 2.0);
    }
}
