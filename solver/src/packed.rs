//! Flop files made small without changing a number (REFACTOR_PLAN 6-4; the bytes are in `docs/03`, `TSPK`; how it was
//! chosen and what each idea is worth in `docs/14` §28).
//!
//! `pack` takes a flop's `TSP1` v3 file, `unpack` gives the same bytes back.  Both go through the file in its own order
//! and guess every value from the values before it; only how far off the guess is gets written (`symbols`).  It is one
//! walk for both (`Walk`): the packer holds the whole file and takes the values from it, the unpacker puts them into an
//! empty one.
//!
//! What a value is guessed from:
//! * **The turn card before.**  A place in the betting (`Line`) looks much the same under every turn card that puts as
//!   many cards of each suit on the board (`Kinds::picture`), most of all under one of the same rank.  A card that is the
//!   mirror image of an earlier one (REFACTOR_PLAN 6-1) is said in one symbol.
//! * **Hands of a kind** (`Kinds`): the same two ranks, with as many cards of their suits on the board.  They are nearly
//!   the same, and the same to the last bit where the suits are alike.
//! * **The way to the node**: a hand comes with its weight at the player's last decision times what it did there; a fold
//!   loses the best value and what is in the pot already; a hand plays the actions that lose little.
//! * **The ranges at the river** are products of the same frequencies in 16 bits.  What the first of them tell about a
//!   frequency beyond its 8 bits (`Decision::exact`, `Deal::share`) is used for the others.
//!
//! The guesses take whole numbers and plain float arithmetic, which gives the same bits on every machine and in
//! WebAssembly.  The packed file holds a check sum of the `TSP1` file: damage, or a change of this code that is not the
//! same for both sides, is an error and never other numbers.
use crate::postflop::{ct, NC};
use crate::symbols::{Coder, Reader, Writer, NOTHING};
use std::mem::take;
use std::ops::Range;

const NAME: &[u8; 5] = b"TSPK\x01";
/// where the nodes of a flop's `TSP1` v3 file begin
const NODES: usize = 19;
/// a flop file has 1 to 10 MB: a longer one is not believed
const LONGEST: usize = 1 << 26;

const SHORT: &str = "the file is cut short";

/// The packed form of a flop's `TSP1` v3 file.  An error for a file that would not come back as it is: one that the
/// solver does not write.
pub fn pack(v3: &[u8]) -> Result<Vec<u8>, &'static str> {
    if v3.len() < NODES || v3[..6] != *b"TSP1\x03\x03" {
        return Err("not a flop's TSP1 v3 file");
    }
    let mut out = NAME.to_vec();
    out.extend((v3.len() as u32).to_le_bytes());
    out.extend(check_sum(v3).to_le_bytes());
    out.extend(&v3[4..NODES]);
    out.extend(Walk::go(Writer::new(context::ALL), &mut v3.to_vec())?.finish());
    if unpack(&out)? != v3 {
        return Err("the file does not come back as it is");
    }
    Ok(out)
}

/// The `TSP1` file of a packed one, byte for byte.
pub fn unpack(packed: &[u8]) -> Result<Vec<u8>, &'static str> {
    let (head, symbols) = packed.split_at_checked(13 + NODES - 4).ok_or(SHORT)?;
    if head[..5] != *NAME {
        return Err("not a packed flop file");
    }
    let length = u32_at(head, 5) as usize;
    if !(NODES..LONGEST).contains(&length) {
        return Err("a length that no flop file has");
    }
    let mut file = vec![0; length];
    file[..4].copy_from_slice(b"TSP1");
    file[4..NODES].copy_from_slice(&head[13..]);
    Walk::go(Reader::new(context::ALL, symbols)?, &mut file)?;
    if check_sum(&file) != u32_at(head, 9) {
        return Err("the file is damaged");
    }
    Ok(file)
}

/// FNV-1a over 64 bits at a time
fn check_sum(bytes: &[u8]) -> u32 {
    let step = |h: u64, w: u64| (h ^ w).wrapping_mul(0x0000_0100_0000_01b3);
    let words = bytes.chunks_exact(8);
    let rest = words.remainder();
    let h = words.fold(0xcbf2_9ce4_8422_2325, |h, w| step(h, u64::from_le_bytes(w.try_into().expect("eight bytes"))));
    let h = rest.iter().fold(h, |h, &b| step(h, b as u64));
    (h >> 32 ^ h) as u32
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().expect("four bytes"))
}
fn f32_at(b: &[u8], at: usize) -> f32 {
    f32::from_bits(u32_at(b, at))
}

/// Where the contexts of each value begin (`Coder::number`), and how many there are
mod context {
    /// how far a byte of a node's head is from its guess
    pub(super) const HEAD: usize = 0;
    /// how many steps of its last bit a float is off: x2, reach and scale; the halves of one that is nowhere near
    pub(super) const STEPS: usize = HEAD + 1;
    pub(super) const HALVES: usize = STEPS + 2;
    /// where an edge leads: x6, by where it led at the turn card before
    pub(super) const END: usize = HALVES + 2;
    pub(super) const IMAGE: usize = END + 6;
    /// the weight of a hand that can be there: by the weight before (x7) and the one expected (x10); two for a first decision
    pub(super) const WEIGHT: usize = IMAGE + 1;
    /// by the kind of guess (x5) and how far off such guesses were (x16)
    pub(super) const EQUITY: usize = WEIGHT + 72;
    pub(super) const BEST: usize = EQUITY + 80;
    /// what every hand loses by a fold is as guessed; how far off
    pub(super) const FOLD: usize = BEST + 80;
    /// by whether another action is without loss (x2), the kind of guess (x5), the guess (x8) and how far off (x16)
    pub(super) const LOSS: usize = FOLD + 2;
    /// a hand plays like the one before it: by whether they are alike (x2) and whether that plays one action only (x2)
    pub(super) const LIKEWISE: usize = LOSS + 10 * 128;
    /// nothing is left to play
    pub(super) const SURE: usize = LIKEWISE + 4;
    /// by what the action and the later ones lose (x25), what is played beside it and at the turn card before (x64)
    pub(super) const PLAYED: usize = SURE + 1;
    /// the ranges at the river: hands that the deal's range does not have (all, sixteen, one)
    pub(super) const NEVER: usize = PLAYED + 25 * 64;
    /// hands that are not at the player's last decision: by the value before (x7) and the share of the deal (x3)
    pub(super) const GONE: usize = NEVER + 3;
    /// the others: by what is known of their frequencies (x5), whether they are alike to another (x2) and by how much the
    /// guess can be off (x12)
    pub(super) const LEFT: usize = GONE + 21;
    pub(super) const ALL: usize = LEFT + 120;
}

type Done = Result<(), &'static str>;

