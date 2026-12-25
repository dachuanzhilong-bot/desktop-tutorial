//! Numbers written with as few bits as their shares allow (REFACTOR_PLAN 6-4; the bytes are in `docs/03`, `TSPK`).
//!
//! * A number comes with a context: what is known about it.  Contexts that are alike share a list; every list has its own
//!   table of shares: how often each size of number is in it.
//! * A number is a symbol for its size and sign and, from 5 up, the bits below its first two as they are.
//! * The symbols are digits of long numbers (rANS): the lowest digits say which symbol comes next, and taking it off is
//!   one look into the table and one multiplication.  There are `TURNS` such long numbers that take turns, so a processor
//!   can be at several symbols at a time.
//! * The reader takes all lists apart before anything else.  What then guesses the numbers only picks up the next one of
//!   the right list: mixed with the guessing, the same work took twice as long.

/// One side of the work: the `Writer` notes what it is given, the `Reader` gives it back.  A routine written for both
/// passes the true number when it writes and gets the true number back either way (`WRITES`: is there one to pass?).
pub(crate) trait Coder {
    const WRITES: bool;

    /// a number of 16 bits with a sign; the lowest is `NOTHING`
    fn number(&mut self, context: usize, number: i32) -> i32;

    #[inline(always)]
    fn flag(&mut self, context: usize, value: bool) -> bool {
        self.number(context, value as i32) == 1
    }
}

/// no number
pub(crate) const NOTHING: i32 = i16::MIN as i32;

/// Symbols: 0, `NOTHING`, then for every size of the distance from 0 up and down.  The distances 1 to 4 have a size of
/// their own, then there are two for every doubling (5-6, 7-8, 9-12, 13-16 ...).
const SYMBOLS: usize = 62;

/// the lowest number of each symbol, and how many bits say which one it is
const SIZES: [(i32, u32); SYMBOLS] = {
    let mut t = [(0, 0); SYMBOLS];
    t[1].0 = NOTHING;
    let mut s = 2;
    while s < SYMBOLS {
        let size = s / 2 - 1;
        let n = if size < 4 { 0 } else { size as u32 / 2 - 1 };
        let least = 1 + if size < 4 { size as i32 } else { (2 | (size as i32 & 1)) << n };
        t[s] = (if s % 2 == 0 { least } else { 1 - least - (1 << n) }, n);
        s += 1;
    }
    t
};

fn symbol_of(number: i32) -> usize {
    match number {
        0 => 0,
        NOTHING => 1,
        _ => {
            let less = number.unsigned_abs() - 1;
            let top = 31 - (less | 1).leading_zeros();
            let size = if less < 4 { less } else { 2 * top + (less >> (top - 1) & 1) };
            2 + 2 * size as usize + (number < 0) as usize
        }
    }
}

/// the shares of a table are parts of 2^11
const SHARE_BITS: u32 = 11;
const WHOLE: u32 = 1 << SHARE_BITS;
/// how many long numbers take turns; they are at least `LEAST` and take in 32 bits when they are less
const TURNS: usize = 4;
const LEAST: u64 = 1 << 31;
/// lists at most (a context's list is one byte in the file)
const LISTS: usize = 128;
/// bits: what a list takes in the file, and by how much a context may miss the nearest list before it starts its own
const LIST_COST: f64 = 220.0;
const MISFIT: f64 = 20.0;

type Counts = [u32; SYMBOLS];

/// Bits one after the other, the lowest first
#[derive(Default)]
struct Bits {
    bytes: Vec<u8>,
    n: usize,
}

impl Bits {
    fn put(&mut self, n: u32, value: u32) {
        for i in 0..n {
            if self.n.is_multiple_of(8) {
                self.bytes.push(0);
            }
            self.bytes[self.n / 8] |= ((value >> i & 1) as u8) << (self.n % 8);
            self.n += 1;
        }
    }

    /// a number and how many bits it has
    fn put_long(&mut self, value: u32) {
        let n = 32 - value.leading_zeros();
        self.put(5, n);
        self.put(n.saturating_sub(1), value);
    }

