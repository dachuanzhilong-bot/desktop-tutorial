//! Half precision (IEEE 754 binary16) for the regrets and strategy sums (REFACTOR_PLAN 4-4, experiment): the conversions
//! (round to nearest, ties to even, as the F16C instructions) and a block rounding with a power of two scale per block
//! (`round_block`).  `SIMULATE` makes the training walks round every block they update to what a 16 bit store would keep,
//! so the effect on the solve can be measured before the store exists.
use std::sync::atomic::{AtomicBool, Ordering};

/// the training walks round each regret / strategy sum block they update (`round_block`)
pub static SIMULATE: AtomicBool = AtomicBool::new(false);

#[inline]
pub fn simulate() -> bool {
    SIMULATE.load(Ordering::Relaxed)
}

/// f32 -> binary16 bits, round to nearest, ties to even (overflow: infinity)
pub fn f32_to_f16(x: f32) -> u16 {
    let b = x.to_bits();
    let sign = ((b >> 16) & 0x8000) as u16;
    let exp = ((b >> 23) & 0xff) as i32;
    let man = b & 0x7f_ffff;
    if exp == 0xff {
        return sign | 0x7c00 | if man != 0 { 0x200 } else { 0 };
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
}
