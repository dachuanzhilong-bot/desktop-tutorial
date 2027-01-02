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

/// By class: how often it plays each part, over all flops (counted once)
pub fn mean_parts() -> &'static [[f64; 17]] {
    static MEAN: std::sync::OnceLock<Vec<[f64; 17]>> = std::sync::OnceLock::new();
    MEAN.get_or_init(|| {
        let mut sum = vec![([0f64; 17], 0f64); NUM_CLASSES];
        for (flop, times) in flops_up_to_suits() {
            for ((n, all), (sum, of)) in class_parts(&flop).iter().zip(&mut sum) {
                *of += (times as f32 * all) as f64;
                sum.iter_mut().zip(n).for_each(|(s, &n)| *s += (times as f32 * n) as f64);
            }
        }
        sum.into_iter().map(|(s, of)| s.map(|s| s / of)).collect()
    })
}

/// `K` of `engine::Added` (`169 * 169`): how often two classes play the same part on a flop, every part times its weight, over all flops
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

/// `n` flops that stand for all 22,100, each for the same share of them: every so many in the order of their texture (no pair with one, two and
/// three suits, then the pairs) and ranks, from a place that `seed` draws
pub fn sample_flops(n: usize, seed: u64) -> Vec<[u8; 3]> {
    let mut flops = flops_up_to_suits();
    flops.sort_by_key(|(f, _)| {
        let mut r = f.map(|c| c >> 2);
        r.sort_unstable_by(|a, b| b.cmp(a));
        let suits = f.iter().fold(0u8, |m, &c| m | 1 << (c & 3)).count_ones();
        let pair = r[0] == r[1] || r[1] == r[2];
        (pair, if pair { 0 } else { suits }, r, suits, *f)
    });
    let step = 22100.0 / n as f64;
    let from = crate::rng::Rng::new(seed).unit();
    let mut out = Vec::new();
    let mut passed = 0.0;
    for (flop, times) in flops {
        passed += times as f64;
        while out.len() < n && (out.len() as f64 + from) * step < passed {
            out.push(flop);
        }
    }
    out
}

/// A pre-flop line that ends with two or three players and a flop
#[derive(Clone, Debug, PartialEq)]
pub struct AtTheFlop {
    /// the lines that end with the last action of each player (position keys), the first to act after the flop first
    pub keys: Vec<String>,
    pub pot: f32,
    pub stack: f32,
    /// of all players together
    pub ante: f32,
    /// as in `LineValues`
    pub seats: Vec<usize>,
    pub level: u8,
    pub bet: f32,
    pub kind: u8,
    /// if the line ends with a call: which of the players makes it, and what it costs
    pub call: Option<(usize, f32)>,
}

/// The flop a whole line leads to (a position key with everybody's actions, "F-F-F-R2.5-F-C"); None if somebody still has to act, or if it is
/// not two or three players with chips behind who see it
pub fn at_the_flop(line: &str, seats: usize, stack: f32, ante: f32) -> Option<AtTheFlop> {
    let mut paid = vec![0f32; seats];
    (paid[seats - 2], paid[seats - 1]) = (0.5, 1.0);
    let (mut bet, mut level, mut raiser) = (1f32, 0u8, None);
    let mut keys: Vec<Option<String>> = vec![None; seats];
    let mut folded = vec![false; seats];
    let mut to_act: std::collections::VecDeque<usize> = (0..seats).collect();
    let mut so_far = String::new();
    let mut call = None;
    for token in line.split('-') {
        let p = to_act.pop_front()?;
        call = (token == "C").then(|| (p, bet - paid[p]));
        so_far.push_str(if so_far.is_empty() { "" } else { "-" });
        so_far.push_str(token);
        keys[p] = Some(so_far.clone());
        match token {
            "F" => folded[p] = true,
            "C" | "X" => paid[p] = bet,
            _ => {
                bet = token.get(1..)?.parse().ok()?;
                paid[p] = bet;
                level += 1;
                raiser = Some(p);
                to_act = (1..seats).map(|j| (p + j) % seats).filter(|&q| !folded[q]).collect();
            }
        }
    }
    // the first to act after the flop is the small blind; heads-up it is the big blind
    let place = |p: usize| if seats == 2 { 1 - p } else { (p + 2) % seats };
    let mut live: Vec<usize> = (0..seats).filter(|&p| !folded[p]).collect();
    live.sort_by_key(|&p| place(p));
    let which = |p: usize| live.iter().position(|&q| q == p);
    ((2..=3).contains(&live.len()) && to_act.is_empty() && stack > bet).then(|| AtTheFlop {
        keys: live.iter().map(|&p| keys[p].clone().unwrap()).collect(),
        pot: paid.iter().sum::<f32>() + ante,
        stack: stack - bet,
        ante,
        seats: live.iter().map(|&p| seats - 1 - p).collect(),
        level,
        bet,
        kind: raiser.and_then(which).unwrap_or(live.len()) as u8,
        call: call.and_then(|(p, price)| Some((which(p)?, price))),
    })
}