    fn take(&mut self, n: u32) -> u32 {
        (0..n).fold(0, |v, i| {
            let bit = self.bytes.get(self.n / 8).map_or(0, |b| b >> (self.n % 8) & 1);
            self.n += 1;
            v | (bit as u32) << i
        })
    }

    fn take_long(&mut self) -> u32 {
        match self.take(5) {
            0 => 0,
            n => 1 << (n - 1) | self.take(n - 1),
        }
    }
}

pub(crate) struct Writer {
    contexts: usize,
    numbers: Vec<(u16, i16)>,
}

impl Writer {
    pub(crate) fn new(contexts: usize) -> Writer {
        Writer { contexts, numbers: Vec::new() }
    }

    /// how many lists | the list of every context | per list its shares and how many numbers it has | the long numbers
    pub(crate) fn finish(self) -> Vec<u8> {
        let mut counts = vec![[0; SYMBOLS]; self.contexts];
        for &(c, v) in &self.numbers {
            counts[c as usize][symbol_of(v as i32)] += 1;
        }
        let (list_of, tables) = share_lists(&counts);
        let shares: Vec<Counts> = tables.iter().map(shares).collect();
        let mut lists = vec![Vec::new(); tables.len()];
        for &(c, v) in &self.numbers {
            lists[list_of[c as usize] as usize].push(v as i32);
        }
        let mut head = Bits::default();
        for (f, list) in shares.iter().zip(&lists) {
            let last = f.iter().rposition(|&x| x > 0).expect("a list that is used");
            head.put(6, last as u32);
            // the last one's share is what is left of the whole
            f[..last].iter().for_each(|&x| head.put_long(x));
            head.put_long(list.len() as u32);
        }

        // from the last symbol to the first: the reader takes them off in the other order
        let mut long = [LEAST; TURNS];
        let mut words: Vec<u32> = Vec::new();
        let mut turn = self.numbers.len();
        for (f, list) in shares.iter().zip(&lists).rev() {
            let mut before = [0; SYMBOLS];
            (1..SYMBOLS).for_each(|s| before[s] = before[s - 1] + f[s - 1]);
            for &v in list.iter().rev() {
                turn -= 1;
                let x = &mut long[turn % TURNS];
                let s = symbol_of(v);
                let (share, (least, n)) = (f[s] as u64, SIZES[s]);
                if *x >= share << (63 - SHARE_BITS - n) {
                    words.push(*x as u32);
                    *x >>= 32;
                }
                let y = *x << n | (v - least) as u64;
                *x = (y / share) << SHARE_BITS | (y % share + before[s] as u64);
            }
        }
        words.extend(long.iter().rev().flat_map(|&x| [x as u32, (x >> 32) as u32]));

        let mut out = vec![tables.len() as u8];
        out.extend(list_of);
        out.extend(head.bytes);
        out.extend(words.iter().rev().flat_map(|w| w.to_le_bytes()));
        out
    }
}

impl Coder for Writer {
    const WRITES: bool = true;

    fn number(&mut self, context: usize, number: i32) -> i32 {
        assert!(context < self.contexts && i16::try_from(number).is_ok(), "context {context}, number {number}");
        self.numbers.push((context as u16, number as i16));
        number
    }
}

/// the bits that the symbols counted take with the best shares
fn cost(c: &Counts) -> f64 {
    let all = c.iter().sum::<u32>() as f64;
    c.iter().filter(|&&x| x > 0).map(|&x| x as f64 * (all / x as f64).log2()).sum()
}

fn add(a: &mut Counts, b: &Counts) {
    a.iter_mut().zip(b).for_each(|(x, y)| *x += y);
}

/// the bits that two tables made one cost
fn apart(a: &Counts, b: &Counts) -> f64 {
    let mut both = *a;
    add(&mut both, b);
    cost(&both) - cost(a) - cost(b)
}

