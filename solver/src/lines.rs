//! What a flop is worth to every hand class, one pre-flop line at a time (REFACTOR_PLAN 6-11, docs/07 §2): the parts a hand plays on a
//! flop, and the table of lines that `measure_lines` measures and `gen_preflop --lines` solves with.
use crate::cards::*;

/// The parts a hand can play on a flop.  What a hand wins differs from its equity in the same way wherever it plays the same part, and the
/// hands of a range that play the same part take value from each other (`alike`).
pub const PARTS: [&str; 17] = [
    "nuts", "set", "two_pair", "overpair", "top_good", "top_weak", "second", "weak_pair", "ace_high", "two_over", "flush_draw", "nut_draw", "back_flush", "open_ended", "gutshot", "back_straight",
    "nothing",
];

/// Which of the `PARTS` a hand plays: at most one of the first ten (what it is), any of the draws, and `nothing` if it is none of the ten
pub fn parts(hand: (u8, u8), board: &[u8]) -> [bool; 17] {
    let (r, s) = (|c: u8| (c >> 2) as usize, |c: u8| (c & 3) as usize);
    let mut m = [false; 17];
    let (hi, lo) = (r(hand.0).max(r(hand.1)), r(hand.0).min(r(hand.1)));
    let mut b: Vec<usize> = board.iter().map(|&c| r(c)).collect();
    b.sort_unstable_by(|x, y| y.cmp(x));
    let mut count = [0usize; 13];
    for &x in b.iter().chain(&[hi, lo]) {
        count[x] += 1;
    }
    let suits = |k: usize| board.iter().filter(|&&c| s(c) == k).count();
    let own = |k: usize| (s(hand.0) == k) as usize + (s(hand.1) == k) as usize;
    let flush = (0..4).any(|k| own(k) > 0 && suits(k) + own(k) >= 5);
    // the ranks held (bit 0 = the ace played low), with and without the hole cards
    let bits = |v: &[usize]| v.iter().fold(0u32, |x, &r| x | 1 << (r + 1) | (r == 12) as u32);
    let (all, alone) = (bits(&[b[0], b[1], b[2], hi, lo]), bits(&b));
    let straight = |x: u32| (0..10).any(|i| x >> i & 31 == 31);
    let three = count[hi].max(count[lo]) >= 3;
    let paired_board = b[0] == b[1] || b[1] == b[2];
    let full = three && (hi != lo && count[hi] >= 2 && count[lo] >= 2 || hi == lo && paired_board && count[hi] == 3 || count[hi].max(count[lo]) == 4);
    if flush || full || straight(all) {
        m[0] = true;
        return m;
    }
    if three {
        m[1] = true;
    } else if hi != lo && count[hi] == 2 && count[lo] == 2 {
        m[2] = true;
    } else if hi == lo {
        m[if hi > b[0] { 3 } else if hi > b[1] { 6 } else { 7 }] = true;
    } else if count[hi] == 2 || count[lo] == 2 {
        let (pair, kicker) = if count[hi] == 2 { (hi, lo) } else { (lo, hi) };
        let good = kicker >= 10 || (pair == 12 && kicker >= 9);
        m[if pair == b[0] { if good { 4 } else { 5 } } else if pair == b[1] { 6 } else { 7 }] = true;
    } else {
        m[8] = hi == 12;
        m[9] = lo > b[0];
        m[16] = !m[8] && !m[9];
    }
    if let Some(k) = (0..4).find(|&k| own(k) > 0 && suits(k) + own(k) == 4) {
        m[10] = true;
        // the best card of the suit that is not on the board
        let best = (0..13).rev().find(|&x| !board.contains(&((x * 4 + k) as u8))).unwrap();
        m[11] = [hand.0, hand.1].iter().any(|&c| s(c) == k && r(c) == best);
    } else if (0..4).any(|k| own(k) == 2 && suits(k) == 1) {
        m[12] = true;
    }
    // the ranks that make a straight with the hole cards (and not on the board alone)
    let outs = (0..13).filter(|&x| straight(all | bits(&[x])) && !straight(alone | bits(&[x]))).count();
    if outs >= 2 {
        m[13] = true;
    } else if outs == 1 {
        m[14] = true;
    } else if !(hi == lo) && (0..10).any(|i| (all >> i & 31).count_ones() == 3 && (all & !alone) >> i & 31 != 0 && ((all & !alone) >> i & 31).count_ones() >= 2) {
        m[15] = true;
    }
    m
}

