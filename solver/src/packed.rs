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
use crate::postflop::{ct, encode_loss, NC};
use crate::symbols::{signed_size_of, size_of, Coder, Reader, Writer, NO_SIZE};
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

/// FNV-1a, 32 bits at a time: a change within one word always changes it
fn check_sum(bytes: &[u8]) -> u32 {
    let step = |h: u32, w: u32| (h ^ w).wrapping_mul(0x0100_0193);
    let words = bytes.chunks_exact(4);
    let rest = words.remainder();
    let h = words.fold(0x811c_9dc5, |h, w| step(h, u32_at(w, 0)));
    rest.iter().fold(h, |h, &b| step(h, b as u32))
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().expect("four bytes"))
}
fn f32_at(b: &[u8], at: usize) -> f32 {
    f32::from_bits(u32_at(b, at))
}

/// Where the contexts of each value begin (`Coder::symbol`), and how many there are
mod context {
    /// a byte of a node's head is as guessed
    pub(super) const AS_GUESSED: usize = 0;
    /// a float is nowhere near its guess; how many steps of its last bit it is off: x2, reach and scale
    pub(super) const FAR: usize = AS_GUESSED + 1;
    pub(super) const STEPS: usize = FAR + 2;
    /// where an edge leads: x6, by where it led at the turn card before
    pub(super) const END: usize = STEPS + 2;
    pub(super) const IMAGE: usize = END + 6;
    /// a hand is there: by how much of it is expected (x6) and whether it was there before (x3); x2 for a first decision
    pub(super) const THERE: usize = IMAGE + 1;
    /// by the difference to the weight before (x6) and its size (x4); one for a first decision
    pub(super) const WEIGHT: usize = THERE + 20;
    /// by the kind of guess (x5) and how far off such guesses were (x16)
    pub(super) const EQUITY: usize = WEIGHT + 25;
    pub(super) const BEST: usize = EQUITY + 80;
    /// what every hand loses by a fold is as guessed; how far off
    pub(super) const FOLD: usize = BEST + 80;
    /// by whether another action is without loss (x2), the kind of guess (x5), and the guess (4 small ones, 4 sizes x 16)
    pub(super) const LOSS: usize = FOLD + 2;
    /// a hand plays like the one before it: by whether they are alike (x2) and whether that plays one action only (x2)
    pub(super) const LIKEWISE: usize = LOSS + 10 * 68;
    /// by what the action and the later ones lose (x25), what is played beside it and at the turn card before (x64)
    pub(super) const PLAYED: usize = LIKEWISE + 4;
    /// the ranges at the river: hands that the deal's range does not have (all, sixteen, one)
    pub(super) const NEVER: usize = PLAYED + 25 * 64;
    /// hands that are not at the player's last decision: by the value before (x7) and the share of the deal (x3)
    pub(super) const GONE: usize = NEVER + 3;
    /// a hand has the same value as the one it is alike to
    pub(super) const ALIKE: usize = GONE + 21;
    /// hands seen for the first time under this deal, and those whose frequency is 0 in 8 bits: by the size of a step
    pub(super) const NEW: usize = ALIKE + 1;
    pub(super) const RARE: usize = NEW + 12;
    /// within what the 8 bits of one frequency, or of several, leave open: by how much that is; how far outside
    pub(super) const WITHIN: usize = RARE + 12;
    pub(super) const OUTSIDE: usize = WITHIN + 24;
    /// known but for what is missing of 255 / 255, and known
    pub(super) const PURE: usize = OUTSIDE + 2;
    pub(super) const KNOWN: usize = PURE + 1;
    pub(super) const ALL: usize = KNOWN + 1;
}

type Done = Result<(), &'static str>;