/// The table a solution is for
#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    pub seats: usize,
    pub stack: f32,
    /// of all players together
    pub ante: f32,
}

impl Table {
    /// The list of the lines that are measured there (`read_lines`)
    pub fn list(&self) -> String {
        format!("data/lines-{}max{}.tsv", self.seats, if self.ante > 0.0 { "-ante" } else { "" })
    }

    /// A line of the list, told apart from the same one at another table
    pub fn name(&self, id: &str) -> String {
        format!("{}@{}{}", id, self.stack, if self.ante > 0.0 { format!("a{}", self.ante) } else { String::new() })
    }
}

/// A list of lines (`data/lines-6max.tsv`): `id  line` (tabs between), `#` for comments.  One list serves every depth: a line that needs more chips
/// than the stack has is left out
pub fn read_lines(text: &str, &Table { seats, stack, ante }: &Table) -> Result<Vec<(String, AtTheFlop)>, String> {
    let rows = text.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#'));
    rows.map(|l| {
        let (id, line) = l.split_once('\t').ok_or(format!("bad line: {}", l))?;
        at_the_flop(line.trim(), seats, f32::INFINITY, ante).ok_or(format!("{}: {} does not end with two or three players and a flop", id, line))?;
        Ok(at_the_flop(line.trim(), seats, stack, ante).map(|at| (id.to_string(), at)))
    })
    .filter_map(|l| l.transpose())
    .collect()
}

/// What the flop is worth to every hand class on one pre-flop line (REFACTOR_PLAN 6-11), measured on flops solved with the line's ranges: the
/// share of the pot that a hand gets above its equity (with three players: above a third of its equities against the two others), less what the
/// hands of the others get above theirs (with three players: the mean of the two).  It may be more than the pot (a set wins bets that come later)
/// or less than 0.  What the hands of a range take from each other (`engine::Added`) is left out of it and comes from the range that is being solved.
#[derive(Clone, Debug)]
pub struct LineValues {
    pub id: String,
    /// the seats of the players, counted from the back of the table (0 = the big blind, 1 = the small blind, 2 = the button, ...), the first to act
    /// after the flop first
    pub seats: Vec<usize>,
    /// the number of raises (0 = a limped pot) and the bet everybody has called, in bb
    pub level: u8,
    pub bet: f32,
    /// which of the players raised last; their number, if nobody did
    pub kind: u8,
    pub spr: f32,
    /// the antes of all players together, in bb
    pub ante: f32,
    /// by player and class
    pub bonus: Vec<Vec<f32>>,
}

/// How much of what the hands of a range take from each other there is in a pot (0 to 1).  With less than three pots behind there is less to win from
/// an opponent whose answers do not fit the hand (4-bet pots, at 1.5 to 2.3, showed 0.6 of the others').  The same with three players: some hands of a
/// range made rare on the same 24 flops, those that were left gained 1.2 to 1.4 times as much of the pot as with two
pub fn crowd(spr: f32) -> f32 {
    (spr / 3.0).min(1.0)
}