/// the bytes of a set of hands
const SET: usize = NC.div_ceil(8);
/// no turn card yet
const NO_CARD: u8 = 52;
/// no decision yet
const NONE: usize = usize::MAX;
/// as many actions at a node, and decisions on the way to one, as a tree may have
const ACTIONS: usize = 7;
const DEPTH: usize = 64;

/// Where the walk is
#[derive(Clone, Copy)]
struct Spot {
    turn: u8,
    /// the reach of the node above
    above: f32,
    /// how many decisions are above (`Walk::way`), and which is each player's last
    depth: usize,
    last: [usize; 2],
}

/// One walk over a `TSP1` file for both directions: see the module documentation
struct Walk<'f, C> {
    c: C,
    file: &'f mut [u8],
    /// where the next node begins, and its number
    at: usize,
    id: u32,
    flop: [u8; 3],
    /// the hands that the flop leaves
    hands: Vec<u16>,
    /// by the suit of the turn card; the last one: before the turn
    kinds: Vec<Kinds>,
    lines: Vec<Line>,
    way: Vec<Decision>,
    /// the decisions since the turn card: which of `way`
    taken: Vec<usize>,
    deal: [Deal; 2],
    sorted: Sorted,
    /// the weights of a node before its hands are known: -2 for a hand that holds the turn card
    blank: Vec<i16>,
}

/// A place in the betting: what the last turn card that came by left there
#[derive(Default)]
struct Line {
    /// the places its actions lead to
    next: Vec<usize>,
    /// the node's bytes up to its hands, where its edges led (`context::END`), its reach and that of the node above it
    head: Vec<u8>,
    ends: Vec<usize>,
    reach: f32,
    above: f32,
    /// per hand of 1,326: its weight; -1: not there, -2: not known
    weights: Vec<i16>,
    /// the values kind by kind, one for each picture of the board
    seen: Vec<Seen>,
    errors: Errors,
    /// at a river start, per player: the largest value and those of the hands of 1,326 (-1: not known)
    scale: [f32; 2],
    ranges: [Vec<i32>; 2],
}

impl Line {
    fn new() -> Line {
        Line { weights: vec![-2; NC], errors: [[8 << 8; 16]; 5], ranges: [vec![-1; NC], vec![-1; NC]], ..Line::default() }
    }
}

/// A decision on the way to a node
#[derive(Default)]
struct Decision {
    player: usize,
    actions: usize,
    /// the hands that are there; per hand of 1,326 its place among them, -1: not there
    hands: Vec<u16>,
    place: Vec<i16>,
    /// where the file has their weights and frequencies
    weights: usize,
    played: usize,
    /// which action was taken; what each hand goes on with after it, in 1/256 of a step of the weight, and how often it
    /// takes it
    action: usize,
    goes_on: Vec<i32>,
    taken: Vec<Known>,
    /// per action and hand: how often it is played, as the ranges at the river told, -1: not known.  Empty as long as they
    /// told nothing.
    exact: Vec<f64>,
}

impl Decision {
    /// Action `a` is taken; `turn`: are ranges at the river to follow?
    fn take(&mut self, a: usize, file: &[u8], turn: bool) {
        let n = self.hands.len();
        let (weights, played) = (&file[self.weights..][..n], &file[self.played..][..self.actions * n]);
        let often = &played[a * n..][..n];
        self.action = a;
        self.goes_on.clear();
        self.goes_on.extend(weights.iter().zip(often).map(|(&w, &f)| (w as i32 * f as i32 * 257 + 128) >> 8));
        if !turn {
            return;
        }
        self.taken.clear();
        self.taken.extend(often.iter().map(|&f| BYTE[f as usize]));
        if self.exact.is_empty() {
            return;
        }
        // where the others are known or 0: what they leave
        for (j, taken) in self.taken.iter_mut().enumerate().filter(|&(j, _)| !matches!(often[j], 0 | 255)) {
            let mut left = 1.0;
            let all = (0..self.actions).filter(|&b| b != a).all(|b| {
                let told = self.exact[b * n + j];
                left -= told.max(0.0);
                told >= 0.0 || played[b * n + j] == 0
            });
            if all {
                *taken = Known::exactly(left.max(0.0));
            }
        }
    }
}

/// What is known of a frequency, of a share, or of a product of them
#[derive(Clone, Copy)]
struct Known {
    guess: f64,
    /// how much less and more it can be, together
    width: f64,
    /// 0: it is known exactly; else where it can be: 1 below the guess, 2 above it, 3 on both sides
    side: usize,
}

impl Known {
    const fn exactly(guess: f64) -> Known {
        Known { guess, width: 0.0, side: 0 }
    }

    #[inline(always)]
    fn times(self, k: Known) -> Known {
        Known { guess: self.guess * k.guess, width: self.guess * k.width + self.width * k.guess, side: self.side | k.side }
    }
}

/// what a byte says of a frequency: 0 and 255 are taken for never and always
static BYTE: [Known; 256] = {
    let mut t = [Known::exactly(0.0); 256];
    let mut v = 0;
    while v < 256 {
        let side = (v > 0) as usize + 2 * (v < 255) as usize;
        t[v] = Known { guess: v as f64 / 255.0, width: if side == 3 { 1.0 / 255.0 } else { 0.5 / 255.0 }, side };
        v += 1;
    }
    t
};

/// A player's range when the turn is dealt, as the ranges at the river tell it
#[derive(Default)]
struct Deal {
    /// per hand of 1,326; -1: not known, -2: not known, but it is there
    share: Vec<f64>,
    /// the hands with a share or not known, and those without
    hands: Vec<u16>,
    never: Vec<u16>,
}

/// The hands on a board, sorted by kind: the same ranks, and as many cards on the board in the suit of each card
struct Kinds {
    /// the hands of a kind next to each other, and among them those whose suits are alike on the board: a hand, its kind
    /// (growing) and the first of the hands that are alike to it
    order: Vec<(u16, u16, u16)>,
    /// that first one, per hand of 1,326
    first: Vec<u16>,
    /// how many cards of the board have the same suit: what boards must share to be compared
    picture: u16,
}

/// hands of the same two ranks have kinds with the same `/ CLASS`
const CLASS: u16 = 16;