/// the bytes of a set of hands
const SET: usize = NC.div_ceil(8);
/// no turn card yet
const NO_CARD: u8 = 52;
/// no decision yet
const NONE: usize = usize::MAX;
/// more actions at a node, or decisions on the way to one, than any tree has
const ACTIONS: usize = 16;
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
    /// the decisions since the turn card: which of `way`, and the action taken
    taken: Vec<(usize, usize)>,
    deal: [Deal; 2],
    sorted: Sorted,
    /// a column of the node, and which of its hands have an action without loss
    values: Vec<i32>,
    free: Vec<bool>,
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
    /// per column of values and kind of guess: how far off the guesses are, a running mean x256
    errors: Vec<[i32; 5]>,
    /// at a river start, per player: the largest value and those of the hands of 1,326 (-1: not known)
    scale: [f32; 2],
    ranges: [Vec<i32>; 2],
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
    /// what each of them goes on with after the action taken, in 1/256 of a step of the weight
    goes_on: Vec<i32>,
    /// per action and hand of 1,326: how often it is played, as the ranges at the river told, -1: not known.  Empty as
    /// long as they told nothing.
    exact: Vec<f64>,
}

/// A player's range when the turn is dealt, as the ranges at the river tell it
#[derive(Default)]
struct Deal {
    /// per hand of 1,326; -1: not known
    share: Vec<f64>,
    /// the hands with a share or not known, and those without
    hands: Vec<u16>,
    never: Vec<u16>,
}

/// The hands on a board, sorted by kind: the same ranks, and as many cards on the board in the suit of each card
struct Kinds {
    /// the hands of a kind next to each other, and among them those whose suits are alike on the board
    order: Vec<u16>,
    /// per hand of 1,326: its kind (growing in that order), and the first of the hands that are alike to it
    kind: Vec<u16>,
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
        let mut order = hands.to_vec();
        order.sort_by_key(|&h| (key(h), h));
        let (mut kind, mut first) = (vec![0; NC], vec![0; NC]);
        let mut like_it = order[0];
        for &h in &order {
            if key(h) != key(like_it) {
                like_it = h;
            }
            (kind[h as usize], first[h as usize]) = (key(h).0, like_it);
        }
        count.sort_unstable();
        Kinds { order, kind, first, picture: count.iter().fold(0, |p, c| p * 5 + c) }
    }
}

/// What a node held, kind by kind: a column of means x16 for the equity, one for the best value, one for the loss of each
/// action and one for the share of each action.  A column begins with two numbers for a kind that is not there.
struct Seen {
    picture: u16,
    rank: u8,
    actions: usize,
    kinds: Vec<u16>,
    means: Vec<i32>,
}

/// the guess for the first hand of all, x16; and in a column of shares, 256 of 255: not known
const FIRST: i32 = 30 << 4;
const UNKNOWN: i32 = 256 << 4;

impl Seen {
    fn new(picture: u16, rank: u8, actions: usize, kinds: Vec<u16>) -> Seen {
        let column = kinds.len() + 2;
        let mut means = vec![0; (2 + 2 * actions) * column];
        for (i, c) in means.chunks_mut(column).enumerate() {
            c[..2].copy_from_slice(&match i {
                1 => [0, 0],
                _ if i < 2 + actions => [0, FIRST],
                _ => [UNKNOWN, UNKNOWN],
            });
        }
        Seen { picture, rank, actions, kinds, means }
    }

    fn column(&self, i: usize) -> &[i32] {
        let column = self.kinds.len() + 2;
        &self.means[i * column..][..column]
    }

    fn column_mut(&mut self, i: usize) -> &mut [i32] {
        let column = self.kinds.len() + 2;
        &mut self.means[i * column..][..column]
    }
}

/// The hands of a node in the order of their kinds
#[derive(Default)]
struct Sorted {
    /// one per kind, and one after the last
    runs: Vec<Run>,
    /// in that order: a hand's place in the node, and the first of the hands alike to it
    place: Vec<u16>,
    first: Vec<u16>,
}