/// How much of what it is worth above its equity a hand still has with `spr` pots behind (1 = with endless chips): with nothing behind, a pot is
/// shared by the equity alone.  From the 27 lines that were measured at 40bb and at 100bb: each gives the gap between the players at the other depth
/// within 0.9% of the pot (root mean square; 3.1% with the hand-made model's `Realization::k`, which takes too much away from the 3-bet pots)
pub fn depth(spr: f32) -> f32 {
    spr / (spr + 1.0 / 3.0)
}

/// The lines that were measured; a line that was not takes the values of the ones like it (`like`).
#[derive(Clone, Debug, Default)]
pub struct LineTable {
    pub lines: Vec<LineValues>,
    /// what a hand of a range loses to itself (`engine::Added::own`) and to the hands that play the same part on a flop (by part), with a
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

    /// `crowd`, if there is anything to take
    pub fn crowded_at(&self, spr: f32) -> f32 {
        if self.crowded() { crowd(spr) } else { 0.0 }
    }

    /// The measured lines that a pot takes its values from, and the part of each (they add up to 1): its own line alone, if it was measured;
    /// otherwise the ones like it, with as many players, the more the more they are like it.  The same aggressor and number of raises count most,
    /// then the seats, the depth and the antes.
    pub fn like(&self, seats: &[usize], level: u8, bet: f32, kind: u8, spr: f32, ante: f32) -> Vec<(usize, f32)> {
        // (how unlike the ranges and the play of two depths are; `depth` is how the values change)
        let k = |s: f32| 1.0 - (-s / 3.5f32).exp();
        // the blinds are far from the other seats: they defend much wider
        let seat = |a: usize, b: usize| 0.5 * a.abs_diff(b) as f32 + if (a < 2) != (b < 2) { 2.5 } else { 0.0 };
        let far = |l: &LineValues| {
            let seats: f32 = l.seats.iter().zip(seats).map(|(&a, &b)| seat(a, b)).sum();
            let antes = ((l.ante > 0.0) != (ante > 0.0)) as u8 as f32;
            6.0 * (l.kind != kind) as u8 as f32 + 4.0 * l.level.abs_diff(level) as f32 + seats + 4.0 * (k(l.spr) - k(spr)).abs() + antes + 0.05 * (l.bet - bet).abs()
        };
        let of: Vec<(usize, f32)> = self.lines.iter().enumerate().filter(|(_, l)| l.seats.len() == seats.len()).map(|(i, l)| (i, far(l))).collect();
        let near = of.iter().map(|x| x.1).fold(f32::INFINITY, f32::min);
        // (the nearer the nearest one is, the sooner the others stop to count)
        let reach = near.clamp(1e-4, 0.5);
        let mut like: Vec<(usize, f32)> = of.iter().map(|&(i, far)| (i, ((near - far) / reach).exp())).filter(|x| x.1 > 0.05).collect();
        let all: f32 = like.iter().map(|x| x.1).sum();
        like.iter_mut().for_each(|x| x.1 /= all);
        like
    }

    /// The text that `from_text` reads
    pub fn to_text(&self) -> String {
        let mut s: String = self.note.lines().map(|l| format!("# {}\n", l)).collect();
        s.push_str(&format!("own\t{:.5}\n", self.own));
        PARTS.iter().zip(self.alike).filter(|(_, w)| *w > 0.0).for_each(|(p, w)| s.push_str(&format!("alike\t{}\t{:.4}\n", p, w)));
        for l in &self.lines {
            let seats = l.seats.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(",");
            let ante = if l.ante > 0.0 { format!("\t{}", l.ante) } else { String::new() };
            s.push_str(&format!("line\t{}\t{}\t{}\t{}\t{}\t{:.4}{}\n", l.id, seats, l.level, l.bet, l.kind, l.spr, ante));
            (0..NUM_CLASSES).for_each(|c| s.push_str(&format!("{}\t{}{}\n", l.id, c, l.bonus.iter().map(|b| format!("\t{:.5}", b[c])).collect::<String>())));
        }
        s
    }