/// Contexts that are alike get one list: the list of every context, and the symbols of every list.
fn share_lists(counts: &[Counts]) -> (Vec<u8>, Vec<Counts>) {
    let used: Vec<usize> = (0..counts.len()).filter(|&i| counts[i].iter().any(|&x| x > 0)).collect();
    // start with the context used most, then always take the one that fits its nearest table worst
    let mut near = vec![(f64::INFINITY, 0); counts.len()];
    let mut tables: Vec<Counts> = Vec::new();
    let mut next = used.iter().copied().max_by_key(|&i| counts[i].iter().sum::<u32>());
    while let Some(i) = next {
        for &j in &used {
            let bits = apart(&counts[i], &counts[j]);
            if bits < near[j].0 {
                near[j] = (bits, tables.len());
            }
        }
        tables.push(counts[i]);
        let worst = used.iter().copied().max_by(|&a, &b| near[a].0.total_cmp(&near[b].0));
        next = worst.filter(|&j| tables.len() < LISTS && near[j].0 > MISFIT);
    }
    let sum_up = |tables: &mut Vec<Counts>, near: &[(f64, usize)]| {
        tables.iter_mut().for_each(|t| *t = [0; SYMBOLS]);
        used.iter().for_each(|&i| add(&mut tables[near[i].1], &counts[i]));
    };
    sum_up(&mut tables, &near);
    for round in 0..4 {
        // tables that are not worth their place, into the one that is nearest
        if round == 2 {
            while let Some((bits, a, b)) = (0..tables.len()).flat_map(|b| (0..b).map(move |a| (a, b))).map(|(a, b)| (apart(&tables[a], &tables[b]), a, b)).min_by(|x, y| x.0.total_cmp(&y.0)) {
                if bits > LIST_COST {
                    break;
                }
                let t = tables.swap_remove(b);
                add(&mut tables[a], &t);
            }
        }
        // each context to the table it takes the fewest bits with
        let bits: Vec<[f64; SYMBOLS]> = tables
            .iter()
            .map(|t| {
                let all = t.iter().sum::<u32>() as f64;
                t.map(|x| if x > 0 { (all / x as f64).log2() } else { 40.0 })
            })
            .collect();
        for &i in &used {
            let with = |t: &[f64; SYMBOLS]| counts[i].iter().zip(t).map(|(&x, b)| x as f64 * b).sum::<f64>();
            near[i] = bits.iter().map(with).enumerate().map(|(t, c)| (c, t)).min_by(|a, b| a.0.total_cmp(&b.0)).expect("a table");
        }
        sum_up(&mut tables, &near);
    }
    // a table may have lost all of its contexts
    let mut number = vec![0u8; tables.len()];
    let mut kept = Vec::new();
    for (n, t) in number.iter_mut().zip(tables) {
        *n = kept.len() as u8;
        if t.iter().any(|&x| x > 0) {
            kept.push(t);
        }
    }
    let mut list_of = vec![0; counts.len()];
    used.iter().for_each(|&i| list_of[i] = number[near[i].1]);
    (list_of, kept)
}

/// the shares of the symbols counted, as parts of `WHOLE`; at least 1 for a symbol that occurs
fn shares(c: &Counts) -> Counts {
    let all = c.iter().sum::<u32>() as u64;
    let mut f = c.map(|x| if x == 0 { 0 } else { ((x as u64 * WHOLE as u64 + all / 2) / all).max(1) as u32 });
    // the rounding is made up for where it costs least
    loop {
        let sum: u32 = f.iter().sum();
        if sum == WHOLE {
            return f;
        }
        let to = |x: u32| if sum < WHOLE { x + 1 } else { x - 1 };
        let loss = |i: &usize| c[*i] as f64 * (f[*i] as f64 / to(f[*i]) as f64).ln();
        let best = (0..SYMBOLS).filter(|&i| c[i] > 0 && to(f[i]) > 0).min_by(|a, b| loss(a).total_cmp(&loss(b))).expect("a symbol");
        f[best] = to(f[best]);
    }
}