/// The hands of a kind: where they begin, and what the first of them is guessed from (places in a column of means)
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
        self.runs.clear();
        self.place.clear();
        self.first.clear();
        let mut found: Vec<u16> = Vec::with_capacity(512);
        let mut at = 0;
        for &h in &kinds.order {
            let j = place[h as usize];
            if j < 0 {
                continue;
            }
            let kind = kinds.kind[h as usize];
            if found.last() != Some(&kind) {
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
                self.runs.push(Run { from: self.place.len(), beside, same, up, down, trust });
                found.push(kind);
            }
            self.place.push(j as u16);
            self.first.push(kinds.first[h as usize]);
        }
        self.runs.push(Run { from: self.place.len(), ..Run::default() });
        found
    }
}

const EQUITY: u8 = 0;
const BEST: u8 = 1;
const LOSS: u8 = 2;
const LAST_LOSS: u8 = 3;

/// a mean error x256 in 16 classes, two for every doubling
#[inline(always)]
fn class_of(error: i32) -> usize {
    let e = error as u32 >> 4 | 1;
    let top = 31 - e.leading_zeros();
    (2 * top + (e << 1 >> top & 1)).min(15) as usize
}

/// how much nearer the mean of a kind (x16) comes to each hand of it, in halvings
#[inline(always)]
fn nearer(mean: i32, value: i32, nth: usize) -> i32 {
    mean + ((value * 16 - mean) >> if nth < 3 { 1 } else { 2 })
}