/// Every flop up to its suits, and how many of the 22,100 it stands for (1,755 of them)
pub fn flops_up_to_suits() -> Vec<([u8; 3], u32)> {
    let mut swaps: Vec<[u8; 4]> = vec![[0, 1, 2, 3]];
    for i in 0..3 {
        // every way to put one of the suits left at place i
        swaps = swaps.iter().flat_map(|s| (i..4).map(move |j| { let mut t = *s; t.swap(i, j); t })).collect();
    }
    let mut seen = std::collections::BTreeMap::new();
    for a in 0..52u8 {
        for b in a + 1..52 {
            for c in b + 1..52 {
                let first = swaps.iter().map(|s| { let mut f = [a, b, c].map(|x| x & !3 | s[(x & 3) as usize]); f.sort_unstable(); f }).min().unwrap();
                *seen.entry(first).or_insert(0) += 1;
            }
        }
    }
    seen.into_iter().collect()
}

/// By class: how many of its combos a flop leaves, and how many of those play each part
fn class_parts(flop: &[u8; 3]) -> Vec<([f32; 17], f32)> {
    (0..NUM_CLASSES)
        .map(|c| {
            let (mut n, mut all) = ([0f32; 17], 0f32);
            for (x, y) in class_combos(c) {
                if !flop.contains(&x) && !flop.contains(&y) {
                    all += 1.0;
                    parts((x, y), flop).iter().zip(&mut n).for_each(|(&m, n)| *n += m as u8 as f32);
                }
            }
            (n, all)
        })
        .collect()
}

/// By class: how often it plays each part, over all flops
pub fn mean_parts() -> Vec<[f64; 17]> {
    let mut sum = vec![([0f64; 17], 0f64); NUM_CLASSES];
    for (flop, times) in flops_up_to_suits() {
        for ((n, all), (sum, of)) in class_parts(&flop).iter().zip(&mut sum) {
            *of += (times as f32 * all) as f64;
            sum.iter_mut().zip(n).for_each(|(s, &n)| *s += (times as f32 * n) as f64);
        }
    }
    sum.into_iter().map(|(s, of)| s.map(|s| s / of)).collect()
}

/// `K` of `engine::Crowd` (`169 * 169`): how often two classes play the same part on a flop, every part times its weight, over all flops
pub fn alike(weights: &[f32; 17]) -> Vec<f32> {
    let k = NUM_CLASSES;
    let mut sum = vec![0f32; k * k];
    for (flop, times) in flops_up_to_suits() {
        let plays = class_parts(&flop);
        for (part, weight) in weights.iter().enumerate().filter(|(_, &w)| w > 0.0) {
            let share: Vec<f32> = plays.iter().map(|(n, all)| if *all > 0.0 { n[part] / all } else { 0.0 }).collect();
            for a in (0..k).filter(|&a| share[a] > 0.0) {
                let w = weight * times as f32 / 22100.0 * share[a];
                sum[a * k..(a + 1) * k].iter_mut().zip(&share).for_each(|(s, x)| *s += w * x);
            }
        }
    }
    sum
}

/// What the flop is worth to every hand class on one pre-flop line (REFACTOR_PLAN 6-11), measured on flops solved with the
/// line's ranges: the share of the pot that class `a` in position gets from class `c` out of position is
/// `e + ip[a] - oop[c]`, `e` its raw equity.  It may be more than the pot (a set wins bets that come later) or less than 0.
/// What the hands of a range take from each other (`engine::Crowd`) is left out of it and comes from the range that is being solved.
#[derive(Clone, Debug)]
pub struct LineValues {
    pub id: String,
    /// the two seats, counted from the back of the table (0 = the big blind, 1 = the small blind, 2 = the button, ...)
    pub oop: usize,
    pub ip: usize,
    /// the number of raises (0 = a limped pot) and the bet both have called, in bb
    pub level: u8,
    pub bet: f32,
    /// who raised last: 0 = out of position, 1 = in position, 2 = nobody
    pub kind: u8,
    pub spr: f32,
    /// per class: `[oop, ip]`
    pub bonus: [Vec<f32>; 2],
}

/// The lines that were measured; a line that was not takes the values of the one most like it (`nearest`).
#[derive(Clone, Debug, Default)]
pub struct LineTable {
    pub lines: Vec<LineValues>,
    /// what a hand of a range loses to itself (`engine::Crowd::own`) and to the hands that play the same part on a flop (by part), with a
    /// deep stack behind
    pub own: f32,
    pub alike: [f32; 17],
    pub note: String,
}

impl LineTable {
    /// Whether the hands of a range take value from each other at all
    pub fn crowded(&self) -> bool {
        self.own > 0.0 || self.alike.iter().any(|&w| w > 0.0)
    }