/// more numbers than any flop file has
const MOST: usize = 1 << 26;

pub(crate) struct Reader {
    /// the list of every context
    list_of: Vec<u8>,
    /// the lists one after the other, and where the next number of each is
    numbers: Vec<i16>,
    next: [u32; 256],
}

impl Reader {
    pub(crate) fn new(contexts: usize, bytes: &[u8]) -> Result<Reader, &'static str> {
        const SHORT: &str = "the file is cut short";
        let (list_of, rest) = bytes.split_at_checked(1 + contexts).ok_or(SHORT)?;
        // no head is longer than this
        let mut head = Bits { bytes: rest[..rest.len().min(1 << 15)].to_vec(), n: 0 };
        let mut lists = Vec::new();
        for _ in 0..list_of[0] {
            let last = head.take(6) as usize;
            let mut shares = [0; SYMBOLS];
            let mut left = WHOLE;
            for share in shares.get_mut(..last).ok_or("a symbol that does not exist")? {
                *share = head.take_long();
                left = left.checked_sub(*share).ok_or("the shares of a list do not add up")?;
            }
            *shares.get_mut(last).ok_or("a symbol that does not exist")? = left;
            lists.push((shares, head.take_long() as usize));
        }
        let all: usize = lists.iter().map(|l| l.1).sum();
        if all > MOST || rest.len() < head.n.div_ceil(8) {
            return Err(SHORT);
        }
        let words = rest[head.n.div_ceil(8)..].chunks_exact(4);
        let mut words = words.map(|w| u32::from_le_bytes(w.try_into().expect("four bytes")) as u64);
        let mut long = [(); TURNS].map(|_| words.next().unwrap_or(0) << 32 | words.next().unwrap_or(0));

        let mut r = Reader { list_of: list_of[1..].to_vec(), numbers: vec![0; all], next: [all as u32; 256] };
        let mut from = 0;
        for (next, (shares, count)) in r.next.iter_mut().zip(lists) {
            *next = from as u32;
            take_off(&mut r.numbers[from..from + count], &shares, &mut long, &mut words);
            from += count;
        }
        Ok(r)
    }
}

/// The numbers of a list off the long numbers, which take in more words when they get short
#[inline(never)]
fn take_off(list: &mut [i16], shares: &Counts, long: &mut [u64; TURNS], words: &mut impl Iterator<Item = u64>) {
    // least number << 48 | bits that say which << 24 | share << 11 | how far into its share this one is
    let mut table = [0u64; WHOLE as usize];
    let mut at = 0;
    for (&share, &(least, n)) in shares.iter().zip(&SIZES) {
        for i in 0..share {
            table[at] = (least as u64) << 48 | (n as u64) << 24 | (share << SHARE_BITS | i) as u64;
            at += 1;
        }
    }
    let mut one = |x: &mut u64| {
        let e = table[(*x % WHOLE as u64) as usize];
        let y = (e >> SHARE_BITS & 0xfff) * (*x >> SHARE_BITS) + e % WHOLE as u64;
        let n = e >> 24 & 15;
        *x = y >> n;
        if *x < LEAST {
            *x = *x << 32 | words.next().unwrap_or(0);
        }
        (e >> 48) as i16 + (y & ((1 << n) - 1)) as i16
    };
    let mut turns = list.chunks_exact_mut(TURNS);
    for numbers in &mut turns {
        numbers.iter_mut().zip(&mut *long).for_each(|(v, x)| *v = one(x));
    }
    turns.into_remainder().iter_mut().zip(&mut *long).for_each(|(v, x)| *v = one(x));
    long.rotate_left(list.len() % TURNS);
}

impl Coder for Reader {
    const WRITES: bool = false;