/// One column of a node's values, kind by kind.  `means` are this node's, `seen` those of the node compared with; `free`:
/// which hands have an action without loss.
#[inline(never)]
fn column<C: Coder, const WHAT: u8>(c: &mut C, s: &Sorted, values: &mut [i32], means: &mut [i32], seen: &[i32], errors: &mut [i32; 5], free: &mut [bool]) {
    let mut one = |trust: usize, guess: i32, j: usize| -> i32 {
        let error = class_of(errors[trust]);
        let (low, high) = if WHAT == BEST { (-32_000, 32_000) } else { (0, 255) };
        let (told, value) = (((guess + 8) >> 4).clamp(low, high), values[j]);
        let v = match WHAT {
            EQUITY => told + c.signed(context::EQUITY + 16 * trust + error, value - told),
            BEST => told + c.signed(context::BEST + 16 * trust + error, value - told),
            // one action is without loss: if no other was, the last is
            LAST_LOSS if !free[j] => 0,
            _ => {
                let from = context::LOSS + 68 * (trust + 5 * free[j] as usize);
                let v = if told < 4 {
                    c.number(from + told as usize, value as u32) as i32
                } else {
                    let size = (told >= 6) as usize + (told >= 12) as usize + (told >= 50) as usize;
                    let off = value - told;
                    let far = c.symbol(from + 4 + 16 * size + error, if value == 0 { NO_SIZE } else { signed_size_of(off) });
                    let v = told + c.signed_rest(far, off);
                    if far == NO_SIZE {
                        0
                    } else {
                        v
                    }
                };
                free[j] |= v == 0;
                v
            }
        };
        errors[trust] += (((v * 16 - guess).abs().min(6400) << 4) - errors[trust]) >> 4;
        values[j] = v;
        v
    };
    for (i, w) in s.runs.windows(2).enumerate() {
        let (r, end) = (w[0], w[1].from);
        let mut last = one(r.trust, means[r.up] + seen[r.same] - seen[r.down], s.place[r.from] as usize);
        let mut mean = last * 16;
        for at in r.from + 1..end {
            let alike = s.first[at] == s.first[at - 1];
            last = one(if alike { 4 } else { 3 }, if alike { last * 16 } else { mean }, s.place[at] as usize);
            mean = nearer(mean, last, at - r.from);
        }
        means[i + 2] = mean;
    }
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
/// what an action loses in 5 classes; how often an action is played in 7, and 7: not known
static LOSSES: [u8; 256] = classes(&[1, 2, 4, 12]);
static SHARES: [u8; 257] = classes(&[1, 6, 64, 192, 250, 255, 256]);

/// How often each hand takes each action.  The last one takes what is left of 255.  `seen` is the node compared with.
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn frequencies<C: Coder>(c: &mut C, s: &Sorted, file: &mut [u8], actions: usize, n: usize, played: usize, losses: usize, now: &mut Seen, seen: &Seen) {
    // the contexts of what each action and the least of the later ones lose
    let mut lose = vec![0u16; actions * n];
    let mut least = vec![255u8; n];
    for a in (0..actions - 1).rev() {
        for j in 0..n {
            least[j] = least[j].min(file[losses + (a + 1) * n + j]);
            lose[a * n + j] = 64 * (5 * LOSSES[file[losses + a * n + j] as usize] as u16 + LOSSES[least[j] as usize] as u16);
        }
    }
    let class = |mean: i32| SHARES[((mean + 8) >> 4) as usize % SHARES.len()] as usize;
    let (mut mean, mut before) = ([0; ACTIONS], [0; ACTIONS]);
    for (i, w) in s.runs.windows(2).enumerate() {
        let (r, end) = (w[0], w[1].from);
        for a in 0..actions {
            mean[a] = now.column(2 + actions + a)[r.beside];
            before[a] = class(seen.column(2 + actions + a)[r.same]);
        }
        for at in r.from..end {
            let (j, nth) = (s.place[at] as usize, at - r.from);
            if nth > 0 {
                let last = s.place[at - 1] as usize;
                let is = |a: usize, j: usize| file[played + a * n + j];
                let (pure, alike) = ((0..actions).any(|a| is(a, last) == 255), s.first[at] == s.first[at - 1]);
                if c.flag(context::LIKEWISE + 2 * alike as usize + pure as usize, C::WRITES && (0..actions).all(|a| is(a, j) == is(a, last))) {
                    for a in 0..actions {
                        let v = file[played + a * n + last];
                        file[played + a * n + j] = v;
                        mean[a] = nearer(mean[a], v as i32, nth);
                    }
                    continue;
                }
            }
            let mut left = 255;
            for a in 0..actions {
                let to = &mut file[played + a * n + j];
                let v = if a + 1 == actions || left == 0 {
                    left
                } else {
                    let v = (*to as i32).min(left);
                    // all that is left, nothing, or how far from the nearer of the two
                    let top = 2 * v > left;
                    let off = (if top { left - v } else { v } - 1) as u32;
                    let which = if v == left { 0 } else if v == 0 { 1 } else { 2 + 2 * size_of(off) + top as usize };
                    match c.symbol(context::PLAYED + lose[a * n + j] as usize + 8 * class(mean[a]) + before[a], which) {
                        0 => left,
                        1 => 0,
                        size => {
                            let off = 1 + c.rest(size / 2 - 1, off) as i32;
                            if size % 2 == 1 {
                                left - off
                            } else {
                                off
                            }
                        }
                    }
                };
                *to = v as u8;
                left -= v;
                mean[a] = if nth == 0 { v * 16 } else { nearer(mean[a], v, nth) };
            }
        }
        for a in 0..actions {
            now.column_mut(2 + actions + a)[i + 2] = mean[a];
        }
    }
}

/// An action that a player took since the turn card
struct Taken<'a> {
    place: &'a [i16],
    weights: &'a [u8],
    /// per action, how often the hands that are there play it; and which is the one taken
    played: Vec<&'a [u8]>,
    action: usize,
    /// what the ranges told about it (`Decision::exact`), if they told anything
    exact: &'a [f64],
}