    /// How much of it at a stack-to-pot ratio (in 64ths): with less than three pots behind there is less to win from an opponent whose
    /// answers do not fit the hand (4-bet pots, at 1.5 to 2.3, showed 0.6 of the others')
    pub fn crowded_at(&self, spr: f32) -> i32 {
        if self.crowded() { (64.0 * (spr / 3.0).min(1.0)).round() as i32 } else { 0 }
    }

    /// The measured line most like this one: the same aggressor and number of raises first, then the seats and the depth.
    pub fn nearest(&self, oop: usize, ip: usize, level: u8, bet: f32, kind: u8, spr: f32) -> Option<&LineValues> {
        let k = |s: f32| 1.0 - (-s / 3.5f32).exp();
        // the blinds are far from the other seats: they defend much wider
        let seat = |a: usize, b: usize| 0.5 * a.abs_diff(b) as f32 + if (a < 2) != (b < 2) { 2.5 } else { 0.0 };
        let far = |l: &LineValues| {
            6.0 * (l.kind != kind) as u8 as f32 + 4.0 * l.level.abs_diff(level) as f32 + seat(l.oop, oop) + seat(l.ip, ip) + 4.0 * (k(l.spr) - k(spr)).abs() + 0.05 * (l.bet - bet).abs()
        };
        self.lines.iter().min_by(|a, b| far(a).total_cmp(&far(b)))
    }