    #[inline(always)]
    fn number(&mut self, context: usize, _: i32) -> i32 {
        let next = &mut self.next[self.list_of[context] as usize];
        let at = *next as usize;
        *next += 1;
        self.numbers.get(at).copied().unwrap_or(0) as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    /// what the flop files are made of: small numbers of either sign whose size follows the ones before, counts, flags,
    /// and numbers that may be missing
    fn mixed<C: Coder>(c: &mut C, want: &[(i32, i32, bool, i32)]) -> Vec<(i32, i32, bool, i32)> {
        let mut near = 0;
        want.iter()
            .map(|&(a, b, f, u)| {
                let a = c.number(near, a);
                near = (near + a.unsigned_abs() as usize) / 2 % 40;
                let b = c.number(40 + near % 3, b);
                (a, b, c.flag(50 + b.clamp(0, 4) as usize, f), c.number(55 + near % 5, u))
            })
            .collect()
    }

    fn sample(n: usize) -> Vec<(i32, i32, bool, i32)> {
        let mut r = Rng::new(7);
        (0..n)
            .map(|_| {
                let size = 1 << (r.below(4) * r.below(5));
                let b = r.below(size) as i32;
                (r.below(size) as i32 - size as i32 / 2, b, r.below(10) == 0, if r.below(3) == 0 { NOTHING } else { b - 2 })
            })
            .collect()
    }

    #[test]
    fn what_is_written_comes_back() {
        for n in [0, 1, 2, 100, 50_000] {
            let want = sample(n);
            let mut w = Writer::new(60);
            assert_eq!(mixed(&mut w, &want), want, "the writer gives its numbers back");
            let bytes = w.finish();
            let hidden = vec![(0, 0, false, 0); n];
            assert!(mixed(&mut Reader::new(60, &bytes).unwrap(), &hidden) == want, "{n} times");
        }
    }

    #[test]
    fn numbers_of_every_size() {
        let all: Vec<i32> = (i16::MIN as i32..=i16::MAX as i32).collect();
        for &v in &all {
            let (least, n) = SIZES[symbol_of(v)];
            assert!((least..least + (1 << n)).contains(&v), "{v}: from {least}, {n} bits");
        }
        let mut w = Writer::new(1);
        all.iter().for_each(|&v| assert_eq!(w.number(0, v), v));
        let bytes = w.finish();
        let mut r = Reader::new(1, &bytes).unwrap();
        assert!(all.iter().all(|&v| r.number(0, 0) == v));
    }

    /// shares 1/2, 1/4, 1/8 ... take 2 bits a symbol; the tables and the rest must stay below 2% of that
    #[test]
    fn it_takes_as_many_bits_as_the_shares_say() {
        let mut r = Rng::new(3);
        let mut w = Writer::new(1);
        let n = 100_000;
        for _ in 0..n {
            // 0, 1, -1, 2, -2, 3, -3 and 4 have symbols of their own
            let i = (r.next_u64() | 1 << 7).trailing_zeros() as i32;
            w.number(0, if i % 2 == 0 { -i / 2 } else { i / 2 + 1 });
        }
        let bits = w.finish().len() as f64 * 8.0 / n as f64;
        assert!((1.96..2.03).contains(&bits), "{bits:.3} bits a symbol");
    }

    /// 2,000 contexts of two kinds: two lists, not 2,000
    #[test]
    fn contexts_that_are_alike_share_a_list() {
        let mut r = Rng::new(5);
        let mut w = Writer::new(2000);
        for i in 0..60_000 {
            w.number(i % 2000, if i % 2 == 0 { 0 } else { 3 + r.below(2) as i32 });
        }
        // half of the symbols are sure (0 bits), half take 1 bit: 3,750 bytes; the contexts' lists take one byte each
        let size = w.finish().len();
        assert!(size < 3750 + 2000 + 300, "{size} bytes");
    }

    #[test]
    fn bytes_that_are_cut_short_are_refused() {
        let mut w = Writer::new(60);
        mixed(&mut w, &sample(100));
        let bytes = w.finish();
        for n in [0, 10, 62] {
            assert!(Reader::new(60, &bytes[..n]).is_err(), "{n} bytes");
        }
    }
}