impl<'a> Taken<'a> {
    fn new(d: &'a Decision, action: usize, file: &'a [u8]) -> Taken<'a> {
        let n = d.hands.len();
        Taken { place: &d.place, weights: &file[d.weights..][..n], played: file[d.played..][..d.actions * n].chunks(n.max(1)).collect(), action, exact: &d.exact }
    }

    /// how often hand `i` plays the action in 255ths, and exactly if that is known: told, or what the other actions
    /// leave if those are told
    #[inline(always)]
    fn of(&self, i: usize) -> (u8, Option<f64>) {
        let j = self.place[i] as usize;
        let f = self.played[self.action][j];
        if self.exact.is_empty() {
            return (f, None);
        }
        let told = self.exact[self.action * NC + i];
        if told >= 0.0 {
            return (f, Some(told));
        }
        if f == 0 || f == 255 {
            return (f, None);
        }
        let mut left = 1.0;
        for (b, played) in self.played.iter().enumerate().filter(|&(b, _)| b != self.action) {
            let told = self.exact[b * NC + i];
            if told < 0.0 && played[j] != 0 {
                return (f, None);
            }
            left -= if told < 0.0 { 0.0 } else { told };
        }
        (f, Some(if left > 0.0 { left } else { 0.0 }))
    }
}

/// What the actions that a player took since the turn card leave of a hand
struct Left {
    /// the product of the frequencies that the ranges told
    known: f64,
    /// how many they did not tell; the least and the most that the product of these can be; the last of them, and
    /// whether that is 0 in 8 bits
    open: usize,
    low: f64,
    high: f64,
    which: usize,
    rare: bool,
    /// an action played 255 of 255 that they did not tell: taken for 1
    pure: Option<usize>,
}

impl Left {
    /// of hand `i`, which is there at every one of them
    #[inline(always)]
    fn of(own: &[Taken], i: usize) -> Left {
        const STEP: f64 = 1.0 / 255.0;
        let mut left = Left { known: 1.0, open: 0, low: 1.0, high: 1.0, which: 0, rare: false, pure: None };
        for (z, taken) in own.iter().enumerate() {
            match taken.of(i) {
                (_, Some(exact)) => left.known *= exact,
                (255, None) => left.pure = Some(z),
                (f, None) => {
                    left.open += 1;
                    left.low *= if f == 0 { 0.0 } else { (f as f64 - 0.5) * STEP };
                    left.high *= (f as f64 + 0.5) * STEP;
                    (left.which, left.rare) = (z, f == 0);
                }
            }
        }
        left
    }

    /// The value of a hand whose share of the deal is known: `of` times what the open frequencies leave
    #[inline(always)]
    fn value<C: Coder>(&self, c: &mut C, of: f64, value: i32) -> i32 {
        if self.open == 1 && self.rare {
            return c.number(context::RARE + steps_class(of / 510.0), value as u32) as i32;
        }
        if self.open > 0 {
            let high = (of * self.high + 0.02).floor().min(65_535.0) as i32;
            let low = ((of * self.low - 0.02).ceil() as i32).clamp(0, high);
            let (several, width) = ((self.open > 1) as usize, high - low + 1);
            let within = context::WITHIN + 12 * several + steps_class(width as f64);
            if c.flag(within, (low..=high).contains(&value)) {
                return low + c.below(width as u32, (value - low) as u32) as i32;
            }
            let off = c.signed(context::OUTSIDE + several, if value > high { value - high } else { value - low });
            return if off > 0 { high + off } else { low + off };
        }
        let guess = (of + 0.5).floor().min(65_535.0) as i32;
        guess + c.signed(if self.pure.is_some() { context::PURE } else { context::KNOWN }, value - guess)
    }
}

