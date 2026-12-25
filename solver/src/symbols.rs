//! Symbols written with as few bits as their shares allow (REFACTOR_PLAN 6-4; the bytes are in `docs/03`, `TSPK`).
//!
//! * A symbol comes with a context: what is known about it.  The writer counts the symbols of every context, lets
//!   contexts that are alike share a table of shares, and puts the tables in front, so the reader has nothing to learn:
//!   one look into a table and one multiplication a symbol (rANS: the symbols are one long number whose lowest digits
//!   say which symbol comes next).
//! * A number is a symbol for its size and, from 4 up, the bits below its first two as they are.
//! * The reader has no jumps that depend on what it reads: a wrongly guessed jump would cost more than all the rest.

/// One side of the work: the `Writer` notes what it is given, the `Reader` gives it back.  A routine written for both
/// passes the true value when it writes and gets the true value back either way (`WRITES`: is there one to pass?).
pub(crate) trait Coder {
    const WRITES: bool;

    /// one of `SYMBOLS` symbols
    fn symbol(&mut self, context: usize, symbol: usize) -> usize;

    /// `n` bits (up to 32) that nothing is known about
    fn bits(&mut self, n: u32, value: u32) -> u32;

    #[inline(always)]
    fn flag(&mut self, context: usize, value: bool) -> bool {
        self.symbol(context, value as usize) == 1
    }

    /// a number from 0 to 65,535
    #[inline(always)]
    fn number(&mut self, context: usize, value: u32) -> u32 {
        let size = self.symbol(context, if Self::WRITES { size_of(value) } else { 0 });
        self.rest(size, value)
    }

    /// a number whose `size_of` is known: the bits that are left
    #[inline(always)]
    fn rest(&mut self, size: usize, value: u32) -> u32 {
        let (from, n) = SIZES[size % SIZES.len()];
        from + self.bits(n, value.wrapping_sub(from))
    }

    /// a number of either sign, up to 65,535 away from 0
    #[inline(always)]
    fn signed(&mut self, context: usize, value: i32) -> i32 {
        let size = self.symbol(context, if Self::WRITES { signed_size_of(value) } else { 0 });
        self.signed_rest(size, value)
    }

    /// a number whose `signed_size_of` is known: the bits that are left (0 for `NO_SIZE`)
    #[inline(always)]
    fn signed_rest(&mut self, size: usize, value: i32) -> i32 {
        let (from, n, minus) = SIGNED_SIZES[size % SIGNED_SIZES.len()];
        let far = from + self.bits(n, value.unsigned_abs().wrapping_sub(from)) as i32 as u32;
        (far as i32 ^ minus) - minus
    }

    /// a number below `m`, all of them equally likely
    #[inline(always)]
    fn below(&mut self, m: u32, value: u32) -> u32 {
        if m < 2 {
            return 0;
        }
        // the first `short` numbers take `n` bits, the others one more
        let n = 31 - m.leading_zeros();
        let short = (2 << n) - m;
        if Self::WRITES {
            if value < short {
                self.bits(n, value);
            } else {
                self.bits(n, (value + short) >> 1);
                self.bits(1, (value + short) & 1);
            }
            return value;
        }
        let x = self.bits(n, 0);
        if x < short {
            x
        } else {
            (x << 1 | self.bits(1, 0)) - short
        }
    }
}

/// symbols are below this
pub(crate) const SYMBOLS: usize = 66;
/// a symbol that no size of a signed number has: free for a meaning of its own
pub(crate) const NO_SIZE: usize = 65;

/// Sizes of numbers: 0, 1, 2 and 3 have their own, then there are two for every doubling (4-5, 6-7, 8-11, 12-15 ...).
/// Where each begins and how many bits it leaves open.
const SIZES: [(u32, u32); 32] = {
    let mut t = [(0, 0); 32];
    let mut s = 0;
    while s < 32 {
        let n = if s < 4 { 0 } else { s as u32 / 2 - 1 };
        t[s] = (if s < 4 { s as u32 } else { (2 | (s as u32 & 1)) << n }, n);
        s += 1;
    }
    t
};