impl Kinds {
    fn new(flop: [u8; 3], hands: &[u16], turn_suit: Option<u8>) -> Kinds {
        // per suit: how many cards of the board have it, and which; the turn's rank is left open, so its suit has no like
        let (mut count, mut ranks) = ([0u16; 4], [0u16; 4]);
        for (suit, rank) in flop.iter().map(|c| (c % 4, c / 4)).chain(turn_suit.map(|s| (s, 13))) {
            count[suit as usize] += 1;
            ranks[suit as usize] |= 1 << rank;
        }
        let like = ranks.map(|r| ranks.iter().position(|&x| x == r).expect("itself") as u16);
        let key = |h: u16| {
            let (a, b) = ct().cards[h as usize];
            let of = |c: u8| (count[c as usize % 4], like[c as usize % 4]);
            let (mut x, mut y) = (of(a), of(b));
            if a / 4 == b / 4 && x > y {
                std::mem::swap(&mut x, &mut y);
            }
            let (low, high) = ((a / 4) as u16, (b / 4) as u16);
            let class = if a % 4 == b % 4 { high * 13 + low } else { low * 13 + high };
            (class * CLASS + x.0 * 4 + y.0, x.1, y.1)
        };
        let mut sorted = hands.to_vec();
        sorted.sort_by_key(|&h| (key(h), h));
        let (mut order, mut first) = (Vec::with_capacity(sorted.len()), vec![0; NC]);
        let mut like_it = sorted[0];
        for h in sorted {
            if key(h) != key(like_it) {
                like_it = h;
            }
            first[h as usize] = like_it;
            order.push((h, key(h).0, like_it));
        }
        count.sort_unstable();
        Kinds { order, first, picture: count.iter().fold(0, |p, c| p * 5 + c) }
    }
}

/// The numbers of a hand side by side: its equity, its best value, what each action loses (`LOST`) and how often each is
/// played (`PLAYED`) in classes (`SHARES`)
type Row = [i16; 2 + 2 * ACTIONS];
const LOST: usize = 2;
const PLAYED: usize = 2 + ACTIONS;

/// What a node held: the last hand of every kind.  The first two rows are for a kind that is not there: nothing, and the
/// guess for the first hand of all.
struct Seen {
    picture: u16,
    rank: u8,
    actions: usize,
    kinds: Vec<u16>,
    rows: Vec<Row>,
}

impl Seen {
    fn new(picture: u16, rank: u8, actions: usize, kinds: Vec<u16>) -> Seen {
        let not_known = SHARES[256] as i16;
        let mut rows = vec![[0; 2 + 2 * ACTIONS]; kinds.len() + 2];
        rows[0][PLAYED..].fill(not_known);
        rows[1] = [30; 2 + 2 * ACTIONS];
        rows[1][1] = 0;
        Seen { picture, rank, actions, kinds, rows }
    }
}

/// The hands of a node in the order of their kinds
#[derive(Default)]
struct Sorted {
    /// one per kind, and one after the last
    runs: Vec<Run>,
    /// in that order: a hand's place in the node, its kind, and the first of the hands alike to it
    hands: Vec<(u16, u16, u16)>,
}

/// The hands of a kind: where they begin, and what the first of them is guessed from (rows of `Seen`)
#[derive(Clone, Copy, Default)]
struct Run {
    from: usize,
    /// the kind before it if that has the same ranks, and the same kind at the node compared with; 0: there is none
    beside: usize,
    same: usize,
    /// the guess is `up + same - down`: the kind before it, changed as in the node compared with, or one of the two alone
    up: usize,
    down: usize,
    /// what kind of guess that is: 0 from a turn card of the same rank, 1 of another, 2 none
    trust: usize,
}

impl Sorted {
    /// the hands with a place, compared with `seen`; gives the kinds there are
    fn sort(&mut self, kinds: &Kinds, place: &[i16], seen: &Seen, rank: u8) -> Vec<u16> {
        self.hands.resize(kinds.order.len(), (0, 0, 0));
        let mut n = 0;
        for &(h, kind, first) in &kinds.order {
            let j = place[h as usize];
            self.hands[n] = (j as u16, kind, first);
            n += (j >= 0) as usize;
        }
        self.hands.truncate(n);
        self.runs.clear();
        let mut found: Vec<u16> = Vec::with_capacity(512);
        let mut at = 0;
        for (from, &(_, kind, _)) in self.hands.iter().enumerate() {
            if found.last() == Some(&kind) {
                continue;
            }
            while seen.kinds.get(at).is_some_and(|&k| k < kind) {
                at += 1;
            }
            let same = if seen.kinds.get(at) == Some(&kind) { at + 2 } else { 0 };
            let beside = if found.last().is_some_and(|k| k / CLASS == kind / CLASS) { found.len() + 1 } else { 0 };
            let down = if beside > 0 { self.runs[beside - 2].same } else { 0 };
            let (up, down) = match (same, down) {
                (0, _) => (if beside > 0 { beside } else { 1 }, 0),
                (_, 0) => (0, 0),
                _ => (beside, down),
            };
            let trust = if same == 0 { 2 } else { (seen.rank != rank) as usize };
            self.runs.push(Run { from, beside, same, up, down, trust });
            found.push(kind);
        }
        self.runs.push(Run { from: n, ..Run::default() });
        found
    }
}

/// Per kind of guess: how far off the guesses of the numbers of a row were, running means x256.  The kinds: `Run::trust`
/// for the first hand of a kind, 3 from the hand before, 4 from one that is alike.
type Errors = [[i32; 16]; 5];

/// A number that is guessed to be `told`; `error`: how far off such guesses were; `none`: 0 is said as `NOTHING`
#[inline(always)]
fn number<C: Coder>(c: &mut C, contexts: usize, error: &mut i32, told: i32, value: i32, none: bool) -> i32 {
    let off = c.number(contexts + class_of(*error), if none && value == 0 { NOTHING } else { (value - told) as i16 as i32 });
    let v = if none && off == NOTHING { 0 } else { told + off };
    *error += (((v - told).abs().min(400) << 8) - *error) >> 4;
    v
}

/// a mean error x256 in 16 classes, two for every doubling
#[inline(always)]
fn class_of(error: i32) -> usize {
    let e = error as u32 >> 4 | 1;
    let top = 31 - e.leading_zeros();
    (2 * top + (e << 1 >> top & 1)).min(15) as usize
}

/// How many of the bounds each number has reached
const fn classes<const N: usize>(bounds: &[usize]) -> [u8; N] {
    let mut t = [0; N];
    let mut v = 0;
    while v < N {
        while (t[v] as usize) < bounds.len() && v >= bounds[t[v] as usize] {
            t[v] += 1;
        }
        v += 1;
    }
    t
}
/// the guess of a loss in 8 classes
static GUESSES: [u8; 256] = classes(&[1, 2, 3, 4, 6, 12, 50]);
/// what an action loses in 5 classes; how often an action is played in 7, and 7: not known
static LOSSES: [u8; 256] = classes(&[1, 2, 4, 12]);
static SHARES: [u8; 512] = classes(&[1, 6, 64, 192, 250, 255, 256]);
/// the weight that is expected of a hand, in 64/256 of a step, in 10 classes; the solver leaves out hands below 2.55 steps
static WEIGHTS: [u8; 1024] = classes(&[4, 8, 9, 10, 11, 13, 30, 158, 1018]);

/// what a fold loses: `encode_loss` of the best value, in 1/64 bb, and of what is in the pot already, in 1/4096 of that
#[inline(always)]
fn by_fold(best: i32, paid: i32) -> i32 {
    let x = (best << 12) + paid;
    if x < 200 << 12 { (x + (1 << 11)).max(0) >> 12 } else { (200 + ((x - (168 << 12)) >> 18)).min(255) }
}