/// a number of steps in 12 classes
#[inline(always)]
fn steps_class(x: f64) -> usize {
    match x {
        _ if x < 0.5 => 0,
        _ if x < 1.0 => 1,
        _ => 33 - (x.min(1023.0) as u32).leading_zeros() as usize,
    }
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
        let (lines, way, taken) = (vec![Line::default()], Vec::new(), Vec::new());
        let (values, free) = (vec![0; NC], vec![false; NC]);
        let mut w = Walk { c, file, at: NODES, id: 0, flop, hands, kinds, lines, way, taken, deal: Default::default(), sorted: Sorted::default(), values, free };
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
                if player > 1 || !(1..=ACTIONS).contains(&edges) || spot.depth >= DEPTH {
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
                self.file[head + i] = if self.c.flag(context::AS_GUESSED, is == guess) { guess } else { self.c.bits(8, is as u32) as u8 };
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
            let end = self.c.symbol(context::END + before.ends.get(e).copied().unwrap_or(5), code as usize).min(5);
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
        let bits = if self.c.flag(context::FAR + which, off.unsigned_abs() > 65_535) { self.c.bits(32, is) } else { guess.wrapping_add_signed(self.c.signed(context::STEPS + which, off)) };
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
                self.lines.push(Line::default());
                self.lines[line].next.push(new);
            }
            let d = &mut self.way[spot.depth];
            let n = d.hands.len();
            let (weights, played) = (&self.file[d.weights..][..n], &self.file[d.played + a * n..][..n]);
            d.goes_on.clear();
            d.goes_on.extend(weights.iter().zip(played).map(|(&w, &f)| (w as i32 * f as i32 * 257 + 128) >> 8));
            self.taken.push((spot.depth, a));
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
        self.lines.push(Line::default());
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
            self.node(below, Spot { turn: card, ..spot })?;
            dealt.push((card, at..self.at, id));
        }
        self.lines.truncate(below);
        self.taken = taken;
        Ok(())
    }

    /// A decision: who is there and with what weight, the equity, how often each action is played, the best value and
    /// what each action loses.  The frequencies come last here: they follow from the losses.
    fn decision(&mut self, line: usize, spot: Spot, head: usize, player: usize, actions: usize) -> Done {
        let mut l = take(&mut self.lines[line]);
        if self.way.len() == spot.depth {
            self.way.push(Decision::default());
        }
        let mut d = take(&mut self.way[spot.depth]);
        (d.player, d.actions, d.weights) = (player, actions, self.at + SET);
        d.exact.clear();
        self.there(&mut d, &mut l, spot.turn, spot.last[player])?;
        let n = d.hands.len();
        let equity = d.weights + n;
        d.played = equity + n;
        let best = d.played + actions * n;
        let losses = best + 2 * n;
        self.at = losses + actions * n;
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
        l.errors.resize(2 + actions, [8 << 8; 5]);

        let (c, s, file, values, free) = (&mut self.c, &self.sorted, &mut *self.file, &mut self.values[..n], &mut self.free[..n]);
        let bytes = |values: &mut [i32], file: &[u8]| values.iter_mut().zip(file).for_each(|(v, &b)| *v = b as i32);
        bytes(values, &file[equity..]);
        column::<C, EQUITY>(c, s, values, now.column_mut(0), seen.column(0), &mut l.errors[0], free);
        file[equity..].iter_mut().zip(&*values).for_each(|(b, &v)| *b = v as u8);

        values.iter_mut().zip(file[best..].chunks_exact(2)).for_each(|(v, b)| *v = i16::from_le_bytes([b[0], b[1]]) as i32);
        column::<C, BEST>(c, s, values, now.column_mut(1), seen.column(1), &mut l.errors[1], free);
        file[best..].chunks_exact_mut(2).zip(&*values).for_each(|(b, &v)| b.copy_from_slice(&(v as i16).to_le_bytes()));

        free.fill(false);
        for a in 0..actions {
            let loss = losses + a * n..losses + (a + 1) * n;
            if a == 0 && file[head + 16] == 0 {
                // a fold loses the best value and what is in the pot already
                let paid = f32_at(file, head + 1 + 4 * player);
                let guess = |best: i32| encode_loss(best as f32 / 64.0 + paid);
                let all = c.flag(context::FOLD, C::WRITES && file[loss.clone()].iter().zip(&*values).all(|(&b, &v)| b == guess(v)));
                for ((b, &v), free) in file[loss].iter_mut().zip(&*values).zip(&mut *free) {
                    let guess = guess(v);
                    *b = if all { guess } else { (guess as i32 + c.signed(context::FOLD + 1, *b as i32 - guess as i32)) as u8 };
                    *free = *b == 0;
                }
                continue;
            }
            bytes(values, &file[loss.clone()]);
            let (means, seen) = (now.column_mut(2 + a), seen.column(2 + a));
            if a + 1 == actions {
                column::<C, LAST_LOSS>(c, s, values, means, seen, &mut l.errors[2 + a], free);
            } else {
                column::<C, LOSS>(c, s, values, means, seen, &mut l.errors[2 + a], free);
            }
            file[loss].iter_mut().zip(&*values).for_each(|(b, &v)| *b = v as u8);
        }
        frequencies(c, s, file, actions, n, d.played, losses, &mut now, &seen);
        l.seen.push(now);
        self.way[spot.depth] = d;
        self.lines[line] = l;
        Ok(())
    }

    /// The hands of the player who acts and their weights: what `last`, the player's last decision, left of them
    fn there(&mut self, d: &mut Decision, l: &mut Line, turn: u8, last: usize) -> Done {
        let set = self.at;
        if d.weights > self.file.len() {
            return Err(SHORT);
        }
        let count: u32 = self.file[set..d.weights].iter().map(|b| b.count_ones()).sum();
        if d.weights + count as usize > self.file.len() {
            return Err(SHORT);
        }
        d.hands.clear();
        d.place.clear();
        d.place.resize(NC, -1);
        let was = take(&mut l.weights);
        // a hand that holds the turn card tells nothing about the next one
        l.weights = (0..NC as u16).map(|h| if holds(h, turn) { -2 } else { -1 }).collect();
        let mut one = |c: &mut C, file: &mut [u8], h: u16, there: usize, context: usize, guess: i32| -> Option<i32> {
            let (i, n) = (h as usize, d.hands.len());
            if !c.flag(there, file[set + i / 8] >> (i % 8) & 1 == 1) {
                return None;
            }
            let v = guess + c.signed(context, if C::WRITES { file[d.weights + n] as i32 - guess } else { 0 });
            file[set + i / 8] |= 1 << (i % 8);
            *file.get_mut(d.weights + n)? = v as u8;
            (d.place[i], l.weights[i]) = (n as i16, v as i16);
            d.hands.push(h);
            Some(v)
        };
        if last == NONE {
            // a first decision: as the hand before
            let mut before = None;
            for &h in self.hands.iter().filter(|&&h| !holds(h, turn)) {
                let there = context::THERE + 18 + before.is_some() as usize;
                before = one(&mut self.c, self.file, h, there, context::WEIGHT + 24, before.unwrap_or(0));
            }
        } else {
            let from = &self.way[last];
            for (&h, &x) in from.hands.iter().zip(&from.goes_on).filter(|(&h, _)| !holds(h, turn)) {
                let was = was.get(h as usize).copied().unwrap_or(-2) as i32;
                // the solver leaves out hands below 1 %: 2.55 of 255
                let expected = [256, 512, 614, 691, 819].iter().filter(|&&bound| x >= bound).count();
                let there = context::THERE + 3 * expected + (was + 2).min(2) as usize;
                let guess = (x + 128) >> 8;
                let size = (guess >= 8) as usize + (guess >= 40) as usize + (guess >= 255) as usize;
                let off = if was < 0 { 5 } else { (was - guess).clamp(-2, 2) + 2 } as usize;
                one(&mut self.c, self.file, h, there, context::WEIGHT + 4 * off + size, guess);
            }
        }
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

            let taken: Vec<(usize, usize)> = self.taken.iter().copied().filter(|&(z, _)| self.way[z].player == player).collect();
            let own: Vec<Taken> = taken.iter().map(|&(z, a)| Taken::new(&self.way[z], a, self.file)).collect();
            // what this range tells about them: which, the hand, and how often it plays the action
            let mut told: Vec<(usize, u16, f64)> = Vec::new();
            let mut deal = take(&mut self.deal[player]);
            let mut now = take(&mut l.ranges[player]);
            now.resize(NC, -1);
            let mut back = false;

            // hands that the range does not have: said once for all, or for sixteen at a time
            deal.never.iter().for_each(|&h| now[h as usize] = 0);
            if !deal.never.is_empty() && !self.c.flag(context::NEVER, C::WRITES && deal.never.iter().all(|&h| value(h) == 0)) {
                for some in deal.never.chunks(16) {
                    if self.c.flag(context::NEVER + 1, C::WRITES && some.iter().all(|&h| value(h) == 0)) {
                        continue;
                    }
                    for &h in some {
                        let v = self.c.number(context::NEVER + 2, value(h) as u32) as i32;
                        now[h as usize] = v;
                        if v > 0 {
                            deal.share[h as usize] = -1.0;
                            back = true;
                        }
                    }
                }
            }
            for &h in &deal.hands {
                let i = h as usize;
                if holds(h, turn) {
                    now[i] = -1;
                    continue;
                }
                let (was, share) = (now[i], deal.share[i]);
                if own.last().is_some_and(|last| last.place[i] < 0) {
                    // not at the player's last decision: next to nothing
                    let size = (was + 1).min(1) + (was > 0) as i32 + (was >= 4) as i32 + (was >= 16) as i32 + (was >= 64) as i32 + (was >= 256) as i32;
                    let of = if share < 0.0 { 0 } else if share < 0.01 { 1 } else { 2 };
                    let guess = was.max(0);
                    now[i] = guess + self.c.signed(context::GONE + 3 * size as usize + of, value(h) - guess);
                    if share < 0.0 && now[i] == 0 {
                        deal.share[i] = 0.0;
                        back = true;
                    }
                    continue;
                }
                let like = self.kinds[turn as usize % 4].first[i];
                if like != h && self.c.flag(context::ALIKE, C::WRITES && value(h) == now[like as usize]) {
                    now[i] = now[like as usize];
                    continue;
                }
                let left = Left::of(&own, i);
                let v = if share < 0.0 {
                    let weight = own.first().map_or(0.0, |first| first.weights[first.place[i] as usize] as f64 / 255.0);
                    let most = left.known * (left.low + left.high) / 2.0 * steps;
                    let guess = (weight * most + 0.5).floor().min(65_535.0) as i32;
                    guess + self.c.signed(context::NEW + steps_class(most / 510.0), value(h) - guess)
                } else {
                    left.value(&mut self.c, share * left.known * steps, value(h))
                };
                now[i] = v;
                if steps == 0.0 {
                    continue;
                }
                // what it tells
                let part = v as f64 / steps;
                if share < 0.0 {
                    if left.open == 0 && left.known > 0.02 {
                        deal.share[i] = part / left.known;
                    } else if v == 0 && left.known * left.high > 0.5 {
                        deal.share[i] = 0.0;
                    }
                    back |= deal.share[i] == 0.0;
                } else if share > 0.0 && left.known > 0.0 {
                    let which = match left.open {
                        0 => left.pure,
                        1 => Some(left.which),
                        _ => None,
                    };
                    if let Some(z) = which {
                        let exact = part / (share * left.known);
                        told.push((z, h, if exact < 1.0 { exact } else { 1.0 }));
                    }
                }
            }
            for (z, h, exact) in told {
                let d = &mut self.way[taken[z].0];
                d.exact.resize(d.actions * NC, -1.0);
                d.exact[taken[z].1 * NC + h as usize] = exact;
            }
            if back {
                (deal.never, deal.hands) = self.hands.iter().partition(|&&h| deal.share[h as usize] == 0.0);
            }
            if !C::WRITES {
                for &h in self.hands.iter().filter(|&&h| now[h as usize] > 0 && !holds(h, turn)) {
                    self.file[set + h as usize / 8] |= 1 << (h % 8);
                    self.file.get_mut(at..at + 2).ok_or(SHORT)?.copy_from_slice(&(now[h as usize] as u16).to_le_bytes());
                    at += 2;
                }
            }
            self.at = at;
            self.deal[player] = deal;
            l.ranges[player] = now;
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