pub(crate) fn size_of(value: u32) -> usize {
    if value < 4 {
        return value as usize;
    }
    let top = 31 - value.leading_zeros();
    (2 * top + (value >> (top - 1) & 1)) as usize
}

/// Sizes of signed numbers: 0, then for every size of the distance less one, up and down.  Distance at the beginning,
/// bits left open, -1 for down.
const SIGNED_SIZES: [(u32, u32, i32); SYMBOLS] = {
    let mut t = [(0, 0, 0); SYMBOLS];
    let mut s = 1;
    while s < NO_SIZE {
        let (from, n) = SIZES[(s - 1) / 2];
        t[s] = (from + 1, n, if s % 2 == 0 { -1 } else { 0 });
        s += 1;
    }
    t
};

pub(crate) fn signed_size_of(value: i32) -> usize {
    if value == 0 {
        0
    } else {
        2 * size_of(value.unsigned_abs() - 1) + 1 + (value < 0) as usize
    }
}

/// the shares of a table are parts of 2^11
const SHARE_BITS: u32 = 11;
const WHOLE: u32 = 1 << SHARE_BITS;
/// tables at most (a context's table is one byte in the file)
const TABLES: usize = 128;
/// bits: what a table takes in the file, and by how much a context may miss the nearest table before it starts its own
const TABLE_COST: f64 = 200.0;
const MISFIT: f64 = 20.0;

type Counts = [u32; SYMBOLS];

/// Bits written one after the other, the lowest first
#[derive(Default)]
struct Bits {
    bytes: Vec<u8>,
    open: u64,
    n: u32,
}

impl Bits {
    fn put(&mut self, n: u32, value: u32) {
        self.open |= (value as u64 & ((1 << n) - 1)) << self.n;
        self.n += n;
        while self.n >= 8 {
            self.bytes.push(self.open as u8);
            self.open >>= 8;
            self.n -= 8;
        }
    }

    fn finish(mut self) -> Vec<u8> {
        if self.n > 0 {
            self.bytes.push(self.open as u8);
        }
        self.bytes
    }
}

pub(crate) struct Writer {
    contexts: usize,
    symbols: Vec<(u16, u8)>,
    bits: Bits,
}

impl Writer {
    pub(crate) fn new(contexts: usize) -> Writer {
        Writer { contexts, symbols: Vec::new(), bits: Bits::default() }
    }

    /// number of tables | the table of every context | bytes of symbols | the symbols | the tables' shares | the bits
    pub(crate) fn finish(self) -> Vec<u8> {
        let mut counts = vec![[0; SYMBOLS]; self.contexts];
        for &(c, s) in &self.symbols {
            counts[c as usize][s as usize] += 1;
        }
        let (table_of, tables) = share_tables(&counts);
        let shares: Vec<Counts> = tables.iter().map(shares).collect();
        let mut head = Bits::default();
        for f in &shares {
            let last = f.iter().rposition(|&x| x > 0).expect("a table that is used");
            head.put(7, last as u32);
            for &x in &f[..last] {
                // the last one is what is left of the whole
                let n = 32 - x.leading_zeros();
                head.put(4, n);
                head.put(n.saturating_sub(1), x);
            }
        }
        let before: Vec<Counts> = shares
            .iter()
            .map(|f| {
                let mut at = 0;
                f.map(|x| {
                    at += x;
                    at - x
                })
            })
            .collect();
        // from the last symbol to the first: the reader takes them off in the other order
        let mut x = 1u32 << 16;
        let mut words: Vec<u16> = Vec::new();
        for &(c, s) in self.symbols.iter().rev() {
            let t = table_of[c as usize] as usize;
            let (share, from) = (shares[t][s as usize], before[t][s as usize]);
            if x as u64 >= (share as u64) << (32 - SHARE_BITS) {
                words.push(x as u16);
                x >>= 16;
            }
            x = ((x / share) << SHARE_BITS) + x % share + from;
        }
        words.extend([x as u16, (x >> 16) as u16]);

        let mut out = vec![tables.len() as u8];
        out.extend(table_of);
        out.extend((2 * words.len() as u32).to_le_bytes());
        out.extend(words.iter().rev().flat_map(|w| w.to_le_bytes()));
        out.extend(head.finish());
        out.extend(self.bits.finish());
        out
    }
}