/// The hands of a node one after the other, in the order of their kinds: the equity, the best value, what each action
/// loses, and how often it is played.  `columns` is the node's part of the file from the equity on, `seen` the node
/// compared with.  `fold`: the first action is one; what is in the pot already, and whether every hand loses as guessed.
///
/// A processor waits for each number before it can guess the next one of the same column; hand by hand it is at all
/// columns at a time.
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn hands<C: Coder>(c: &mut C, s: &Sorted, columns: &mut [u8], fold: Option<(i32, bool)>, now: &mut Seen, seen: &Seen, errors: &mut Errors) {
    let (n, actions) = (s.hands.len(), now.actions.min(ACTIONS));
    let (equity, rest) = columns.split_at_mut(n);
    let (played, rest) = rest.split_at_mut(actions * n);
    let (best, losses) = rest.split_at_mut(2 * n);
    let (paid, as_guessed) = fold.unwrap_or_default();
    // how often the hand before plays each action
    let mut plays = [0; ACTIONS];
    for (i, w) in s.runs.windows(2).enumerate() {
        let (r, end) = (w[0], w[1].from);
        let (up, same, down) = (&now.rows[r.up], &seen.rows[r.same], &seen.rows[r.down]);
        let mut row: Row = std::array::from_fn(|k| up[k].wrapping_add(same[k]).wrapping_sub(down[k]));
        row[LOST..PLAYED].iter_mut().for_each(|v| *v = (*v).clamp(0, 255));
        row[0] = row[0].clamp(0, 255);
        row[PLAYED..].copy_from_slice(&now.rows[r.beside][PLAYED..]);
        for at in r.from..end {
            let (j, _, first) = s.hands[at];
            let j = j as usize;
            let alike = at > r.from && first == s.hands[at - 1].2;
            let kind = if at == r.from { r.trust } else { 3 + alike as usize };
            let errors = &mut errors[kind];
            // the packer's: what the hand holds
            let mut is: Row = [0; 2 + 2 * ACTIONS];
            if C::WRITES {
                (is[0], is[1]) = (equity[j] as i16, i16::from_le_bytes([best[2 * j], best[2 * j + 1]]));
                (0..actions).for_each(|a| (is[LOST + a], is[PLAYED + a]) = (losses[a * n + j] as i16, played[a * n + j] as i16));
            }
            row[0] = number(c, context::EQUITY + 16 * kind, &mut errors[0], row[0] as i32, is[0] as i32, false) as i16;
            row[1] = number(c, context::BEST + 16 * kind, &mut errors[1], row[1] as i32, is[1] as i32, false) as i16;

            let mut free = false;
            if fold.is_some() {
                let told = by_fold(row[1] as i32, paid);
                row[LOST] = if as_guessed { told } else { told + c.number(context::FOLD + 1, is[LOST] as i32 - told) } as i16;
                free = row[LOST] == 0;
            }
            for a in fold.is_some() as usize..actions {
                // one action is without loss: if no other was, the last is
                if a + 1 == actions && !free {
                    row[LOST + a] = 0;
                    continue;
                }
                let told = row[LOST + a];
                let contexts = context::LOSS + 16 * (8 * (5 * free as usize + kind) + GUESSES[told as u8 as usize] as usize);
                row[LOST + a] = number(c, contexts, &mut errors[LOST + a], told as i32, is[LOST + a] as i32, true) as i16;
                free |= row[LOST + a] == 0;
            }

            // as the hand before?
            let likewise = at > r.from && {
                let pure = plays[..actions].contains(&255);
                c.flag(context::LIKEWISE + 2 * alike as usize + pure as usize, C::WRITES && plays[..actions] == is[PLAYED..][..actions])
            };
            if !likewise {
                // what each action and the least of the later ones lose
                let mut lose = [0; ACTIONS];
                let mut least = 4;
                for a in (1..actions).rev() {
                    least = least.min(LOSSES[row[LOST + a] as u8 as usize] as usize);
                    lose[a - 1] = 5 * LOSSES[row[LOST + a - 1] as u8 as usize] as usize + least;
                }
                // the last action takes what is left of 255
                let mut left = 255;
                for a in 0..actions - 1 {
                    // how far below all that is left, or 1 more than nothing
                    let v = is[PLAYED + a] as i32;
                    let context = if left == 0 { context::SURE } else { context::PLAYED + 64 * lose[a] + 8 * row[PLAYED + a] as usize + same[PLAYED + a] as usize };
                    let off = c.number(context, if 2 * v >= left { v - left } else { v + 1 });
                    let v = if off > 0 { off - 1 } else { left + off };
                    (plays[a], row[PLAYED + a]) = (v as i16, SHARES[v as usize % SHARES.len()] as i16);
                    left -= v;
                }
                (plays[actions - 1], row[PLAYED + actions - 1]) = (left as i16, SHARES[left as usize % SHARES.len()] as i16);
            }
            if !C::WRITES {
                equity[j] = row[0] as u8;
                best[2 * j..2 * j + 2].copy_from_slice(&row[1].to_le_bytes());
                (0..actions).for_each(|a| (losses[a * n + j], played[a * n + j]) = (row[LOST + a] as u8, plays[a] as u8));
            }
        }
        now.rows[i + 2] = row;
    }
}

/// a number of steps in 12 classes: below 1/2, 1, 2, 4 ...
#[inline(always)]
fn steps_class(x: f64) -> usize {
    ((x.to_bits() >> 52) as i32 - 1021).clamp(0, 11) as usize
}

/// the whole number next to one from 0 to 2^31
#[inline(always)]
fn whole(x: f64) -> i32 {
    (x + (1u64 << 52) as f64).to_bits() as i32
}

