//! Card helpers and the 13x13 hand-class grid.
//!
//! Card index: `rank * 4 + suit`, rank 0 = deuce .. 12 = ace, suit 0..4.
//!
//! Hand-class index = `row * 13 + col` on the usual range chart:
//! row/col 0 = A ... 12 = 2.  Diagonal = pairs, above the diagonal (row < col)
//! = suited, below (row > col) = offsuit.

pub const NUM_CLASSES: usize = 169;
pub const RANK_CHARS: &[u8; 13] = b"23456789TJQKA";
pub const SUIT_CHARS: &[u8; 4] = b"cdhs";

#[inline]
pub fn rank(c: u8) -> usize {
    (c >> 2) as usize
}
#[inline]
pub fn suit(c: u8) -> usize {
    (c & 3) as usize
}

pub fn card_name(c: u8) -> String {
    format!("{}{}", RANK_CHARS[rank(c)] as char, SUIT_CHARS[suit(c)] as char)
}

/// class index of two hole cards
pub fn class_of(c1: u8, c2: u8) -> usize {
    let (r1, r2) = (rank(c1), rank(c2));
    let (hi, lo) = if r1 >= r2 { (r1, r2) } else { (r2, r1) };
    if hi == lo {
        (12 - hi) * 13 + (12 - hi)
    } else if suit(c1) == suit(c2) {
        (12 - hi) * 13 + (12 - lo)
    } else {
        (12 - lo) * 13 + (12 - hi)
    }
}

/// (high rank, low rank, suited, pair) for a class
pub fn class_info(cls: usize) -> (usize, usize, bool, bool) {
    let (i, j) = (cls / 13, cls % 13);
    if i == j {
        (12 - i, 12 - i, false, true)
    } else if i < j {
        (12 - i, 12 - j, true, false)
    } else {
        (12 - j, 12 - i, false, false)
    }
}

pub fn class_name(cls: usize) -> String {
    let (hi, lo, suited, pair) = class_info(cls);
    let mut s = String::new();
    s.push(RANK_CHARS[hi] as char);
    s.push(RANK_CHARS[lo] as char);
    if !pair {
        s.push(if suited { 's' } else { 'o' });
    }
    s
}

pub fn class_count(cls: usize) -> usize {
    let (_, _, suited, pair) = class_info(cls);
    if pair {
        6
    } else if suited {
        4
    } else {
        12
    }
}

/// `out[a]` = how much of `x` (a weight for each class, the same for all its combos) an opponent can hold when one holds a hand of class `a`,
/// as a share of his 1,225 combos: all of it, less what has the first card, less what has the second, and the hand itself, which was
/// taken off twice.  The same as the matrix of `disjoint_pairs` times `x`, in a fraction of the time
pub fn unblocked(x: &[f32], out: &mut [f32]) {
    let (x, out) = (&x.as_chunks::<13>().0[..13], &mut out.as_chunks_mut::<13>().0[..13]);
    // by rank (0 = ace, as on the chart): the combos with one given card of it.  Three of a pair, one of a suited hand, three of an offsuit one
    let mut with = [0f32; 13];
    for i in 0..13 {
        let mut row = x[i];
        row.iter_mut().take(i).for_each(|w| *w *= 3.0);
        row[i] *= 1.5; // once by its row, once by its column
        with[i] += row.iter().sum::<f32>();
        with.iter_mut().zip(row).for_each(|(w, r)| *w += r);
    }
    // every combo has two cards, and every rank four
    let all = 2.0 * with.iter().sum::<f32>();
    for i in 0..13 {
        for j in 0..13 {
            out[i][j] = (all - with[i] - with[j] + x[i][j]) / 1225.0;
        }
    }
}

/// All concrete two-card combos of a class.
pub fn class_combos(cls: usize) -> Vec<(u8, u8)> {
    let (hi, lo, suited, pair) = class_info(cls);
    let mut v = Vec::new();
    if pair {
        for s1 in 0..4u8 {
            for s2 in (s1 + 1)..4 {
                v.push(((hi * 4) as u8 + s1, (hi * 4) as u8 + s2));
            }
        }
    } else if suited {
        for s in 0..4u8 {
            v.push(((hi * 4) as u8 + s, (lo * 4) as u8 + s));
        }
    } else {
        for s1 in 0..4u8 {
            for s2 in 0..4u8 {
                if s1 != s2 {
                    v.push(((hi * 4) as u8 + s1, (lo * 4) as u8 + s2));
                }
            }
        }
    }
    v
}

#[inline]
pub fn disjoint(a: (u8, u8), b: (u8, u8)) -> bool {
    a.0 != b.0 && a.0 != b.1 && a.1 != b.0 && a.1 != b.1
}

/// number of ordered (combo of a, combo of b) pairs that do not share a card
pub fn disjoint_pairs(a: usize, b: usize) -> usize {
    let ca = class_combos(a);
    let cb = class_combos(b);
    let mut n = 0;
    for &x in &ca {
        for &y in &cb {
            if disjoint(x, y) {
                n += 1;
            }
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn class_roundtrip_counts() {
        let total: usize = (0..NUM_CLASSES).map(class_count).sum();
        assert_eq!(total, 1326);
        let mut seen = vec![0usize; NUM_CLASSES];
        for c1 in 0..52u8 {
            for c2 in (c1 + 1)..52 {
                seen[class_of(c1, c2)] += 1;
            }
        }
        for cls in 0..NUM_CLASSES {
            assert_eq!(seen[cls], class_count(cls), "{}", class_name(cls));
            assert_eq!(class_combos(cls).len(), class_count(cls));
        }
    }

    #[test]
    fn grid_layout() {
        // AA top-left, AKs top row, AKo first column, 22 bottom-right
        assert_eq!(class_name(0), "AA");
        assert_eq!(class_name(1), "AKs");
        assert_eq!(class_name(13), "AKo");
        assert_eq!(class_name(168), "22");
    }

    #[test]
    fn unblocked_is_the_matrix_of_the_pairs_that_fit() {
        let mut rng = crate::rng::Rng::new(3);
        let k = NUM_CLASSES;
        let pairs: Vec<f64> = (0..k * k).map(|i| disjoint_pairs(i / k, i % k) as f64 / class_count(i / k) as f64 / 1225.0).collect();
        for range in 0..4 {
            // all hands, a wide range, a narrow one, one class
            let x: Vec<f32> = (0..k).map(|c| [1.0, rng.unit() as f32, if rng.below(20) == 0 { rng.unit() as f32 } else { 0.0 }, (c == 14) as u8 as f32][range]).collect();
            let mut out = vec![f32::NAN; k];
            unblocked(&x, &mut out);
            for a in 0..k {
                let want: f64 = (0..k).map(|b| pairs[a * k + b] * x[b] as f64).sum();
                assert!((out[a] as f64 - want).abs() < 2e-6 * want.max(0.05), "range {}, {}: {} is not {}", range, class_name(a), out[a], want);
            }
        }
    }
}