    /// Text form (tabs between): `# ...` comments, `own x`, `alike part x`, `line id seats level bet kind spr` per line (`seats`: "0,2"; then the
    /// `ante`, if there is one), then `id class` and the value for each player per class.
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
                let seats: Vec<usize> = f.get(2).ok_or_else(bad)?.split(',').map(|p| p.parse()).collect::<Result<_, _>>().map_err(|_| bad())?;
                if !(2..=3).contains(&seats.len()) {
                    return Err(bad());
                }
                let bonus = vec![vec![f32::NAN; 169]; seats.len()];
                let ante = if f.len() > 7 { n(7)? } else { 0.0 };
                t.lines.push(LineValues { id: f[1].to_string(), seats, level: n(3)? as u8, bet: n(4)?, kind: n(5)? as u8, spr: n(6)?, ante, bonus });
                continue;
            }
            let line = t.lines.iter_mut().find(|x| x.id == f[0]).ok_or_else(bad)?;
            let c: usize = f.get(1).and_then(|x| x.parse().ok()).filter(|&c| c < 169).ok_or_else(bad)?;
            for (r, bonus) in line.bonus.iter_mut().enumerate() {
                bonus[c] = n(2 + r)?;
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

    /// a sample has every texture as often as there are flops of it
    #[test]
    fn a_sample_of_flops_stands_for_all_of_them() {
        let all = flops_up_to_suits();
        for (n, seed) in [(12, 1), (12, 2), (100, 3)] {
            let some = sample_flops(n, seed);
            assert_eq!(some.len(), n);
            assert_eq!(some, sample_flops(n, seed), "the same seed, the same flops");
            assert!(some.iter().all(|f| all.iter().any(|(g, _)| f == g)));
            type Has = fn(&[u8; 3]) -> bool;
            let kinds: [(&str, Has); 3] = [
                ("two suits", |f| f.iter().fold(0u8, |m, &c| m | 1 << (c & 3)).count_ones() == 2),
                ("an ace", |f| f.iter().any(|c| c >> 2 == 12)),
                ("a pair", |f| f[0] >> 2 == f[1] >> 2 || f[1] >> 2 == f[2] >> 2),
            ];
            for (what, of) in kinds {
                let want = all.iter().filter(|(f, _)| of(f)).map(|x| x.1).sum::<u32>() as f64 / 22100.0 * n as f64;
                let got = some.iter().filter(|f| of(f)).count() as f64;
                assert!((got - want).abs() < 2.0, "{} of {} flops have {}, {:.1} would be even", got, n, what, want);
            }
        }
        assert_ne!(sample_flops(12, 1), sample_flops(12, 2));
    }

    /// who meets on the flop, with what, and where in the line each of them took the last action
    #[test]
    fn a_line_leads_to_a_flop() {
        let at = |line: &str, seats: usize| at_the_flop(line, seats, 100.0, 0.0);
        let open = at("F-F-F-R2.5-F-C", 6).unwrap();
        assert_eq!(open.keys, ["F-F-F-R2.5-F-C", "F-F-F-R2.5"], "the big blind calls, the button is in position");
        assert_eq!((open.pot, open.stack, &open.seats[..], open.level, open.bet, open.kind), (5.5, 97.5, &[0, 2][..], 1, 2.5, 1));
        let three_bet = at("F-F-R2.5-R7.5-F-F-C", 6).unwrap();
        assert_eq!(three_bet.keys, ["F-F-R2.5-R7.5-F-F-C", "F-F-R2.5-R7.5"], "CO calls a 3-bet out of position");
        assert_eq!((three_bet.pot, three_bet.stack, &three_bet.seats[..], three_bet.level, three_bet.bet, three_bet.kind), (16.5, 92.5, &[3, 2][..], 2, 7.5, 1));
        let limp = at("F-F-F-F-C-X", 6).unwrap();
        assert_eq!(limp.keys, ["F-F-F-F-C", "F-F-F-F-C-X"]);
        assert_eq!((limp.pot, limp.stack, &limp.seats[..], limp.level, limp.bet, limp.kind), (2.0, 99.0, &[1, 0][..], 0, 1.0, 2));
        let two = at("R2.5-C", 2).unwrap();
        assert_eq!((two.keys, two.seats, two.kind), (vec!["R2.5-C".to_string(), "R2.5".to_string()], vec![0, 1], 1), "heads-up the small blind has the button");
        // the big blind has 1 of 2.5 in, CO 2.5 of 7.5; nobody calls at the end of a limped pot, nor with somebody behind
        assert_eq!([&open, &three_bet, &limp, &at("F-F-F-R2.5-C-F", 6).unwrap()].map(|x| x.call), [Some((0, 1.5)), Some((0, 5.0)), None, None]);
        assert_eq!(at("F-F-F-R2.5-F-R11-C", 6).unwrap().call, Some((1, 8.5)));
        // three players: CO opens, the button and the big blind call
        let three = at("F-F-R2.5-C-F-C", 6).unwrap();
        assert_eq!(three.keys, ["F-F-R2.5-C-F-C", "F-F-R2.5", "F-F-R2.5-C"], "the big blind, CO and the button in position");
        assert_eq!((three.pot, three.stack, &three.seats[..], three.level, three.bet, three.kind, three.call), (8.0, 97.5, &[0, 3, 2][..], 1, 2.5, 1, Some((0, 1.5))));
        assert_eq!(at("F-F-F-C-C-X", 6).map(|x| (x.seats, x.kind, x.call)), Some((vec![1, 0, 2], 3, None)), "nobody raised");
        assert_eq!(at_the_flop("F-F-F-R2-F-C", 6, 30.0, 1.0).map(|x| (x.pot, x.stack)), Some((5.5, 28.0)), "with antes");
        for (line, why) in [("F-F-F-R2.5-F", "the big blind has not acted"), ("F-F-R2.5-C-C-C", "four players"), ("F-F-F-R2.5-F-F", "nobody called"), ("F-F-F-F-A100-C", "nothing behind"), ("F-F-F-R2.5-F-C-X", "too long"), ("F-F-F-Rx-F-C", "no number")] {
            assert_eq!(at(line, 6), None, "{}: {}", line, why);
        }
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

    /// a table of measured lines in its text form (`id`, then `seats level bet kind spr`), class `c` worth `0.002 c` more than its
    /// equity in position and `0.001 c` less out of position (the same between them)
    fn line_text(lines: &[(&str, &str)]) -> String {
        let mut s = String::from("# measured\n# for a test\nown\t0.03\nalike\tset\t2.5\n\n");
        for (id, about) in lines {
            s.push_str(&format!("line\t{}\t{}\n", id, about.replace(' ', "\t")));
            let between = if about.split(' ').next().unwrap().matches(',').count() == 2 { "\t0.000" } else { "" };
            (0..169).for_each(|c| s.push_str(&format!("{}\t{}\t{:.3}{}\t{:.3}\n", id, c, -0.001 * c as f32, between, 0.002 * c as f32)));
        }
        s
    }

    #[test]
    fn a_table_of_measured_lines_is_read_whole_or_not_at_all() {
        let text = line_text(&[("srp-btn-bb", "0,2 1 2.5 1 17.7273"), ("limp-sb-bb", "1,0 0 1 2 49.5"), ("srp-co-btn-bb", "0,3,2 1 2.5 1 12.1875")]);
        let t = LineTable::from_text(&text).unwrap();
        assert_eq!((t.own, t.alike[1], t.note.as_str(), t.lines.len()), (0.03, 2.5, "measured\nfor a test\n", 3));
        let l = &t.lines[1];
        assert_eq!((l.id.as_str(), &l.seats[..], l.level, l.bet, l.kind, l.spr), ("limp-sb-bb", &[1, 0][..], 0, 1.0, 2, 49.5));
        assert_eq!((l.bonus.len(), l.bonus[0][100], l.bonus[1][100]), (2, -0.1, 0.2));
        assert_eq!((&t.lines[2].seats[..], t.lines[2].bonus.iter().map(|b| b[100]).collect::<Vec<_>>()), (&[0, 3, 2][..], vec![-0.1, 0.0, 0.2]));
        assert_eq!(LineTable::from_text(&t.to_text()).unwrap().to_text(), t.to_text(), "written and read again");
        assert_eq!(LineTable::from_text(&t.to_text()).unwrap().lines[1].bonus, l.bonus);

        for (what, bad) in [
            ("a class without values", text.replace("limp-sb-bb\t168\t-0.168\t0.336\n", "")),
            ("a value that is no number", text.replace("\t168\t-0.168\t", "\t168\tNaN\t")),
            ("a class there is not", text.replace("limp-sb-bb\t168\t", "limp-sb-bb\t169\t")),
            ("values of a line that was not named", text.replace("line\tlimp-sb-bb", "line\tlimp")),
            ("half a line", text.replace("\t2\t49.5", "")),
            ("a hand of one player only", text.replace("limp-sb-bb\t100\t-0.100\t0.200", "limp-sb-bb\t100\t-0.100")),
            ("four players", text.replace("\t0,3,2\t", "\t0,1,3,2\t")),
            ("a part there is not", text.replace("alike\tset", "alike\tsets")),
            ("no line at all", "# nothing\n".to_string()),
        ] {
            assert!(LineTable::from_text(&bad).is_err(), "{} was read", what);
        }
    }

    /// A pot no line was measured for takes the values of the lines like it, the more the more they are like it: who raised last counts most, then
    /// how often it was raised, then the seats (the blinds are unlike the others), the depth, the antes and the size of the bet
    #[test]
    fn a_pot_without_its_own_line_takes_the_ones_like_it() {
        let t = LineTable::from_text(&line_text(&[
            ("srp-utg-bb", "0,5 1 2.5 1 17.7"),
            ("srp-btn-bb", "0,2 1 2.5 1 17.7"),
            ("srp-btn-bb-20bb", "0,2 1 2.5 1 3.2"),
            ("srp-co-btn", "3,2 1 2.5 0 15"),
            ("limp-sb-bb", "1,0 0 1 2 49.5"),
            ("3bp-btn-bb", "0,2 2 11 0 3.96"),
            ("3bp-co-btn", "3,2 2 7.5 1 5.6"),
            ("4bp-btn-bb", "0,2 3 25.5 1 1.45"),
            ("srp-btn-sb-bb", "1,0,2 1 2.5 2 13"),
            ("srp-co-btn-bb", "0,3,2 1 2.5 1 12.2"),
        ]))
        .unwrap();
        let of = |t: &LineTable, seats: &[usize], level, bet, kind, spr, ante| -> Vec<(String, f32)> {
            let mut like: Vec<(String, f32)> = t.like(seats, level, bet, kind, spr, ante).into_iter().map(|(i, w)| (t.lines[i].id.clone(), w)).collect();
            assert!((like.iter().map(|l| l.1).sum::<f32>() - 1.0).abs() < 1e-5, "{:?}", like);
            like.sort_by(|a, b| b.1.total_cmp(&a.1));
            like
        };
        let most = |oop, ip, level, bet, kind, spr| of(&t, &[oop, ip], level, bet, kind, spr, 0.0).swap_remove(0).0;
        assert_eq!(most(0, 2, 1, 2.5, 1, 17.7), "srp-btn-bb", "its own line");
        assert_eq!(most(0, 3, 1, 2.5, 1, 17.7), "srp-btn-bb", "CO against BB: one seat from BTN, two from UTG");
        assert_eq!(most(0, 7, 1, 2.5, 1, 17.7), "srp-utg-bb", "the first seat of nine");
        assert_eq!(most(0, 3, 1, 2.5, 1, 4.0), "srp-btn-bb-20bb", "a short stack");
        assert_eq!(most(5, 2, 1, 2.5, 0, 15.0), "srp-co-btn", "UTG opens and BTN calls");
        assert_eq!(most(1, 3, 2, 11.0, 0, 3.9), "3bp-btn-bb", "SB 3-bets CO: a raiser out of position");
        assert_eq!(most(5, 4, 2, 7.5, 1, 5.6), "3bp-co-btn", "HJ 3-bets UTG");
        assert_eq!(most(1, 0, 1, 4.0, 1, 12.0), "srp-btn-bb", "BB raises a limp: raised once, by the player in position");
        assert_eq!(most(1, 2, 3, 25.5, 1, 1.5), "4bp-btn-bb", "BTN 4-bets SB");
        assert_eq!(most(0, 1, 0, 1.0, 2, 49.5), "limp-sb-bb", "nobody raised");
        let most = |seats: [usize; 3], kind| of(&t, &seats, 1, 2.5, kind, 12.0, 0.0).swap_remove(0).0;
        assert_eq!(most([0, 5, 2], 1), "srp-co-btn-bb", "three players, the raiser between the others");
        assert_eq!(most([1, 0, 5], 2), "srp-btn-sb-bb", "UTG opens and both blinds call");

        // a line that was measured is taken alone; between two lines both count, the nearer one more, and nothing that is unlike them
        assert_eq!(of(&t, &[0, 2], 1, 2.5, 1, 17.7, 0.0), [("srp-btn-bb".to_string(), 1.0)]);
        let co = of(&t, &[0, 3], 1, 2.5, 1, 17.7, 0.0);
        assert_eq!(co.iter().map(|l| l.0.as_str()).collect::<Vec<_>>(), ["srp-btn-bb", "srp-utg-bb"]);
        assert!(co[0].1 > 0.65 && co[1].1 > 0.15, "{:?}", co);
        // (also between two depths)
        let deep = |spr| of(&t, &[0, 2], 1, 2.5, 1, spr, 0.0).iter().find(|l| l.0 == "srp-btn-bb").map_or(0.0, |l| l.1);
        assert!(deep(10.0) > 0.9 && deep(4.0) < 0.1 && deep(7.0) > deep(5.0), "{} {} {} {}", deep(10.0), deep(7.0), deep(5.0), deep(4.0));
        // with antes the ranges are wider: the next seat with antes says more than the same seat without
        let antes = LineTable::from_text(&line_text(&[("btn", "0,2 1 2 1 6.9"), ("btn with antes", "0,2 1 2 1 6.9 1"), ("co", "0,3 1 2 1 6.9"), ("utg with antes", "0,5 1 2 1 6.9 1")])).unwrap();
        assert_eq!(of(&antes, &[0, 3], 1, 2.0, 1, 6.9, 1.0)[0].0, "btn with antes");
        assert_eq!(of(&antes, &[0, 3], 1, 2.0, 1, 6.9, 0.0), [("co".to_string(), 1.0)]);
        assert!(LineTable::default().like(&[0, 2], 1, 2.5, 1, 17.7, 0.0).is_empty());
    }

    /// Every list in `data/` reads at its table, and the same line of two tables has two names
    #[test]
    fn a_table_has_its_list_and_names_its_lines() {
        let table = |seats, stack, ante| Table { seats, stack, ante };
        assert_eq!(table(6, 40.0, 0.0).name("srp-btn-bb"), "srp-btn-bb@40");
        assert_eq!(table(9, 40.0, 1.0).name("srp-btn-bb"), "srp-btn-bb@40a1");
        assert_eq!(table(9, 40.0, 1.0).list(), "data/lines-9max-ante.tsv");
        for (seats, bet_3, bet_4) in [(6, "3bp-btn-bb", "4bp-btn-bb"), (2, "3bp", "4bp")] {
            for stack in [20.0, 100.0] {
                let t = table(seats, stack, 0.0);
                let lines = read_lines(&std::fs::read_to_string(t.list()).unwrap(), &t).unwrap();
                assert!(lines.iter().all(|(_, at)| at.pot > 1.5 && at.stack > 0.0), "{:?}", t);
                let ids: std::collections::BTreeSet<&str> = lines.iter().map(|l| l.0.as_str()).collect();
                assert_eq!(ids.len(), lines.len(), "{:?}: every line has an id of its own", t);
                assert!(ids.contains(bet_3) && ids.contains(bet_4) == (stack > 25.5), "{:?}: a 3-bet to 11 leaves chips to play with, a 4-bet to 25.5 needs 100bb", t);
            }
        }
        assert!(read_lines("4bp\tR2.5-R9-R20.5", &table(2, 20.0, 0.0)).is_err(), "somebody still has to act");
    }
}