impl<'f, C: Coder> Walk<'f, C> {
    /// Over the whole file, whose first `NODES` bytes are there.  Gives the coder back.
    fn go(c: C, file: &'f mut [u8]) -> Result<C, &'static str> {
        let flop = [file[6], file[7], file[8]];
        if flop.iter().any(|&c| c > 51) || flop[0] == flop[1] || flop[1] == flop[2] || flop[2] == flop[0] {
            return Err("not a flop");
        }
        let nodes = u16::from_le_bytes([file[17], file[18]]) as u32;
        let hands: Vec<u16> = (0..NC as u16).filter(|&h| flop.iter().all(|&c| !holds(h, c))).collect();
        let kinds = [Some(0), Some(1), Some(2), Some(3), None].map(|suit| Kinds::new(flop, &hands, suit)).into();
        let (lines, way, taken) = (vec![Line::new()], Vec::new(), Vec::new());
        let (blank, sorted) = (vec![-1; NC], Sorted::default());
        let mut w = Walk { c, file, at: NODES, id: 0, flop, hands, kinds, lines, way, taken, deal: Default::default(), sorted, blank };
        w.node(0, Spot { turn: NO_CARD, above: 1.0, depth: 0, last: [NONE; 2] })?;
        if w.id != nodes || w.at != w.file.len() {
            return Err("not as many nodes or bytes as the file says");
        }
        Ok(w.c)
    }

    /// The node that begins here, and all below it
    fn node(&mut self, line: usize, spot: Spot) -> Done {
        let head = self.at;
        let edges = self.head(line, spot.above)?;
        self.id += 1;
        let below = Spot { above: self.lines[line].reach, ..spot };
        match self.file[head + 9] {
            0 => {
                let player = self.file[head + 10] as usize;
                if player > 1 || !(1..=ACTIONS).contains(&edges) || spot.depth == DEPTH {
                    return Err("a decision that no tree has");
                }
                self.decision(line, spot, head, player, edges)?;
                self.actions(line, below, head, player, edges)
            }
            1 if spot.turn == NO_CARD => self.cards(line, below, head, edges),
            2 if spot.turn != NO_CARD => self.ranges(line, spot.turn),
            _ => Err("a node that a flop file does not have"),
        }
    }

    /// The node's bytes up to its hands: street, money, kind, player, reach and edges.  Gives the number of edges.
    fn head(&mut self, line: usize, above: f32) -> Result<usize, &'static str> {
        let (head, before) = (self.at, take(&mut self.lines[line]));
        let (mut i, mut size) = (0, 16);
        while i < size {
            if head + size > self.file.len() {
                return Err(SHORT);
            }
            // the reach and where the edges lead come below
            if !(11..15).contains(&i) && (i < 16 || (i - 16) % 9 < 5) {
                let (is, guess) = (self.file[head + i], before.head.get(i).copied().unwrap_or(0));
                self.file[head + i] = guess.wrapping_add(self.c.number(context::HEAD, is.wrapping_sub(guess) as i32) as u8);
            }
            if i == 15 {
                size += 9 * self.file[head + 15] as usize;
            }
            i += 1;
        }
        // as much of the reach above it as at the turn card before
        let part = if before.above > 0.0 { before.reach / before.above } else { 1.0 };
        let reach = self.float(head + 11, above * part, 0);
        let mut ends = Vec::with_capacity(size / 9);
        for (e, at) in (head + 21..head + size).step_by(9).enumerate() {
            // on to a node (`actions` and `cards` write its number), or one of four ends
            let code = (u32_at(self.file, at) as i32).min(0).unsigned_abs();
            if code > 4 {
                return Err("an edge that leads nowhere");
            }
            let end = self.c.number(context::END + before.ends.get(e).copied().unwrap_or(5), code as i32).clamp(0, 5) as usize;
            if end > 0 {
                self.file[at..at + 4].copy_from_slice(&(-(end as i32)).to_le_bytes());
            }
            ends.push(end);
        }
        self.at = head + size;
        self.lines[line] = Line { head: self.file[head..head + size].to_vec(), ends, reach, above, ..before };
        Ok((size - 16) / 9)
    }

    /// a float: how many steps of its last bit it is away from a guess, or all of its bits
    fn float(&mut self, at: usize, guess: f32, which: usize) -> f32 {
        let (is, guess) = (u32_at(self.file, at), guess.to_bits());
        let off = is.wrapping_sub(guess) as i32;
        let bits = match self.c.number(context::STEPS + which, if off.unsigned_abs() < 1 << 15 { off } else { NOTHING }) {
            NOTHING => [is, is >> 16].map(|half| self.c.number(context::HALVES + which, half as i16 as i32) as u16).iter().rev().fold(0, |x, &half| x << 16 | half as u32),
            off => guess.wrapping_add_signed(off),
        };
        self.file[at..at + 4].copy_from_slice(&bits.to_le_bytes());
        f32::from_bits(bits)
    }

    /// the number of the next node into the edge that leads to it
    fn lead(&mut self, edge: usize) {
        self.file[edge + 5..edge + 9].copy_from_slice(&self.id.to_le_bytes());
    }

    /// What follows the actions of a decision
    fn actions(&mut self, line: usize, spot: Spot, head: usize, player: usize, actions: usize) -> Done {
        for a in (0..actions).filter(|&a| self.lines[line].ends[a] == 0).collect::<Vec<_>>() {
            self.lead(head + 16 + 9 * a);
            while self.lines[line].next.len() <= a {
                let new = self.lines.len();
                self.lines.push(Line::new());
                self.lines[line].next.push(new);
            }
            self.way[spot.depth].take(a, self.file, spot.turn != NO_CARD);
            self.taken.push(spot.depth);
            let mut last = spot.last;
            last[player] = spot.depth;
            self.node(self.lines[line].next[a], Spot { depth: spot.depth + 1, last, ..spot })?;
            self.taken.pop();
        }
        Ok(())
    }

    /// What follows the turn cards of a deal
    fn cards(&mut self, line: usize, spot: Spot, head: usize, cards: usize) -> Done {
        for d in &mut self.deal {
            *d = Deal { share: vec![-1.0; NC], hands: self.hands.clone(), never: Vec::new() };
        }
        let taken = take(&mut self.taken);
        // every card goes through the same places of the betting
        let below = self.lines.len();
        self.lines.push(Line::new());
        // the cards so far: where the file has their nodes, and the numbers of these
        let mut dealt: Vec<(u8, Range<usize>, u32)> = Vec::new();
        let ranks = |suit: u8, flop: [u8; 3]| flop.iter().filter(|&c| c % 4 == suit).fold(0u16, |m, c| m | 1 << (c / 4));
        for e in (0..cards).filter(|&e| self.lines[line].ends[e] == 0).collect::<Vec<_>>() {
            self.lead(head + 16 + 9 * e);
            let card = self.file[head + 16 + 9 * e];
            if card > 51 || self.flop.contains(&card) {
                return Err("a turn card that cannot come");
            }
            let (at, id) = (self.at, self.id);
            let like = dealt.iter().find(|(c, ..)| c / 4 == card / 4 && ranks(c % 4, self.flop) == ranks(card % 4, self.flop));
            let like = like.filter(|(_, nodes, _)| at + nodes.len() <= self.file.len());
            if let Some((c, nodes, first)) = like {
                let image = |file: &[u8]| mirror(&file[nodes.clone()], id - first, [c % 4, card % 4]);
                let to = at..at + nodes.len();
                if self.c.flag(context::IMAGE, C::WRITES && self.file[to.clone()] == image(self.file).0) {
                    let (image, count) = image(self.file);
                    self.file[to.clone()].copy_from_slice(&image);
                    (self.at, self.id) = (to.end, id + count);
                    continue;
                }
            }
            self.blank = (0..NC as u16).map(|h| if holds(h, card) { -2 } else { -1 }).collect();
            self.node(below, Spot { turn: card, ..spot })?;
            dealt.push((card, at..self.at, id));
        }
        self.blank.fill(-1);
        self.lines.truncate(below);
        self.taken = taken;
        Ok(())
    }