impl Coder for Writer {
    const WRITES: bool = true;

    fn symbol(&mut self, context: usize, symbol: usize) -> usize {
        assert!(context < self.contexts && symbol < SYMBOLS, "context {context}, symbol {symbol}");
        self.symbols.push((context as u16, symbol as u8));
        symbol
    }

    fn bits(&mut self, n: u32, value: u32) -> u32 {
        self.bits.put(n, value);
        value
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

/// Contexts that are alike get one table: the table of every context, and the symbols of every table.
fn share_tables(counts: &[Counts]) -> (Vec<u8>, Vec<Counts>) {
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
        next = worst.filter(|&j| tables.len() < TABLES && near[j].0 > MISFIT);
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
                if bits > TABLE_COST {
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
    let mut table_of = vec![0; counts.len()];
    used.iter().for_each(|&i| table_of[i] = number[near[i].1]);
    (table_of, kept)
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

pub(crate) struct Reader<'a> {
    /// the table of every context
    table_of: &'a [u8],
    /// symbol << 23 | its share << 11 | how far into its share this one is
    tables: Vec<[u32; WHOLE as usize]>,
    x: u32,
    words: Vec<u16>,
    at: usize,
    bits: &'a [u8],
    bit: usize,
}

impl Reader<'_> {
    pub(crate) fn new(contexts: usize, bytes: &[u8]) -> Result<Reader<'_>, &'static str> {
        const SHORT: &str = "the file is cut short";
        let (head, rest) = bytes.split_at_checked(1 + contexts + 4).ok_or(SHORT)?;
        let size = u32::from_le_bytes(head[1 + contexts..].try_into().expect("four bytes")) as usize;
        let (words, bits) = rest.split_at_checked(size).filter(|(w, _)| w.len() >= 4).ok_or(SHORT)?;
        // no symbols, no table: the bits, all 0, then read as one that gives nothing but 0
        let tables = head[0].max(1) as usize;
        if head[1..=contexts].iter().any(|&t| t as usize >= tables) {
            return Err("a table that is not there");
        }
        let words: Vec<u16> = words.chunks_exact(2).map(|w| u16::from_le_bytes([w[0], w[1]])).collect();
        let x = (words[0] as u32) << 16 | words[1] as u32;
        let mut r = Reader { table_of: &head[1..=contexts], tables: Vec::with_capacity(tables), x, words, at: 2, bits, bit: 0 };
        for _ in 0..tables {
            let last = r.bits(7, 0);
            let mut left = WHOLE;
            let mut table = [0; WHOLE as usize];
            for s in 0..=last {
                let n = if s < last { r.bits(4, 0) } else { 0 };
                let share = match n {
                    _ if s == last => left,
                    0 => 0,
                    n => 1 << (n - 1) | r.bits(n - 1, 0),
                };
                let from = (WHOLE - left) as usize;
                left = left.checked_sub(share).ok_or("the shares of a table do not add up")?;
                (0..share).for_each(|i| table[from + i as usize] = s << 23 | share << SHARE_BITS | i);
            }
            r.tables.push(table);
        }
        r.bit = r.bit.next_multiple_of(8);
        Ok(r)
    }
}

impl Coder for Reader<'_> {
    const WRITES: bool = false;

    #[inline(always)]
    fn symbol(&mut self, context: usize, _: usize) -> usize {
        let e = self.tables[self.table_of[context] as usize][(self.x % WHOLE) as usize];
        let x = (e >> SHARE_BITS & 0xfff) * (self.x >> SHARE_BITS) + e % WHOLE;
        // the next 16 bits when they are needed, without a jump
        let more = (x >> 16 == 0) as u32;
        let word = self.words.get(self.at).copied().unwrap_or(0) as u32;
        self.x = x << (16 * more) | word & more.wrapping_neg();
        self.at += more as usize;
        (e >> 23) as usize
    }

    #[inline(always)]
    fn bits(&mut self, n: u32, _: u32) -> u32 {
        let at = self.bit / 8;
        let eight = match self.bits.get(at..at + 8) {
            Some(b) => u64::from_le_bytes(b.try_into().expect("eight bytes")),
            None => (at..self.bits.len()).rev().fold(0, |x, i| x << 8 | self.bits[i] as u64),
        };
        let v = eight >> (self.bit % 8) & ((1 << n) - 1);
        self.bit += n as usize;
        v as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    /// what the flop files are made of: small numbers of either sign whose size follows the ones before, counts, flags,
    /// and numbers that are equally likely
    fn mixed<C: Coder>(c: &mut C, want: &[(i32, u32, bool, u32)]) -> Vec<(i32, u32, bool, u32)> {
        let mut near = 0usize;
        want.iter()
            .map(|&(a, b, f, u)| {
                let a = c.signed(near, a);
                near = (near + a.unsigned_abs() as usize) / 2 % 40;
                let b = c.number(40 + near % 3, b);
                (a, b, c.flag(50 + b.min(4) as usize, f), c.below(1 + b, u))
            })
            .collect()
    }

    fn sample(n: usize) -> Vec<(i32, u32, bool, u32)> {
        let mut r = Rng::new(7);
        (0..n)
            .map(|_| {
                let size = 1 << (r.below(4) * r.below(5));
                let b = r.below(size);
                (r.below(size) as i32 - size as i32 / 2, b, r.below(10) == 0, r.below(1 + b))
            })
            .collect()
    }

    #[test]
    fn what_is_written_comes_back() {
        for n in [0, 1, 2, 100, 50_000] {
            let want = sample(n);
            let mut w = Writer::new(60);
            assert_eq!(mixed(&mut w, &want), want, "the writer gives its values back");
            let bytes = w.finish();
            let hidden = vec![(0, 0, false, 0); n];
            assert!(mixed(&mut Reader::new(60, &bytes).unwrap(), &hidden) == want, "{n} values");
        }
    }

    #[test]
    fn numbers_of_every_size() {
        let edges = (0..17).flat_map(|k| [(1i64 << k) - 1, 1 << k, (1 << k) + 1]).filter(|&x| x <= 65_535);
        let want: Vec<i32> = edges.flat_map(|x| [x as i32, -(x as i32)]).collect();
        fn all<C: Coder>(c: &mut C, v: &[i32]) -> Vec<i32> {
            v.iter().flat_map(|&x| [c.signed(0, x), c.number(1, x.unsigned_abs()) as i32, c.bits(32, x as u32) as i32]).collect()
        }
        let mut w = Writer::new(2);
        let written = all(&mut w, &want);
        let bytes = w.finish();
        assert_eq!(all(&mut Reader::new(2, &bytes).unwrap(), &vec![0; want.len()]), written);
        assert!(written.chunks(3).zip(&want).all(|(got, &x)| got == [x, x.abs(), x]));
    }

    /// shares 1/2, 1/4, 1/8 ... take 2 bits a symbol; the tables and the rest must stay below 2% of that
    #[test]
    fn it_takes_as_many_bits_as_the_shares_say() {
        let mut r = Rng::new(3);
        let mut w = Writer::new(1);
        let n = 100_000;
        for _ in 0..n {
            w.symbol(0, (r.next_u64() | 1 << 20).trailing_zeros() as usize);
        }
        let bits = w.finish().len() as f64 * 8.0 / n as f64;
        assert!((1.98..2.04).contains(&bits), "{bits:.3} bits a symbol");
    }

    /// 2,000 contexts of two kinds: two tables, not 2,000
    #[test]
    fn contexts_that_are_alike_share_a_table() {
        let mut r = Rng::new(5);
        let mut w = Writer::new(2000);
        for i in 0..60_000 {
            w.symbol(i % 2000, if i % 2 == 0 { 0 } else { 10 + r.below(2) as usize });
        }
        // half of the symbols are sure (0 bits), half take 1 bit: 3,750 bytes; the contexts' tables take one byte each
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