    /// Text form (tabs between): `# ...` comments, `own x`, `alike part x`, `line id oop ip level bet kind spr` per line, then `id class oop ip`
    /// per class.
    pub fn from_text(text: &str) -> Result<LineTable, String> {
        let mut t = LineTable::default();
        for l in text.lines().filter(|l| !l.trim().is_empty()) {
            if let Some(c) = l.strip_prefix('#') {
                t.note.push_str(c.trim());
                t.note.push('\n');
                continue;
            }
            let f: Vec<&str> = l.split('\t').collect();
            let bad = || format!("bad line: {}", l);
            let n = |i: usize| f.get(i).and_then(|x| x.parse::<f32>().ok()).filter(|x| x.is_finite()).ok_or_else(bad);
            if f[0] == "own" {
                t.own = n(1)?;
                continue;
            }
            if f[0] == "alike" {
                let part = PARTS.iter().position(|p| f.get(1) == Some(p)).ok_or_else(bad)?;
                t.alike[part] = n(2)?;
                continue;
            }
            if f[0] == "line" {
                t.lines.push(LineValues {
                    id: f.get(1).ok_or_else(bad)?.to_string(),
                    oop: n(2)? as usize,
                    ip: n(3)? as usize,
                    level: n(4)? as u8,
                    bet: n(5)?,
                    kind: n(6)? as u8,
                    spr: n(7)?,
                    bonus: [vec![f32::NAN; 169], vec![f32::NAN; 169]],
                });
                continue;
            }
            let line = t.lines.iter_mut().find(|x| x.id == f[0]).ok_or_else(bad)?;
            let c: usize = f.get(1).and_then(|x| x.parse().ok()).filter(|&c| c < 169).ok_or_else(bad)?;
            for r in 0..2 {
                line.bonus[r][c] = f.get(2 + r).and_then(|x| x.parse().ok()).filter(|v: &f32| v.is_finite()).ok_or_else(bad)?;
            }
        }
        match t.lines.iter().find(|l| l.bonus.iter().flatten().any(|v| v.is_nan())) {
            Some(l) => Err(format!("{}: not every class has a value", l.id)),
            None if t.lines.is_empty() => Err("no line".into()),
            None => Ok(t),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cards(s: &str) -> Vec<u8> {
        s.as_bytes().chunks(2).map(|c| (b"23456789TJQKA".iter().position(|&x| x == c[0]).unwrap() * 4 + b"cdhs".iter().position(|&x| x == c[1]).unwrap()) as u8).collect()
    }

    /// the parts of a hand, by name
    fn of(hand: &str, board: &str) -> Vec<&'static str> {
        let h = cards(hand);
        parts((h[0].min(h[1]), h[0].max(h[1])), &cards(board)).iter().zip(PARTS).filter(|(&m, _)| m).map(|(_, n)| n).collect()
    }

    /// what a hand is on the flop, as a player would say it: at most one of the made hands, and what it can still become
    #[test]
    fn a_hand_plays_the_parts_a_player_would_name() {
        for (hand, board, want) in [
            // made hands: straight, flush, full house, set, trips
            ("9h8d", "Th7c6s", &["nuts"][..]),
            ("5h4c", "Ad3s2c", &["nuts"]),
            ("Kh2h", "9h7h4h", &["nuts"]),
            ("7h7d", "7cKsKd", &["nuts"]),
            ("7h7d", "7cKs2d", &["set"]),
            ("Kh5h", "KsKd2c", &["set"]),
            ("Kh7h", "Ks7d2c", &["two_pair"]),
            // one pair: over the board, the top one with a good or a weak kicker, the second, a weaker one
            ("AsAh", "Kd7s2c", &["overpair"]),
            ("KhQd", "Ks7d2c", &["top_good"]),
            ("Kh9d", "Ks7d2c", &["top_weak"]),
            ("AhJd", "As7d2c", &["top_good"]),
            ("Ah9d", "As7d2c", &["top_weak"]),
            ("7h6d", "Ks7d2c", &["second"]),
            ("TsTd", "Kh7d2c", &["second"]),
            ("5s5d", "Kh7d2c", &["weak_pair"]),
            ("Ah2d", "Ks7d2c", &["weak_pair"]),
            // a pair on the board alone is not the hand's
            ("AhQd", "7s7d2c", &["ace_high", "two_over"]),
            ("KhQd", "7s5d2c", &["two_over"]),
            ("9h4d", "KsQd7c", &["nothing"]),
            // draws: to a flush (with its best card or not), to a straight with two ranks or one, and those that need two cards
            ("AhKh", "9h5h2c", &["ace_high", "two_over", "flush_draw", "nut_draw"]),
            ("8h7h", "KhQh2c", &["flush_draw", "nothing"]),
            ("QhJh", "AhKh2c", &["flush_draw", "nut_draw", "gutshot", "nothing"]),
            ("9d8d", "Th7c2s", &["open_ended", "nothing"]),
            ("9d8d", "Qh6d5s", &["back_flush", "gutshot", "nothing"]),
            ("9d8d", "Kh7c2s", &["back_straight", "nothing"]),
            ("JhTd", "Ks7c2s", &["back_straight", "nothing"]),
        ] {
            assert_eq!(of(hand, board), want, "{} on {}", hand, board);
        }
    }

    /// the flops up to suits stand for all flops, each for the flops it is by a change of suits (4 for one suit, 12 for two or a pair, 24 ...)
    #[test]
    fn flops_up_to_suits_stand_for_all_of_them() {
        let flops = flops_up_to_suits();
        assert_eq!((flops.len(), flops.iter().map(|f| f.1).sum::<u32>()), (1755, 22100));
        let times = |s: &str| {
            let mut f = cards(s);
            f.sort_unstable();
            flops.iter().find(|x| x.0[..] == f[..]).map(|x| x.1)
        };
        assert_eq!([times("2c5c9c"), times("2c5c9d"), times("2c5d9h"), times("2c2d9c"), times("2c2d9h"), times("2c2d2h")], [Some(4), Some(12), Some(24), Some(12), Some(12), Some(4)]);
        assert_eq!(times("2h5h9h"), None, "the same as 2c5c9c");
    }

    /// two classes are alike as often as they play the same part on the same flop: for sets it can be counted by hand
    #[test]
    fn classes_are_alike_when_they_play_the_same_part_on_the_same_flop() {
        let mut only_sets = [0f32; 17];
        only_sets[1] = 2.0;
        let k = alike(&only_sets);
        let at = |a: &str, b: &str| {
            let n = |s: &str| (0..169).find(|&c| class_name(c) == s).unwrap();
            k[n(a) * 169 + n(b)]
        };
        let mean = mean_parts();
        let set = |s: &str| mean[(0..169).find(|&c| class_name(c) == s).unwrap()][1];
        // a pocket pair flops a set in 10.8% of the flops (without the full houses and four of a kind)
        assert!((set("77") - 0.1078).abs() < 0.0005, "{}", set("77"));
        // the combos of 77 that are left have a set on every flop of one seven and two other ranks, those of 88 too if one of these is an eight
        assert!((at("77", "77") - 2.0 * (4 * 66 * 16) as f32 / 22100.0).abs() < 1e-5, "{}", at("77", "77"));
        assert!((at("77", "88") - 2.0 * (4 * 4 * 44) as f32 / 22100.0).abs() < 1e-5, "{}", at("77", "88"));
        assert!((at("77", "88") - at("88", "77")).abs() < 1e-6);
        assert!(alike(&[0.0; 17]).iter().all(|&x| x == 0.0));
    }

    /// a table of measured lines in its text form (`id`, then `oop ip level bet kind spr`), class `c` worth `0.002 c` more than its
    /// equity in position and `0.001 c` less out of position
    fn line_text(lines: &[(&str, &str)]) -> String {
        let mut s = String::from("# measured\n# for a test\nown\t0.03\nalike\tset\t2.5\n\n");
        for (id, about) in lines {
            s.push_str(&format!("line\t{}\t{}\n", id, about.replace(' ', "\t")));
            (0..169).for_each(|c| s.push_str(&format!("{}\t{}\t{:.3}\t{:.3}\n", id, c, -0.001 * c as f32, 0.002 * c as f32)));
        }
        s
    }

    #[test]
    fn a_table_of_measured_lines_is_read_whole_or_not_at_all() {
        let text = line_text(&[("srp-btn-bb", "0 2 1 2.5 1 17.7273"), ("limp-sb-bb", "1 0 0 1 2 49.5")]);
        let t = LineTable::from_text(&text).unwrap();
        assert_eq!((t.own, t.alike[1], t.note.as_str(), t.lines.len()), (0.03, 2.5, "measured\nfor a test\n", 2));
        let l = &t.lines[1];
        assert_eq!((l.id.as_str(), l.oop, l.ip, l.level, l.bet, l.kind, l.spr), ("limp-sb-bb", 1, 0, 0, 1.0, 2, 49.5));
        assert_eq!((l.bonus[0][100], l.bonus[1][100]), (-0.1, 0.2));

        for (what, bad) in [
            ("a class without values", text.replace("limp-sb-bb\t168\t-0.168\t0.336\n", "")),
            ("a value that is no number", text.replace("\t168\t-0.168\t", "\t168\tNaN\t")),
            ("a class there is not", text.replace("limp-sb-bb\t168\t", "limp-sb-bb\t169\t")),
            ("values of a line that was not named", text.replace("line\tlimp-sb-bb", "line\tlimp")),
            ("half a line", text.replace("\t2\t49.5", "")),
            ("a part there is not", text.replace("alike\tset", "alike\tsets")),
            ("no line at all", "# nothing\n".to_string()),
        ] {
            assert!(LineTable::from_text(&bad).is_err(), "{} was read", what);
        }
    }

    /// a pot no line was measured for takes the line most like it: who raised last counts most, then how often it was raised, then
    /// the seats (the blinds are unlike the others), the depth and the size of the bet
    #[test]
    fn a_pot_without_its_own_line_takes_the_most_similar_one() {
        let t = LineTable::from_text(&line_text(&[
            ("srp-utg-bb", "0 5 1 2.5 1 17.7"),
            ("srp-btn-bb", "0 2 1 2.5 1 17.7"),
            ("srp-btn-bb-20bb", "0 2 1 2.5 1 3.2"),
            ("srp-co-btn", "3 2 1 2.5 0 15"),
            ("limp-sb-bb", "1 0 0 1 2 49.5"),
            ("3bp-btn-bb", "0 2 2 11 0 3.96"),
            ("3bp-co-btn", "3 2 2 7.5 1 5.6"),
            ("4bp-btn-bb", "0 2 3 25.5 1 1.45"),
        ]))
        .unwrap();
        let like = |oop, ip, level, bet, kind, spr| t.nearest(oop, ip, level, bet, kind, spr).unwrap().id.as_str();
        assert_eq!(like(0, 2, 1, 2.5, 1, 17.7), "srp-btn-bb", "its own line");
        assert_eq!(like(0, 3, 1, 2.5, 1, 17.7), "srp-btn-bb", "CO against BB: one seat from BTN, two from UTG");
        assert_eq!(like(0, 7, 1, 2.5, 1, 17.7), "srp-utg-bb", "the first seat of nine");
        assert_eq!(like(0, 3, 1, 2.5, 1, 4.0), "srp-btn-bb-20bb", "a short stack");
        assert_eq!(like(5, 2, 1, 2.5, 0, 15.0), "srp-co-btn", "UTG opens and BTN calls");
        assert_eq!(like(1, 3, 2, 11.0, 0, 3.9), "3bp-btn-bb", "SB 3-bets CO: a raiser out of position");
        assert_eq!(like(5, 4, 2, 7.5, 1, 5.6), "3bp-co-btn", "HJ 3-bets UTG");
        assert_eq!(like(1, 0, 1, 4.0, 1, 12.0), "srp-btn-bb", "BB raises a limp: raised once, by the player in position");
        assert_eq!(like(1, 2, 3, 25.5, 1, 1.5), "4bp-btn-bb", "BTN 4-bets SB");
        assert_eq!(like(0, 1, 0, 1.0, 2, 49.5), "limp-sb-bb", "nobody raised");
        assert!(LineTable::default().nearest(0, 2, 1, 2.5, 1, 17.7).is_none());
    }
}