    /// A decision: who is there and with what weight, then the numbers of every hand
    fn decision(&mut self, line: usize, spot: Spot, head: usize, player: usize, actions: usize) -> Done {
        let mut l = take(&mut self.lines[line]);
        if self.way.len() == spot.depth {
            self.way.push(Decision::default());
        }
        let mut d = take(&mut self.way[spot.depth]);
        (d.player, d.actions, d.weights) = (player, actions, self.at + SET);
        d.exact.clear();
        self.there(&mut d, &mut l, spot.last[player])?;
        let n = d.hands.len();
        let equity = d.weights + n;
        d.played = equity + n;
        self.at = equity + (3 + 2 * actions) * n;
        if self.at > self.file.len() {
            return Err(SHORT);
        }

        // the node compared with: the last one here under a turn card with the same picture
        let kinds = &self.kinds[if spot.turn == NO_CARD { 4 } else { spot.turn as usize % 4 }];
        let rank = spot.turn / 4;
        let place = l.seen.iter().position(|s| s.picture == kinds.picture && s.actions == actions);
        let seen = place.map_or_else(|| Seen::new(0, 0, actions, Vec::new()), |i| l.seen.swap_remove(i));
        let found = self.sorted.sort(kinds, &d.place, &seen, rank);
        let mut now = Seen::new(kinds.picture, rank, actions, found);

        let columns = equity..self.at;
        let fold = (self.file[head + 16] == 0).then(|| {
            // does every hand lose what it is guessed to?
            let paid = (f32_at(self.file, head + 1 + 4 * player) * 64.0 * 4096.0).clamp(0.0, 1e9) as i32;
            let (best, lost) = self.file[equity + (1 + actions) * n..].split_at(2 * n);
            let as_guessed = |(b, &l): (&[u8], &u8)| l as i32 == by_fold(i16::from_le_bytes([b[0], b[1]]) as i32, paid);
            (paid, self.c.flag(context::FOLD, C::WRITES && best.chunks_exact(2).zip(lost).all(as_guessed)))
        });
        hands(&mut self.c, &self.sorted, &mut self.file[columns], fold, &mut now, &seen, &mut l.errors);
        l.seen.push(now);
        self.way[spot.depth] = d;
        self.lines[line] = l;
        Ok(())
    }

    /// The hands of the player who acts and their weights: what `last`, the player's last decision, left of them
    fn there(&mut self, d: &mut Decision, l: &mut Line, last: usize) -> Done {
        let set = self.at;
        if d.weights > self.file.len() {
            return Err(SHORT);
        }
        let count: u32 = self.file[set..d.weights].iter().map(|b| b.count_ones()).sum();
        if d.weights + count as usize > self.file.len() {
            return Err(SHORT);
        }
        d.place.clear();
        d.place.resize(NC, -1);
        d.hands.resize(NC, 0);
        let was = std::mem::replace(&mut l.weights, self.blank.clone());
        let (mut n, mut weights) = (0, [0; NC]);
        let mut one = |c: &mut C, file: &mut [u8], h: u16, context: usize, guess: i32| -> i32 {
            let i = h as usize;
            let there = file[set + i / 8] >> (i % 8) & 1 == 1;
            let off = c.number(context, if C::WRITES && there { file[d.weights + n] as i32 - guess } else { NOTHING });
            let there = off != NOTHING;
            let v = if there { guess + off } else { -1 };
            file[set + i / 8] |= (there as u8) << (i % 8);
            (d.place[i], l.weights[i]) = (if there { n as i16 } else { -1 }, v as i16);
            (d.hands[n], weights[n]) = (h, v as u8);
            n += there as usize;
            v
        };
        if last == NONE {
            // a first decision: as the hand before
            let mut before = -1;
            for &h in self.hands.iter().filter(|&&h| self.blank[h as usize] == -1) {
                before = one(&mut self.c, self.file, h, context::WEIGHT + 70 + (before >= 0) as usize, before.max(0));
            }
        } else {
            let from = &self.way[last];
            for (&h, &x) in from.hands.iter().zip(&from.goes_on).filter(|(&h, _)| self.blank[h as usize] == -1) {
                let (guess, was) = ((x + 128) >> 8, was[h as usize] as i32);
                let was = if was < 0 { was + 2 } else { (was - guess).clamp(-2, 2) + 4 };
                let context = context::WEIGHT + 10 * was as usize + WEIGHTS[x as usize / 64 % WEIGHTS.len()] as usize;
                one(&mut self.c, self.file, h, context, guess);
            }
        }
        d.hands.truncate(n);
        self.file.get_mut(d.weights..d.weights + n).ok_or(SHORT)?.copy_from_slice(&weights[..n]);
        if C::WRITES && count as usize != d.hands.len() {
            return Err("a hand where none can be");
        }
        Ok(())
    }

    /// The two ranges where a river starts: 16 bits a hand, what the actions since the turn card leave of the range that
    /// the turn was dealt to
    #[inline(never)]
    fn ranges(&mut self, line: usize, turn: u8) -> Done {
        let mut l = take(&mut self.lines[line]);
        for player in 0..2 {
            let set = self.at + 4;
            let first_value = set + SET;
            if first_value > self.file.len() {
                return Err(SHORT);
            }
            l.scale[player] = self.float(self.at, l.scale[player], 1);
            // steps of the value in one
            let steps = if l.scale[player] > 0.0 { 65_535.0 / l.scale[player] as f64 } else { 0.0 };
            // what the file holds (the packer's only)
            let mut held = vec![0; if C::WRITES { NC } else { 0 }];
            let mut at = first_value;
            for h in (0..held.len()).filter(|h| self.file[set + h / 8] >> (h % 8) & 1 == 1) {
                let v = self.file.get(at..at + 2).ok_or(SHORT)?;
                held[h] = u16::from_le_bytes([v[0], v[1]]) as i32;
                at += 2;
            }
            let value = |h: u16| if C::WRITES { held[h as usize] } else { 0 };
            let (now, deal) = (&mut l.ranges[player], &mut self.deal[player]);
            let mut back = false;

            // hands that the range does not have: said once for all, or for sixteen at a time
            if !deal.never.is_empty() && !self.c.flag(context::NEVER, C::WRITES && deal.never.iter().all(|&h| value(h) == 0)) {
                for some in deal.never.chunks(16) {
                    if self.c.flag(context::NEVER + 1, C::WRITES && some.iter().all(|&h| value(h) == 0)) {
                        continue;
                    }
                    for &h in some {
                        let v = self.c.number(context::NEVER + 2, value(h) as i16 as i32) as u16 as i32;
                        now[h as usize] = v;
                        if v > 0 {
                            deal.share[h as usize] = -2.0;
                            back = true;
                        }
                    }
                }
            }

            // the player's decisions since the turn card: the last one, and what its hands did at those before
            let mut own = self.taken.iter().copied().filter(|&z| self.way[z].player == player);
            let from = own.next().ok_or("a river without a decision before it")?;
            let (mut last, mut before) = (from, Vec::<Known>::new());
            for z in own {
                let p = &self.way[last];
                let done = |&h: &u16| {
                    let j = p.place[h as usize] as usize;
                    before.get(j).map_or(p.taken[j], |k| k.times(p.taken[j]))
                };
                (before, last) = (self.way[z].hands.iter().map(done).collect(), z);
            }

            // a hand that is not at the last of them has next to nothing, as at the turn card before
            for &h in &deal.hands {
                let i = h as usize;
                if self.way[last].place[i] >= 0 {
                    continue;
                }
                if self.blank[i] != -1 {
                    now[i] = -1;
                    continue;
                }
                let (was, share) = (now[i], deal.share[i]);
                let size = (was + 1).min(1) + (was > 0) as i32 + (was >= 4) as i32 + (was >= 16) as i32 + (was >= 64) as i32 + (was >= 256) as i32;
                let of = if share < 0.0 { 0 } else if share < 0.01 { 1 } else { 2 };
                let guess = was.max(0);
                now[i] = (guess + self.c.number(context::GONE + 3 * size as usize + of, (value(h) - guess) as i16 as i32)) as u16 as i32;
                if share == -1.0 && now[i] == 0 {
                    deal.share[i] = 0.0;
                    back = true;
                }
            }

            // the others: their share of the deal times what they did since
            let first = &self.kinds[turn as usize % 4].first;
            let weights: Vec<u8> = self.way[last].hands.iter().map(|&h| self.file[self.way[from].weights + self.way[from].place[h as usize] as usize]).collect();
            let d = &mut self.way[last];
            if d.exact.is_empty() {
                d.exact.resize(d.actions * d.hands.len(), -1.0);
            }
            let exact = &mut d.exact[d.action * d.hands.len()..];
            for (j, &h) in d.hands.iter().enumerate() {
                let i = h as usize;
                let share = deal.share[i];
                if share == 0.0 {
                    continue;
                }
                let told = share > 0.0;
                let of = if told { Known::exactly(share) } else { BYTE[weights[j] as usize] };
                let of = if before.is_empty() { of } else { of.times(before[j]) };
                let k = of.times(d.taken[j]);
                let guess = whole(k.guess * steps);
                let like = first[i] as usize;
                let side = if told { k.side } else { 4 };
                let context = context::LEFT + 12 * (2 * side + (like != i) as usize) + steps_class(k.width * steps);
                // `NOTHING`: as the hand that it is alike to
                let off = self.c.number(context, if like != i && value(h) == now[like] { NOTHING } else { (value(h) - guess) as i16 as i32 });
                let v = if like != i && off == NOTHING { now[like] } else { (guess + off) as u16 as i32 };
                now[i] = v;
                if steps == 0.0 {
                    continue;
                }
                // what it tells: of the last decision, if that is all that was not known, or of the share
                let part = v as f64 / steps;
                if told {
                    if of.side == 0 && k.side != 0 {
                        exact[j] = (part / of.guess).min(1.0);
                        d.taken[j] = Known::exactly(exact[j]);
                    }
                } else {
                    let way = if before.is_empty() { d.taken[j] } else { before[j].times(d.taken[j]) };
                    if way.side < 2 && way.guess > 0.02 {
                        deal.share[i] = part / way.guess;
                    } else if v == 0 && way.guess > 0.5 {
                        deal.share[i] = 0.0;
                    }
                    back |= deal.share[i] == 0.0;
                }
            }
            if back {
                (deal.never, deal.hands) = self.hands.iter().partition(|&&h| deal.share[h as usize] == 0.0);
            }
            if !C::WRITES {
                let (mut values, mut n) = ([0u8; 2 * NC], 0);
                for &h in &deal.hands {
                    let v = now[h as usize];
                    values[2 * n..2 * n + 2].copy_from_slice(&(v as u16).to_le_bytes());
                    self.file[set + h as usize / 8] |= ((v > 0) as u8) << (h % 8);
                    n += (v > 0) as usize;
                }
                self.file.get_mut(at..at + 2 * n).ok_or(SHORT)?.copy_from_slice(&values[..2 * n]);
                at += 2 * n;
            }
            self.at = at;
        }
        self.lines[line] = l;
        Ok(())
    }
}

#[inline(always)]
fn holds(h: u16, card: u8) -> bool {
    let (a, b) = ct().cards[h as usize];
    a == card || b == card
}

/// The nodes under a turn card with two suits changed, their numbers `later` higher; and how many they are
fn mirror(nodes: &[u8], later: u32, suits: [u8; 2]) -> (Vec<u8>, u32) {
    let moved = |c: u8| c - c % 4 + if c % 4 == suits[0] { suits[1] } else if c % 4 == suits[1] { suits[0] } else { c % 4 };
    let image: Vec<usize> = ct().cards.iter().map(|&(a, b)| ct().index(moved(a), moved(b))).collect();
    let (mut out, mut at, mut count) = (nodes.to_vec(), 0, 0);
    while at < nodes.len() {
        let (kind, edges) = (nodes[at + 9], nodes[at + 15] as usize);
        for edge in (0..edges).map(|e| at + 21 + 9 * e) {
            let id = u32_at(nodes, edge);
            if id as i32 >= 0 {
                out[edge..edge + 4].copy_from_slice(&(id + later).to_le_bytes());
            }
        }
        at += 16 + 9 * edges;
        count += 1;
        // a decision's hands with columns of 1 and 2 bytes, or a river start's two ranges after their scales
        for _ in 0..if kind == 0 { 1 } else { 2 } {
            at += if kind == 0 { 0 } else { 4 };
            let (mut place, mut n) = (vec![NONE; NC], 0);
            for (h, place) in place.iter_mut().enumerate().filter(|(h, _)| nodes[at + h / 8] >> (h % 8) & 1 == 1) {
                (*place, n) = (n, n + 1);
                out[at + h / 8] &= !(1 << (h % 8));
            }
            let mut from = Vec::with_capacity(n);
            for h in (0..NC).filter(|&h| place[image[h]] != NONE) {
                out[at + h / 8] |= 1 << (h % 8);
                from.push(place[image[h]]);
            }
            at += SET;
            for column in 0..if kind == 0 { 3 + 2 * edges } else { 1 } {
                let wide = if kind != 0 || column == 2 + edges { 2 } else { 1 };
                for (j, f) in from.iter().enumerate() {
                    out[at + wide * j..][..wide].copy_from_slice(&nodes[at + wide * f..][..wide]);
                }
                at += wide * n;
            }
        }
    }
    (out, count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::postflop::{build_tree, export_v3, Config, Solver, SolverOptions, Update};
    use crate::rng::Rng;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../web/src/lib/__tests__/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    fn cards(s: &str) -> Vec<u8> {
        let place = |all: &str, c: char| all.find(c).unwrap() as u8;
        s.split(' ').map(|c| c.chars().collect::<Vec<_>>()).map(|c| place("23456789TJQKA", c[0]) * 4 + place("cdhs", c[1])).collect()
    }

    /// a flop over every card, as `gen_postflop` writes it (suits that are alike solved once), after a few iterations
    fn solved(flop: &str, iterations: u32) -> Vec<u8> {
        let cfg = Config { pot: 6.0, stack: 30.0, bets: [vec![0.5], vec![0.75], vec![]], raise_sizes: [false, true, false], allow_allin: false, turn_cards: 49, river_cards: 48, flop_runouts: 1176, ..Config::default() };
        let tree = build_tree(&cfg, &cards(flop));
        let range = |seed: u64| {
            let mut r = Rng::new(seed);
            crate::scenarios::expand(&(0..169).map(|_| if r.below(20) > 10 { r.below(20) as f32 / 19.0 } else { 0.0 }).collect::<Vec<_>>())
        };
        let opts = SolverOptions { fold_suits: true, update: Update::AltDcfr, avg_on_demand_from: 2, half_from: 2, ..Default::default() };
        let mut s = Solver::with_options(&tree, &[range(3), range(8)], opts);
        (0..iterations).for_each(|_| s.iterate());
        s.finalize_avg();
        export_v3(&tree, &s.evaluate_upstream(), &s.river_starts().unwrap(), 0.004)
    }

    #[test]
    fn a_file_comes_back_byte_for_byte() {
        for name in ["tsp1-v3.bin", "tsp1-v3-e2e.bin"] {
            let v3 = fixture(name);
            assert!(unpack(&pack(&v3).unwrap()).unwrap() == v3, "{name}");
        }
    }

    /// The packed e2e fixture that the web tests open with the app's WebAssembly; `TESSERA_WRITE_FIXTURES=1` rewrites it.
    /// When it changes, `npm run wasm` has to build the unpacker anew and the shipped files are to be packed again.
    #[test]
    fn the_apps_fixture_is_what_this_packs() {
        let packed = pack(&fixture("tsp1-v3-e2e.bin")).unwrap();
        let path = format!("{}/../web/src/lib/__tests__/fixtures/tspk-e2e.bin", env!("CARGO_MANIFEST_DIR"));
        if std::env::var("TESSERA_WRITE_FIXTURES").is_ok() {
            std::fs::write(&path, &packed).unwrap();
        }
        assert!(std::fs::read(&path).unwrap() == packed, "{path}: TESSERA_WRITE_FIXTURES=1 cargo test the_apps_fixture");
    }

    /// Two-tone, monotone (solved far enough that hands leave the ranges on the way), paired and rainbow.  The sizes are
    /// those of the day this was written and a twentieth: a guess that is lost costs more.
    #[test]
    fn a_flop_over_every_card_comes_back_and_is_small() {
        std::thread::scope(|s| {
            for (flop, iterations, most) in [("Qs Jd 6s", 8, 0.185), ("Ts 8s 5s", 24, 0.095), ("8c 8d 3s", 8, 0.17), ("As 7d 2c", 5, 0.27)] {
                s.spawn(move || {
                    let v3 = solved(flop, iterations);
                    let packed = pack(&v3).unwrap();
                    assert!(unpack(&packed).unwrap() == v3, "{flop}");
                    let part = packed.len() as f64 / v3.len() as f64;
                    assert!(part < most, "{flop}: {part:.4} of {} bytes", v3.len());
                });
            }
        });
    }

    #[test]
    fn a_fold_loses_what_the_solver_writes() {
        for paid in [0.0, 0.5, 1.0, 2.5, 7.25, 22.0, 97.375, 200.0, 4.0 / 3.0, 10.0 / 7.0, 6.1] {
            for best in i16::MIN..=i16::MAX {
                let lost = crate::postflop::encode_loss(best as f32 / 64.0 + paid);
                assert_eq!(by_fold(best as i32, (paid * 64.0 * 4096.0) as i32), lost as i32, "best {best}, paid {paid}");
            }
        }
    }

    #[test]
    fn only_a_flops_v3_file_is_packed() {
        for name in ["tsp1-v3-river.bin", "v2/srp-btn-bb-0.bin.gz"] {
            assert!(pack(&fixture(name)).is_err(), "{name}");
        }
        let v3 = fixture("tsp1-v3.bin");
        let mut v2 = v3.clone();
        v2[4] = 2;
        assert!(pack(&v2).is_err());
        let mut card_twice = v3.clone();
        card_twice[7] = card_twice[6];
        assert!(pack(&card_twice).is_err());
        for cut in (0..v3.len()).step_by(7) {
            assert!(pack(&v3[..cut]).is_err(), "{cut} bytes");
        }
        let longer = [&v3[..], &[0]].concat();
        assert!(pack(&longer).is_err());
        assert!(unpack(&v3).is_err());
    }

    /// Whatever a file holds: it comes back as it is, or it is refused when it is packed.
    #[test]
    fn a_file_that_the_solver_does_not_write_is_refused_or_comes_back() {
        let v3 = fixture("tsp1-v3.bin");
        let mut refused = 0;
        for at in (0..v3.len()).step_by(5) {
            let mut odd = v3.clone();
            odd[at] = odd[at].wrapping_add(1 + (at % 7) as u8 * 40);
            match pack(&odd) {
                Ok(packed) => assert!(unpack(&packed).unwrap() == odd, "byte {at}"),
                Err(_) => refused += 1,
            }
        }
        assert!((50..1200).contains(&refused), "{refused} refused");
    }

    /// The same bytes come out only where nobody reads the damaged ones.
    #[test]
    fn damage_is_an_error_and_never_other_numbers() {
        let mut r = Rng::new(5);
        for (name, changes) in [("tsp1-v3.bin", 5000), ("tsp1-v3-e2e.bin", 300)] {
            let v3 = fixture(name);
            let packed = pack(&v3).unwrap();
            let mut unread = 0;
            for _ in 0..changes {
                let mut bad = packed.clone();
                let at = r.below(bad.len() as u32) as usize;
                bad[at] ^= 1 + r.below(255) as u8;
                if let Ok(file) = unpack(&bad) {
                    assert!(file == v3, "{name}: byte {at}");
                    unread += 1;
                }
            }
            assert!(unread < changes, "{name}: {unread} of {changes}");
            for cut in (0..packed.len()).step_by(1 + packed.len() / 500) {
                assert!(unpack(&packed[..cut]).is_err(), "{name}: {cut} bytes");
            }
        }
    }
}
