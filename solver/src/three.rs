//! Three players see the flop (REFACTOR_PLAN 6-11, docs/07 §2): how much of the pot each of them gets.  A solver to measure with, not one for
//! solutions to look at: it knows every hand, but few bet sizes, and only a sample of the turn and river cards.
//!
//! The strategies are learned by CFR (discounted, one player after the other), and what counts is what they do on average.
//!
//! Two players block each other's cards exactly.  Two opponents of a hand count as if they did not block each other (as in `engine`).
//!
//! The same kind of street comes up many times in a game, with other pots and other ranges: `LANES` of them are played side by side.
use crate::eval::eval7;
use crate::postflop::{ct, NC};
use std::cell::OnceCell;
use std::collections::VecDeque;
use std::ops::{Add, AddAssign, Mul, Sub};
use std::rc::Rc;

const LANES: usize = 8;

/// One number for each of the lines that are played side by side
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(C, align(32))]
struct V([f32; LANES]);

const ZERO: V = V([0.0; LANES]);
const ONE: V = V([1.0; LANES]);

impl V {
    #[inline(always)]
    fn of(mut f: impl FnMut(usize) -> f32) -> V {
        let mut v = ZERO;
        for l in 0..LANES {
            v.0[l] = f(l);
        }
        v
    }
}

macro_rules! side_by_side {
    ($($op:ident $f:ident $x:tt),*) => {$(
        impl $op for V {
            type Output = V;
            #[inline(always)]
            fn $f(self, o: V) -> V {
                V::of(|l| self.0[l] $x o.0[l])
            }
        }
    )*};
}
side_by_side!(Add add +, Sub sub -, Mul mul *);

impl AddAssign for V {
    #[inline(always)]
    fn add_assign(&mut self, o: V) {
        *self = *self + o;
    }
}

// ---------------------------------------------------------------------------------------------------------- a street

/// What a player can do: give up, go on for what is asked, or ask for more
#[derive(Clone, Copy, Debug, PartialEq)]
enum Act {
    Fold,
    Stay,
    Raise,
}

/// What comes after it: somebody's turn, or the end of the street
#[derive(Clone, Copy, Debug, PartialEq)]
enum Then {
    Turn(usize),
    End(usize),
}

/// A player's turn.  `put` says how far everybody is in on this street: 0 = nothing, 1 = the bet, 2 = the raise
#[derive(Debug)]
struct Turn {
    player: usize,
    /// the next one who is still in: his walk (`Walk`) writes down what `player` does here
    witness: usize,
    put: [usize; 3],
    acts: Vec<(Act, Then)>,
}

/// The end of a street: who goes on (one player alone has won the pot), and how far everybody was in
#[derive(Debug)]
struct End {
    who: Vec<usize>,
    put: [usize; 3],
}

/// A street of the players `who`: the first turn is `turns[0]`
#[derive(Debug)]
struct Street {
    who: Vec<usize>,
    turns: Vec<Turn>,
    ends: Vec<End>,
}

impl Street {
    fn new(who: &[usize], raises: usize) -> Street {
        let mut s = Street { who: who.to_vec(), turns: Vec::new(), ends: Vec::new() };
        s.grow(who.to_vec(), [0; 3], who.iter().copied().collect(), raises);
        s
    }

    /// All that can come when `who` are in, `put` that far, and `left` still have to act
    fn grow(&mut self, who: Vec<usize>, put: [usize; 3], mut left: VecDeque<usize>, raises: usize) -> Then {
        if who.len() == 1 || left.is_empty() {
            self.ends.push(End { who, put });
            return Then::End(self.ends.len() - 1);
        }
        let player = left.pop_front().unwrap();
        // the others who are in, the next one first
        let me = who.iter().position(|&q| q == player).unwrap();
        let others: Vec<usize> = (1..who.len()).map(|j| who[(me + j) % who.len()]).collect();
        let asked = *put.iter().max().unwrap();
        let in_with = |far: usize| std::array::from_fn(|q| if q == player { far } else { put[q] });
        let at = self.turns.len();
        self.turns.push(Turn { player, witness: others[0], put, acts: Vec::new() });
        let mut acts = Vec::new();
        if asked > put[player] {
            acts.push((Act::Fold, self.grow(who.iter().copied().filter(|&q| q != player).collect(), put, left.clone(), raises)));
        }
        acts.push((Act::Stay, self.grow(who.clone(), in_with(asked), left, raises)));
        if asked <= raises {
            acts.push((Act::Raise, self.grow(who, in_with(asked + 1), others.into(), raises)));
        }
        self.turns[at].acts = acts;
        Then::Turn(at)
    }
}

/// Lines that come to the same kind of street, side by side
struct Lines {
    street: Street,
    /// before the street: the pot, what everybody who is in has put into it since the flop, and what is behind
    pot: V,
    paid: V,
    behind: V,
    /// what the bet and the raise of this street are (0 for nothing), and 1 where there is something to bet, or to raise with
    put: [V; 3],
    can: [V; 3],
    /// by end: the lines of the next street
    next: Vec<Option<usize>>,
    /// on the turn: the end of the flop that every lane comes from
    from: Vec<usize>,
}

impl Lines {
    /// `bet`: x the pot; `raise`: x the bet (0 = no raises).  What would leave less than half as much again behind is everything
    fn new(who: &[usize], [pot, paid, behind]: [V; 3], bet: f32, raise: f32) -> Lines {
        let street = Street::new(who, (raise > 0.0) as usize);
        let or_all = |x: f32, behind: f32| if x >= 0.67 * behind { behind } else { x };
        let first = V::of(|l| or_all(bet * pot.0[l], behind.0[l]));
        let more = V::of(|l| or_all(raise * first.0[l], behind.0[l]));
        let can = [ONE, V::of(|l| (first.0[l] > 1e-6) as u8 as f32), V::of(|l| (more.0[l] > first.0[l] + 1e-6) as u8 as f32)];
        Lines { pot, paid, behind, put: [ZERO, first, more], can, next: vec![None; street.ends.len()], from: Vec::new(), street }
    }

    /// the pot, what a player who is in has paid and what is left behind after the end `e`
    fn after(&self, e: &End) -> [V; 3] {
        let most = self.put[*e.put.iter().max().unwrap()];
        [e.put.iter().fold(self.pot, |pot, &far| pot + self.put[far]), self.paid + most, self.behind - most]
    }
}

// ------------------------------------------------------------------------------------------------------------ hands

/// A hand that a board leaves a player: its place in the list of his hands, its cards, and its strength on a full board
#[derive(Clone, Copy)]
struct Left {
    at: u16,
    a: u8,
    b: u8,
    strength: u32,
}

impl Left {
    /// its cards, as places in a list of 64 (so that it needs no check)
    #[inline(always)]
    fn cards(&self) -> (usize, usize) {
        ((self.a & 63) as usize, (self.b & 63) as usize)
    }
}

/// The hands that a board leaves to everybody, the weakest first when it is full: all of them, and those of the range
struct Board {
    full: bool,
    all: [Vec<Left>; 3],
    range: [Vec<Left>; 3],
    /// by player and hand of the range: the plan it plays by, and how many plans there are.  On a full board hands that make the same of it have
    /// one plan (they differ in what they block, but not by much); before, every hand has its own
    plan: [Vec<u16>; 3],
    plans: [usize; 3],
}

impl Board {
    /// The plans for the hands `cards` on a full board: the same ranks, and as far as a flush is possible the same cards of that suit
    fn plans(board: &[u8], cards: impl Iterator<Item = (u8, u8)>) -> (Vec<u16>, usize) {
        let flush = (0..4u8).find(|s| board.iter().filter(|&c| c & 3 == *s).count() >= 3);
        let suited = |c: u8| c >> 2 | if flush == Some(c & 3) { 16 } else { 0 };
        let mut kinds: Vec<(u8, u8)> = Vec::new();
        let mut number = [u16::MAX; 32 * 32];
        let plan = cards.map(|(a, b)| {
            let kind = (suited(a).min(suited(b)), suited(a).max(suited(b)));
            let n = &mut number[kind.0 as usize * 32 + kind.1 as usize];
            if *n == u16::MAX {
                *n = kinds.len() as u16;
                kinds.push(kind);
            }
            *n
        });
        (plan.collect(), kinds.len())
    }
}

/// by hand of `mine`: how much of `reach` is not blocked by it, when `sum` is all of it and `card` what each card is in
fn unblocked(mine: &[Left], same: &[u16], reach: &[V], sum: V, card: &[V; 64]) -> Vec<V> {
    let mut out = vec![ZERO; same.len()];
    for h in mine {
        let (at, (a, b)) = (h.at as usize, h.cards());
        // (the hand itself has both cards)
        out[at] = sum - card[a] - card[b] + reach[same[at] as usize];
    }
    out
}

/// by hand: how likely it is that `theirs` holds something that the hand does not block
fn mass(mine: &[Left], theirs: &[Left], same: &[u16], reach: &[V]) -> Vec<V> {
    let (mut sum, mut card) = (ZERO, [ZERO; 64]);
    for h in theirs {
        let (x, (a, b)) = (reach[h.at as usize], h.cards());
        sum += x;
        card[a] += x;
        card[b] += x;
    }
    unblocked(mine, same, reach, sum, &card)
}

/// by hand: how likely it is that `theirs` holds something weaker, something as strong, and anything (both lists the weakest first)
fn duel(mine: &[Left], theirs: &[Left], same: &[u16], reach: &[V]) -> [Vec<V>; 3] {
    let (mut sum, mut card) = (ZERO, [ZERO; 64]);
    let mut out = [vec![ZERO; same.len()], vec![ZERO; same.len()], Vec::new()];
    let (mut i, mut j) = (0, 0);
    while i < mine.len() {
        let strength = mine[i].strength;
        let as_strong = i + mine[i..].iter().take_while(|h| h.strength == strength).count();
        for equal in [false, true] {
            while j < theirs.len() && (theirs[j].strength < strength || equal && theirs[j].strength == strength) {
                let (x, (a, b)) = (reach[theirs[j].at as usize], theirs[j].cards());
                sum += x;
                card[a] += x;
                card[b] += x;
                j += 1;
            }
            for h in &mine[i..as_strong] {
                let (at, (a, b)) = (h.at as usize, h.cards());
                let x = sum - card[a] - card[b];
                if equal {
                    out[1][at] = x + reach[same[at] as usize] - out[0][at];
                } else {
                    out[0][at] = x;
                }
            }
        }
        i = as_strong;
    }
    for h in &theirs[j..] {
        let (x, (a, b)) = (reach[h.at as usize], h.cards());
        sum += x;
        card[a] += x;
        card[b] += x;
    }
    out[2] = unblocked(mine, same, reach, sum, &card);
    out
}

/// What an opponent holds: how likely he is here with every hand of his range (and 0 at the end, for the hands that are not in it)
struct Held {
    who: usize,
    /// has he given up?  Then he does not come to a showdown
    out: bool,
    reach: Rc<Vec<V>>,
    /// by hand of the player who walks: how much of it does not block him
    mass: OnceCell<Vec<V>>,
    /// on a full board: how much of it is weaker than his hand, how much as strong, and all that does not block him
    duel: OnceCell<[Vec<V>; 3]>,
}

impl Held {
    fn new(who: usize, reach: Rc<Vec<V>>) -> Rc<Held> {
        Rc::new(Held { who, out: false, reach, mass: OnceCell::new(), duel: OnceCell::new() })
    }
}

/// by player: what he holds, if he is an opponent and in the street
type Others = [Option<Rc<Held>>; 3];

/// the same hands, before another board has been seen
fn fresh(others: &Others) -> Others {
    std::array::from_fn(|q| others[q].as_ref().map(|h| Held::new(q, h.reach.clone())))
}

// ------------------------------------------------------------------------------------------------------------- a game

/// What is played for on a flop, and how
#[derive(Clone, Debug)]
pub struct Spot {
    pub flop: [u8; 3],
    pub pot: f32,
    pub stack: f32,
    /// x the pot, by street
    pub bets: [f32; 3],
    /// a raise on the flop, x the bet (0 = none)
    pub raise: f32,
    /// how many turn cards, and how many river cards after each
    pub turns: usize,
    pub rivers: usize,
    /// another number, other cards
    pub deal: usize,
}

/// `n` of the cards that are not `dead`: the same share of every suit, spread over its ranks; another `from`, other cards
fn spread(dead: &[u8], n: usize, from: usize) -> Vec<u8> {
    let deck: Vec<u8> = (0..52u8).map(|i| i % 13 * 4 + i / 13).filter(|c| !dead.contains(c)).collect();
    (0..n).map(|k| deck[(k * deck.len() + from % deck.len()) / n]).collect()
}

/// A flop, the hands and all that can come
struct Game {
    who: Vec<usize>,
    /// by player: his hands (as in `ct`), those of his range first, and how often he has these
    hands: [Vec<u16>; 3],
    weight: [Vec<f32>; 3],
    /// `same[p][q][h]`: the place of hand `h` of `p` in the range of `q` (one past the end if it is not in it)
    same: [[Vec<u16>; 3]; 3],
    flop: Lines,
    turns: Vec<Lines>,
    rivers: Vec<Lines>,
    on_flop: Board,
    on_turn: Vec<Board>,
    on_river: Vec<Vec<Board>>,
    /// by player, turn card (`[0]`: before it) and hand: how many cards there are to come for each one that is not in the hand
    draws: [Vec<Vec<f32>>; 3],
}

impl Game {
    /// `every`: a player who has all the hands there are (those that are not in his range are no secret to him alone: the others do not know)
    fn new(spot: &Spot, ranges: &[Vec<f32>; 3], every: Option<usize>) -> Game {
        let cards = &ct().cards;
        let off = |h: usize| !spot.flop.contains(&cards[h].0) && !spot.flop.contains(&cards[h].1);
        let in_range: [Vec<u16>; 3] = std::array::from_fn(|q| (0..NC).filter(|&h| off(h) && ranges[q].get(h).is_some_and(|&w| w > 0.0)).map(|h| h as u16).collect());
        let who: Vec<usize> = (0..3).filter(|&q| !in_range[q].is_empty()).collect();
        let weight = std::array::from_fn(|q| in_range[q].iter().map(|&h| ranges[q][h as usize]).collect());
        let place: [Vec<u16>; 3] = std::array::from_fn(|q| {
            let mut place = vec![in_range[q].len() as u16; NC];
            in_range[q].iter().enumerate().for_each(|(at, &h)| place[h as usize] = at as u16);
            place
        });
        let hands: [Vec<u16>; 3] = std::array::from_fn(|q| {
            let more = (0..NC as u16).filter(|&h| every == Some(q) && off(h as usize) && place[q][h as usize] as usize == in_range[q].len());
            in_range[q].iter().copied().chain(more).collect()
        });
        let same = std::array::from_fn(|p: usize| std::array::from_fn(|q: usize| hands[p].iter().map(|&h| place[q][h as usize]).collect()));
        let board = |more: &[u8]| -> Board {
            let [x, y, z] = spot.flop;
            let all: [Vec<Left>; 3] = std::array::from_fn(|q| {
                let left = hands[q].iter().enumerate().map(|(at, &h)| (at as u16, cards[h as usize])).filter(|(_, (a, b))| !more.contains(a) && !more.contains(b));
                let mut left: Vec<Left> = left.map(|(at, (a, b))| Left { at, a, b, strength: if let &[t, r] = more { eval7(&[x, y, z, t, r, a, b]) } else { 0 } }).collect();
                left.sort_by_key(|h| h.strength);
                left
            });
            let range = std::array::from_fn(|q| all[q].iter().copied().filter(|h| (h.at as usize) < in_range[q].len()).collect());
            let full = more.len() == 2;
            let mut plans = [0; 3];
            let plan = std::array::from_fn(|q| {
                let (plan, n) = if full { Board::plans(&[&spot.flop[..], more].concat(), in_range[q].iter().map(|&h| cards[h as usize])) } else { ((0..in_range[q].len() as u16).collect(), in_range[q].len()) };
                plans[q] = n;
                plan
            });
            Board { full, all, range, plan, plans }
        };
        let of_flop = spot.flop.iter().fold(spot.deal, |n, &c| 52 * n + c as usize);
        let turn_cards = spread(&spot.flop, spot.turns, of_flop);
        let river_cards: Vec<Vec<u8>> = turn_cards.iter().enumerate().map(|(i, &t)| spread(&[&spot.flop[..], &[t]].concat(), spot.rivers, of_flop + 7 * i)).collect();
        let draws = std::array::from_fn(|q| {
            let not_in = |h: u16, come: &[u8]| come.iter().filter(|&&c| c != cards[h as usize].0 && c != cards[h as usize].1).count();
            [&turn_cards].into_iter().chain(&river_cards).map(|come| hands[q].iter().map(|&h| come.len() as f32 / not_in(h, come).max(1) as f32).collect()).collect()
        });

        let all = |x: f32| V([x; LANES]);
        let flop = Lines::new(&who, [all(spot.pot), ZERO, all(spot.stack)], spot.bets[0], spot.raise);
        // the lines of the turn: the ends of the flop, those with the same players side by side
        let mut turns: Vec<Lines> = Vec::new();
        let ends = &flop.street.ends;
        for (first, who) in ends.iter().map(|e| &e.who).enumerate().filter(|(_, who)| who.len() > 1) {
            let alike: Vec<usize> = (0..ends.len()).filter(|&i| &ends[i].who == who).collect();
            if alike[0] != first {
                continue;
            }
            for from in alike.chunks(LANES) {
                let after: Vec<[V; 3]> = from.iter().map(|&i| flop.after(&ends[i])).collect();
                let chips = std::array::from_fn(|k| V::of(|l| after.get(l).map_or(0.0, |a| a[k].0[l])));
                turns.push(Lines { from: from.to_vec(), ..Lines::new(who, chips, spot.bets[1], 0.0) });
            }
        }
        let mut rivers: Vec<Lines> = Vec::new();
        for lines in &mut turns {
            for (i, e) in lines.street.ends.iter().enumerate().filter(|(_, e)| e.who.len() > 1) {
                rivers.push(Lines::new(&e.who, lines.after(e), spot.bets[2], 0.0));
                lines.next[i] = Some(rivers.len() - 1);
            }
        }
        Game {
            who,
            weight,
            same,
            flop,
            turns,
            rivers,
            on_flop: board(&[]),
            on_turn: turn_cards.iter().map(|&t| board(&[t])).collect(),
            on_river: turn_cards.iter().zip(&river_cards).map(|(&t, rivers)| rivers.iter().map(|&r| board(&[t, r])).collect()).collect(),
            draws,
            hands,
        }
    }

    /// what the opponents of `me` hold before the flop is played
    fn start(&self, me: usize) -> Others {
        std::array::from_fn(|q| (q != me && self.who.contains(&q)).then(|| Held::new(q, Rc::new(self.weight[q].iter().map(|&w| V([w; LANES])).chain([ZERO]).collect()))))
    }

    /// What the others hold when a card comes (`at`: 0 = on the turn, 1 + t = on the river after the turn card `t`), and nobody has seen it yet.  Each
    /// hand sees the cards that are not in it, all of them as often: more often than one card in all of them, and never one of its own
    fn deal(&self, others: &Others, at: usize) -> Others {
        std::array::from_fn(|q| {
            others[q].as_ref().map(|h| Held::new(q, Rc::new(h.reach.iter().zip(self.draws[q][at].iter().chain([&0.0])).map(|(r, d)| V::of(|l| r.0[l] * d)).collect())))
        })
    }

    /// The mean over these cards from the sum, for the hands of `me`.  `live` players see them, out of `left` cards that they do not know (with all
    /// of them it is exact: `left - 2 live` are not in anybody's hand)
    fn mean(&self, me: usize, at: usize, left: f32, live: usize, sum: &mut [V]) {
        let come = if at == 0 { self.on_turn.len() } else { self.on_river[at - 1].len() };
        let w = (1.0 - 2.0 / left).powi(live as i32) / (1.0 - 2.0 * live as f32 / left) / come as f32;
        for (s, draws) in sum.iter_mut().zip(&self.draws[me][at]) {
            *s = V::of(|l| s.0[l] * (w * draws));
        }
    }
}

// ------------------------------------------------------------------------------------------------------------ playing

/// What is remembered of lines that are played side by side on one board: by turn, act and plan (`Board::plan`) the regrets, and how often it was
/// done so far
struct Notes {
    regrets: Vec<Vec<V>>,
    done: Vec<Vec<V>>,
}

impl Notes {
    fn new(lines: &Lines, board: &Board) -> Notes {
        let none = || lines.street.turns.iter().map(|t| vec![ZERO; t.acts.len() * board.plans[t.player]]).collect();
        Notes { regrets: none(), done: none() }
    }
}

/// The notes of every line and board: by street, cards and lines
struct Book {
    flop: Notes,
    turn: Vec<Vec<Notes>>,
    river: Vec<Vec<Vec<Notes>>>,
}

/// How everybody plays
#[derive(Clone, Copy, PartialEq)]
enum How {
    /// by the regrets, and learns from it: what is left of the regrets above and below 0, and how much this round counts in the average
    Learning { keep: [f32; 2], weight: f32 },
    /// by the regrets, to see where it leads to
    Now,
    /// as they did on average
    Average,
    /// the others as they did on average, and the player who walks as well as he can against that
    Best,
}

/// How every plan plays by its notes: each act as often as they are above 0; one that is not possible in a lane (`can`) is not played there
fn strategy<const A: usize>(notes: &[V], can: &[V; A]) -> Vec<[V; A]> {
    let n = notes.len() / A;
    let rows: [&[V]; A] = std::array::from_fn(|a| &notes[a * n..(a + 1) * n]);
    let even: [V; A] = std::array::from_fn(|a| V::of(|l| can[a].0[l] / can.iter().map(|c| c.0[l]).sum::<f32>()));
    let plan = |i: usize| {
        let good: [V; A] = std::array::from_fn(|a| V::of(|l| rows[a][i].0[l].max(0.0) * can[a].0[l]));
        let sum = good.iter().fold(ZERO, |s, &x| s + x);
        std::array::from_fn(|a| V::of(|l| if sum.0[l] > 1e-12 { good[a].0[l] / sum.0[l] } else { even[a].0[l] }))
    };
    (0..n).map(plan).collect()
}

/// A street on a board: the lines that come to it, and by hand of the player who walks how likely it is that the one who gave up before it did
struct Here<'a> {
    lines: &'a Lines,
    board: &'a Board,
    gone: Option<&'a [V]>,
}

/// What comes after the end of a street, by hand of the player who walks
type After<'a> = dyn FnMut(usize, &Others) -> Vec<V> + 'a;

/// One player's walk through the game: what every hand of his gets, times how likely the others are where he is
struct Walk<'a> {
    g: &'a Game,
    me: usize,
    how: How,
}

impl Walk<'_> {
    fn mass<'a>(&self, board: &Board, held: &'a Held) -> &'a [V] {
        if board.full && !held.out {
            return &self.duel(board, held)[2];
        }
        held.mass.get_or_init(|| mass(&board.all[self.me], &board.range[held.who], &self.g.same[self.me][held.who], &held.reach))
    }

    fn duel<'a>(&self, board: &Board, held: &'a Held) -> &'a [Vec<V>; 3] {
        held.duel.get_or_init(|| duel(&board.all[self.me], &board.range[held.who], &self.g.same[self.me][held.who], &held.reach))
    }

    /// What the turn `t` of a street and all that comes after it is worth
    fn turn(&self, here: &Here, notes: &mut Notes, t: usize, others: &Others, end: &mut After) -> Vec<V> {
        let (lines, turn) = (here.lines, &here.lines.street.turns[t]);
        let far = *turn.put.iter().max().unwrap();
        let can = |a: usize| if turn.acts[a].0 == Act::Raise { lines.can[far + 1] } else { ONE };
        if turn.player != self.me {
            let reach = &others[turn.player].as_ref().unwrap().reach;
            let after = match turn.acts.len() {
                2 => self.after(here, notes, t, [can(0), can(1)], reach),
                _ => self.after(here, notes, t, [can(0), can(1), can(2)], reach),
            };
            let mut sum: Vec<V> = Vec::new();
            for ((act, then), reach) in turn.acts.iter().zip(after) {
                let mut others = others.clone();
                others[turn.player] = Some(Rc::new(Held { who: turn.player, out: *act == Act::Fold, reach: Rc::new(reach), mass: OnceCell::new(), duel: OnceCell::new() }));
                let v = self.then(here, notes, *then, &others, end);
                if sum.is_empty() {
                    sum = v;
                } else {
                    sum.iter_mut().zip(&v).for_each(|(s, v)| *s += *v);
                }
            }
            return sum;
        }
        let mut values: Vec<Vec<V>> = Vec::new();
        for (act, then) in &turn.acts {
            values.push(match act {
                Act::Fold => self.settle(here, ZERO - lines.paid - lines.put[turn.put[self.me]], others),
                _ => self.then(here, notes, *then, others, end),
            });
        }
        match turn.acts.len() {
            2 => self.answer(here, notes, t, [can(0), can(1)], &values),
            _ => self.answer(here, notes, t, [can(0), can(1), can(2)], &values),
        }
    }

    fn then(&self, here: &Here, notes: &mut Notes, then: Then, others: &Others, end: &mut After) -> Vec<V> {
        let e = match then {
            Then::Turn(t) => return self.turn(here, notes, t, others, end),
            Then::End(e) => e,
        };
        let ending = &here.lines.street.ends[e];
        if ending.who.len() > 1 {
            return end(e, others);
        }
        // everybody else has given up
        let [pot, ..] = here.lines.after(ending);
        self.settle(here, pot - here.lines.paid - here.lines.put[ending.put[self.me]], others)
    }

    /// How likely the player whose turn it is is here with every hand after each of his acts
    fn after<const A: usize>(&self, here: &Here, notes: &mut Notes, t: usize, can: [V; A], reach: &[V]) -> Vec<Vec<V>> {
        let turn = &here.lines.street.turns[t];
        let plan = &here.board.plan[turn.player];
        let plays = strategy(if matches!(self.how, How::Average | How::Best) { &notes.done[t] } else { &notes.regrets[t] }, &can);
        let after = |a: usize| -> Vec<V> { plan.iter().zip(reach).map(|(&i, r)| *r * plays[i as usize][a]).chain([ZERO]).collect() };
        let after: Vec<Vec<V>> = (0..A).map(after).collect();
        if let (How::Learning { weight, .. }, true) = (self.how, turn.witness == self.me) {
            let w = V([weight; LANES]);
            for (done, after) in notes.done[t].chunks_exact_mut(plays.len()).zip(&after) {
                plan.iter().zip(after).for_each(|(&i, x)| done[i as usize] += w * *x);
            }
        }
        after
    }

    /// What it is worth to the player who walks when it is his turn, from what each of his acts is worth
    fn answer<const A: usize>(&self, here: &Here, notes: &mut Notes, t: usize, can: [V; A], values: &[Vec<V>]) -> Vec<V> {
        let n = values[0].len();
        let values: [&[V]; A] = std::array::from_fn(|a| &values[a][..n]);
        if self.how == How::Best {
            let best = |h: usize| V::of(|l| (0..A).filter(|&a| can[a].0[l] > 0.0).map(|a| values[a][h].0[l]).fold(f32::NEG_INFINITY, f32::max));
            return (0..n).map(best).collect();
        }
        let plan = &here.board.plan[self.me];
        let plays = strategy(if self.how == How::Average { &notes.done[t] } else { &notes.regrets[t] }, &can);
        let mean: Vec<V> = plan.iter().enumerate().map(|(h, &i)| (0..A).fold(ZERO, |v, a| v + plays[i as usize][a] * values[a][h])).collect();
        if let How::Learning { keep: [good, bad], .. } = self.how {
            for (regrets, values) in notes.regrets[t].chunks_exact_mut(plays.len()).zip(values) {
                regrets.iter_mut().for_each(|r| *r = V::of(|l| r.0[l] * if r.0[l] > 0.0 { good } else { bad }));
                plan.iter().zip(values).zip(&mean).for_each(|((&i, v), mean)| regrets[i as usize] += *v - *mean);
            }
        }
        mean
    }

    /// `chips` for every hand, times how likely the others are here
    fn settle(&self, here: &Here, chips: V, others: &Others) -> Vec<V> {
        let mut out = vec![chips; self.g.hands[self.me].len()];
        for m in others.iter().flatten().map(|h| self.mass(here.board, h)).chain(here.gone) {
            out.iter_mut().zip(m).for_each(|(o, m)| *o = *o * *m);
        }
        out
    }

    /// The showdown at the end `e` of a river
    fn showdown(&self, here: &Here, e: usize, others: &Others) -> Vec<V> {
        let end = &here.lines.street.ends[e];
        let [pot, paid, _] = here.lines.after(end);
        let mut met = Vec::new();
        let mut gone: Vec<&[V]> = here.gone.into_iter().collect();
        for held in others.iter().flatten() {
            if end.who.contains(&held.who) {
                met.push(self.duel(here.board, held));
            } else {
                gone.push(self.mass(here.board, held));
            }
        }
        let (half, third) = (V([0.5; LANES]), V([1.0 / 3.0; LANES]));
        let n = self.g.hands[self.me].len();
        let mut out: Vec<V> = match met[..] {
            [[less, same, m]] => (0..n).map(|h| pot * (less[h] + half * same[h]) - paid * m[h]).collect(),
            [[l0, s0, m0], [l1, s1, m1]] => (0..n).map(|h| pot * (l0[h] * l1[h] + half * (s0[h] * l1[h] + l0[h] * s1[h]) + third * s0[h] * s1[h]) - paid * m0[h] * m1[h]).collect(),
            _ => unreachable!("a showdown of {} players", met.len() + 1),
        };
        for m in gone {
            out.iter_mut().zip(m).for_each(|(o, m)| *o = *o * *m);
        }
        out
    }

    /// Where the end `e` of a street leads to: what those who go on hold, and how likely it is that the one who gave up did
    fn go_on(&self, here: &Here, e: usize, others: &Others) -> (Others, Option<Vec<V>>) {
        let who = &here.lines.street.ends[e].who;
        let folded = others.iter().flatten().find(|h| !who.contains(&h.who)).map(|h| self.mass(here.board, h));
        (std::array::from_fn(|q| others[q].clone().filter(|_| who.contains(&q))), folded.or(here.gone).map(|m| m.to_vec()))
    }

    /// Every river card after the turn card `t`, for the lines `to`
    fn river(&self, book: &mut [Vec<Notes>], t: usize, to: usize, (others, gone): (Others, Option<Vec<V>>)) -> Vec<V> {
        let (g, me) = (self.g, self.me);
        let (lines, others) = (&g.rivers[to], g.deal(&others, 1 + t));
        let mut sum = vec![ZERO; g.hands[me].len()];
        for (board, notes) in g.on_river[t].iter().zip(book) {
            let here = Here { lines, board, gone: gone.as_deref() };
            let v = self.turn(&here, &mut notes[to], 0, &fresh(&others), &mut |e, others| self.showdown(&here, e, others));
            sum.iter_mut().zip(&v).for_each(|(s, v)| *s += *v);
        }
        g.mean(me, 1 + t, 48.0, lines.street.who.len(), &mut sum);
        sum
    }

    /// What every hand gets from the flop on (in every lane)
    fn play(&self, book: &mut Book) -> Vec<V> {
        let (g, me) = (self.g, self.me);
        let flop = Here { lines: &g.flop, board: &g.on_flop, gone: None };
        let (start, n) = (g.start(me), g.hands[me].len());
        // first look where the flop leads to, then play all the turns side by side, then see what that is worth on the flop
        let mut reached: Vec<Option<(Others, Option<Vec<V>>)>> = g.flop.street.ends.iter().map(|_| None).collect();
        let look = Walk { how: if matches!(self.how, How::Learning { .. }) { How::Now } else { self.how }, ..*self };
        look.turn(&flop, &mut book.flop, 0, &start, &mut |e, others| {
            reached[e] = Some(look.go_on(&flop, e, others));
            vec![ZERO; n]
        });
        let mut worth: Vec<Vec<V>> = vec![Vec::new(); reached.len()];
        for (to, lines) in g.turns.iter().enumerate().filter(|(_, lines)| lines.street.who.contains(&me)) {
            let lanes: Vec<&(Others, Option<Vec<V>>)> = lines.from.iter().map(|&e| reached[e].as_ref().unwrap()).collect();
            let others: Others = std::array::from_fn(|q| {
                let reach: Option<Vec<&Rc<Vec<V>>>> = lanes.iter().map(|x| x.0[q].as_ref().map(|h| &h.reach)).collect();
                reach.map(|r| Held::new(q, Rc::new((0..r[0].len()).map(|h| V::of(|l| r.get(l).map_or(0.0, |r| r[h].0[0]))).collect())))
            });
            let others = g.deal(&others, 0);
            let gone: Option<Vec<&Vec<V>>> = lanes.iter().map(|x| x.1.as_ref()).collect();
            let gone: Option<Vec<V>> = gone.map(|m| (0..n).map(|h| V::of(|l| m.get(l).map_or(0.0, |m| m[h].0[0]))).collect());
            let mut sum = vec![ZERO; n];
            for (t, board) in g.on_turn.iter().enumerate() {
                let here = Here { lines, board, gone: gone.as_deref() };
                let river = &mut book.river[t];
                let v = self.turn(&here, &mut book.turn[t][to], 0, &fresh(&others), &mut |e, others| self.river(river, t, lines.next[e].unwrap(), self.go_on(&here, e, others)));
                sum.iter_mut().zip(&v).for_each(|(s, v)| *s += *v);
            }
            g.mean(me, 0, 49.0, lines.street.who.len(), &mut sum);
            for (l, &e) in lines.from.iter().enumerate() {
                worth[e] = sum.iter().map(|s| V([s.0[l]; LANES])).collect();
            }
        }
        self.turn(&flop, &mut book.flop, 0, &start, &mut |e, _| std::mem::take(&mut worth[e]))
    }
}

// ----------------------------------------------------------------------------------------------------------- the solver

/// A flop with two or three players (out of position first), and what they have learned so far
pub struct Three {
    spot: Spot,
    ranges: [Vec<f32>; 3],
    g: Game,
    book: Book,
    pub rounds: u32,
}

impl Three {
    /// `ranges`: how often every player has each combo (as in `postflop::ct`); an empty one for a player who is not in the pot
    pub fn new(spot: &Spot, ranges: &[Vec<f32>; 3]) -> Three {
        let g = Game::new(spot, ranges, None);
        let on = |board: &Board, lines: &[Lines]| -> Vec<Notes> { lines.iter().map(|lines| Notes::new(lines, board)).collect() };
        let book = Book {
            flop: Notes::new(&g.flop, &g.on_flop),
            turn: g.on_turn.iter().map(|board| on(board, &g.turns)).collect(),
            river: g.on_river.iter().map(|boards| boards.iter().map(|board| on(board, &g.rivers)).collect()).collect(),
        };
        Three { spot: spot.clone(), ranges: ranges.clone(), g, book, rounds: 0 }
    }

    /// Everybody learns `rounds` times more (discounted CFR: 1, 0.5, 5.  With the usual 1.5, 0.5, 2 the first rounds, when everybody calls too much,
    /// are remembered longer: after 45 of them the raiser's range got 0.2 to 0.7% of the pot too much, now 0 to 0.1%)
    pub fn learn(&mut self, rounds: u32) {
        for _ in 0..rounds {
            let t = self.rounds as f32;
            let keep = |power: f32| t.powf(power) / (t.powf(power) + 1.0);
            self.rounds += 1;
            let how = How::Learning { keep: [keep(1.0), keep(0.5)], weight: (self.rounds as f32 / 45.0).powi(5) };
            for &me in &self.g.who {
                Walk { g: &self.g, me, how }.play(&mut self.book);
            }
        }
    }

    /// by hand of `me`: how likely the others' hands are that it does not block
    fn deals(g: &Game, me: usize) -> Vec<f32> {
        let walk = Walk { g, me, how: How::Average };
        let mut out = vec![1.0; g.hands[me].len()];
        for held in g.start(me).iter().flatten() {
            out.iter_mut().zip(walk.mass(&g.on_flop, held)).for_each(|(o, m)| *o *= m.0[0]);
        }
        out
    }

    /// by combo: `value` as a share of the pot, for every deal of the others that is possible with it (0 where there is none)
    fn by_combo(&self, g: &Game, me: usize, value: Vec<V>) -> Vec<f32> {
        let mut out = vec![0.0; NC];
        for ((&h, v), m) in g.hands[me].iter().zip(value).zip(Three::deals(g, me)).filter(|(_, m)| *m > 0.0) {
            out[h as usize] = v.0[0] / m / self.spot.pot;
        }
        out
    }

    /// By combo of the range of `me`: the share of the pot it gets when everybody plays as they did on average
    pub fn average(&mut self, me: usize) -> Vec<f32> {
        let v = Walk { g: &self.g, me, how: How::Average }.play(&mut self.book);
        self.by_combo(&self.g, me, v)
    }

    /// By combo, those that `me` never has as well: the share of the pot it gets when it is played as well as it can be against the others
    pub fn best(&mut self, me: usize) -> Vec<f32> {
        let g = Game::new(&self.spot, &self.ranges, Some(me));
        let v = Walk { g: &g, me, how: How::Best }.play(&mut self.book);
        self.by_combo(&g, me, v)
    }

    /// By combo, those that `me` never has as well: how likely the others' hands are that it does not block
    pub fn deal(&self, me: usize) -> Vec<f32> {
        let g = Game::new(&self.spot, &self.ranges, Some(me));
        let mut out = vec![0.0; NC];
        g.hands[me].iter().zip(Three::deals(&g, me)).for_each(|(&h, m)| out[h as usize] = m);
        out
    }

    /// By combo, those that `me` never has as well: its equity against each of the others (0 for `me` and for one who is not in the pot), over the
    /// turn and river cards of the game
    pub fn equities(&self, me: usize) -> [Vec<f32>; 3] {
        let g = Game::new(&self.spot, &self.ranges, Some(me));
        let walk = Walk { g: &g, me, how: How::Average };
        g.start(me).map(|held| {
            let mut out = vec![0.0; NC];
            let Some(held) = held else { return out };
            let q = held.who;
            let alone = |held: Rc<Held>| -> Others { std::array::from_fn(|p| (p == q).then(|| held.clone())) };
            let on_turn = g.deal(&alone(held.clone()), 0);
            let mut sum = vec![ZERO; g.hands[me].len()];
            for (t, boards) in g.on_river.iter().enumerate() {
                let on_river = g.deal(&on_turn, 1 + t);
                let mut on_turn = vec![ZERO; sum.len()];
                for board in boards {
                    let [less, same, _] = duel(&board.all[me], &board.range[q], &g.same[me][q], &on_river[q].as_ref().unwrap().reach);
                    on_turn.iter_mut().zip(less).zip(same).for_each(|((s, less), same)| *s += less + V([0.5; LANES]) * same);
                }
                g.mean(me, 1 + t, 48.0, 2, &mut on_turn);
                sum.iter_mut().zip(&on_turn).for_each(|(s, x)| *s += *x);
            }
            g.mean(me, 0, 49.0, 2, &mut sum);
            for ((&h, s), m) in g.hands[me].iter().zip(&sum).zip(walk.mass(&g.on_flop, &held)).filter(|(_, m)| m.0[0] > 0.0) {
                out[h as usize] = s.0[0] / m.0[0];
            }
            out
        })
    }

    /// How much the players would gain in all if each of them answered the others as well as possible, x the pot (0 = nobody can do better)
    pub fn gain(&mut self) -> f32 {
        let mut gain = 0.0;
        for &me in &self.g.who {
            let [average, best] = [How::Average, How::Best].map(|how| Walk { g: &self.g, me, how }.play(&mut self.book));
            let mean = |x: &dyn Fn(usize) -> f32| self.g.weight[me].iter().enumerate().map(|(h, w)| (w * x(h)) as f64).sum::<f64>();
            let deals = Three::deals(&self.g, me);
            gain += mean(&|h| best[h].0[0] - average[h].0[0]) / mean(&|h| deals[h]);
        }
        gain as f32 / self.spot.pot
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cards::disjoint;
    use crate::postflop::{build_tree, Config, Solver, SolverOptions, Update};
    use crate::rng::Rng;

    fn cards(s: &str) -> Vec<u8> {
        s.as_bytes().chunks(2).map(|c| (b"23456789TJQKA".iter().position(|&x| x == c[0]).unwrap() * 4 + b"cdhs".iter().position(|&x| x == c[1]).unwrap()) as u8).collect()
    }

    fn flop(s: &str) -> [u8; 3] {
        cards(s).try_into().unwrap()
    }

    /// a range of combos, each with how often it is there
    fn range(hands: &[(&str, f32)]) -> Vec<f32> {
        let mut r = vec![0.0; NC];
        for (hand, w) in hands {
            let h = cards(hand);
            let at = ct().cards.iter().position(|&(a, b)| (a.min(b), a.max(b)) == (h[0].min(h[1]), h[0].max(h[1])));
            r[at.unwrap()] = *w;
        }
        r
    }

    /// about `n` combos, drawn by `seed`
    fn some_range(n: u32, seed: u64) -> Vec<f32> {
        let mut rng = Rng::new(seed);
        (0..NC).map(|_| if rng.below(NC as u32) < n { 0.2 + 0.8 * rng.unit() as f32 } else { 0.0 }).collect()
    }

    /// who can do what on a street, and how it ends
    #[test]
    fn a_street_has_every_line_once() {
        let count = |who: &[usize], raises: usize| {
            let s = Street::new(who, raises);
            let ends = |n: usize| s.ends.iter().filter(|e| e.who.len() == n).count();
            (s.turns.len(), [ends(3), ends(2), ends(1)])
        };
        // checked through, or one of three bets and each of the others calls or gives up
        assert_eq!(count(&[0, 1, 2], 0), (12, [1 + 3, 3 * 2, 3]));
        assert_eq!(count(&[0, 2], 0), (4, [0, 1 + 2, 2]));
        // a bet can be raised once
        assert_eq!(count(&[0, 1], 1), (6, [0, 1 + 2 + 2, 2 + 2]));
        let s = Street::new(&[0, 1, 2], 1);
        for t in &s.turns {
            let asked = t.put.iter().max().unwrap() > &t.put[t.player];
            assert_eq!(t.acts.iter().any(|a| a.0 == Act::Fold), asked, "nobody gives up for free: {:?}", t);
            assert_ne!(t.witness, t.player);
        }
        assert!(s.ends.iter().all(|e| e.who.iter().all(|&q| e.put[q] == *e.put.iter().max().unwrap())), "everybody who goes on has paid the same");
        assert_eq!(s.ends.iter().filter(|e| e.who.len() == 3).map(|e| e.put[0]).collect::<Vec<_>>().iter().fold([0; 3], |mut n, &far| { n[far] += 1; n }), [1, 3, 3 * 2], "one of three bets, and one of the other two raises");
    }

    /// what a hand meets, counted hand by hand
    #[test]
    fn hands_meet_what_they_do_not_block() {
        let spot = Spot { flop: flop("Kd8s3c"), pot: 1.0, stack: 0.0, bets: [0.0; 3], raise: 0.0, turns: 3, rivers: 2, deal: 0 };
        let ranges = [some_range(200, 1), some_range(300, 2), some_range(100, 3)];
        for every in [None, Some(0), Some(1)] {
            let g = Game::new(&spot, &ranges, every);
            let combo = |q: usize, h: &Left| ct().cards[g.hands[q][h.at as usize] as usize];
            for board in g.on_river.iter().flatten() {
                for (p, q) in [(0, 1), (1, 0), (1, 2)] {
                    let reach: Vec<V> = g.weight[q].iter().map(|&w| V::of(|l| w * (l + 1) as f32)).chain([ZERO]).collect();
                    let m = mass(&board.all[p], &board.range[q], &g.same[p][q], &reach);
                    let [less, same, all] = duel(&board.all[p], &board.range[q], &g.same[p][q], &reach);
                    assert!(all.iter().zip(&m).all(|(a, m)| (0..LANES).all(|l| (a.0[l] - m.0[l]).abs() < 1e-2)));
                    assert!(board.all[p].len() > if every == Some(p) { 1000 } else { 80 });
                    for h in &board.all[p] {
                        let mut want = [0f32; 3];
                        for o in board.range[q].iter().filter(|o| disjoint(combo(p, h), combo(q, o))) {
                            let w = g.weight[q][o.at as usize];
                            want[0] += w;
                            want[1] += if o.strength < h.strength { w } else { 0.0 };
                            want[2] += if o.strength == h.strength { w } else { 0.0 };
                        }
                        for l in 0..LANES {
                            let got = [m[h.at as usize], less[h.at as usize], same[h.at as usize]].map(|v| v.0[l] / (l + 1) as f32);
                            assert!(got.iter().zip(&want).all(|(g, w)| (g - w).abs() < 1e-3), "{} against {}: {:?} for {:?}", p, q, got, want);
                        }
                    }
                }
            }
        }
    }

    /// hands that do not block each other (the solver takes the others' hands as independent)
    fn apart() -> [Vec<f32>; 3] {
        [range(&[("AhKh", 1.0), ("7s6s", 0.5)]), range(&[("8h8d", 0.3), ("QcJc", 1.0)]), range(&[("AcAd", 0.7), ("5h4h", 1.0), ("Ts9s", 1.0)])]
    }

    /// when there is nothing to bet with, everybody gets his equity: here against every deal of the others and every card
    #[test]
    fn without_chips_everybody_gets_his_equity() {
        let spot = Spot { flop: flop("Kd8s3c"), pot: 6.0, stack: 0.0, bets: [0.5, 0.75, 0.75], raise: 0.0, turns: 49, rivers: 48, deal: 0 };
        let ranges = apart();
        let mut three = Three::new(&spot, &ranges);
        three.learn(1);
        let of = |q: usize| (0..NC).filter(|&h| ranges[q][h] > 0.0).collect::<Vec<_>>();
        let (mut share, mut deals) = (vec![[0f64; NC]; 3], vec![[0f64; NC]; 3]);
        for hands in of(0).iter().flat_map(|&a| of(1).into_iter().map(move |b| (a, b))).flat_map(|(a, b)| of(2).into_iter().map(move |c| [a, b, c])) {
            let w = (0..3).map(|q| ranges[q][hands[q]] as f64).product::<f64>();
            let dead: Vec<u8> = spot.flop.into_iter().chain(hands.iter().flat_map(|&h| [ct().cards[h].0, ct().cards[h].1])).collect();
            let deck: Vec<u8> = (0..52u8).filter(|x| !dead.contains(x)).collect();
            assert_eq!(deck.len(), 43);
            for (i, &t) in deck.iter().enumerate() {
                for &r in &deck[..i] {
                    let [x, y, z] = spot.flop;
                    let s = hands.map(|h| eval7(&[x, y, z, t, r, ct().cards[h].0, ct().cards[h].1]));
                    let top = *s.iter().max().unwrap();
                    let winners = s.iter().filter(|&&x| x == top).count() as f64;
                    (0..3).filter(|&q| s[q] == top).for_each(|q| share[q][hands[q]] += w / winners / (43.0 * 21.0));
                }
            }
            (0..3).for_each(|q| deals[q][hands[q]] += w);
        }
        let best = three.best(0);
        // against one of them alone: a pot of two players
        for (p, q) in [(0, 1), (2, 0)] {
            let alone = |x: usize| if x == p || x == q { ranges[x].clone() } else { Vec::new() };
            let want = Three::new(&spot, &[alone(0), alone(1), alone(2)]).average(p);
            let got = &three.equities(p)[q];
            assert!(of(p).iter().all(|&h| want[h] > 0.0 && (got[h] - want[h]).abs() < 1e-5), "player {} against {}", p, q);
        }
        for q in 0..3 {
            let got = three.average(q);
            for h in of(q) {
                let want = share[q][h] / deals[q][h];
                assert!((got[h] as f64 - want).abs() < 1e-4, "player {}, hand {}: {} for {}", q, h, got[h], want);
                assert!(q > 0 || (best[h] - got[h]).abs() < 1e-5, "there is nothing to choose");
            }
        }
    }

    /// The solver for two players (`postflop`) finds the same shares in the same game: hand by hand, with every turn and river card, with enough
    /// chips for every bet and with so few that the first one is everything
    #[test]
    fn with_two_players_it_is_the_game_that_postflop_solves() {
        let mut hands = [some_range(14, 5), some_range(14, 6)];
        // hands of both players, and some that one of them has more often
        let of_1 = hands[1].clone();
        hands[0].iter_mut().zip(&of_1).step_by(2).for_each(|(a, b)| *a = a.max(0.5 * b));
        for (stack, all_in, close, rounds) in [(1000.0, false, 0.05, 90), (6.0, true, 0.005, 180)] {
            let spot = Spot { flop: flop("Kd8s3c"), pot: 10.0, stack, bets: [0.5, 0.75, 0.75], raise: 3.0, turns: 49, rivers: 48, deal: 0 };
            let mut three = Three::new(&spot, &[hands[0].clone(), Vec::new(), hands[1].clone()]);
            three.learn(rounds);
            let cfg = Config { pot: 10.0, stack, bets: [vec![0.5], vec![0.75], vec![0.75]], allow_allin: all_in, turn_cards: 49, river_cards: 48, flop_runouts: 1176, ..Config::default() };
            let tree = build_tree(&cfg, &spot.flop);
            let mut two = Solver::with_options(&tree, &hands, SolverOptions { threads: 2, update: Update::AltDcfrB05, ..Default::default() });
            (0..60).for_each(|_| two.iterate());
            two.finalize_avg();
            let (gains, want) = ([three.gain(), two.exploitability() / 10.0], two.values_of_the_ranges());
            assert!(gains.iter().all(|&g| g > 0.0 && g < close), "stack {}: nobody could win much more: {:?}", stack, gains);
            for (p, q) in [(0, 0), (1, 2)] {
                let got = three.average(q);
                let off = |h: usize| (got[h] - want[p][h] / 10.0).abs();
                let mine: Vec<usize> = (0..NC).filter(|&h| hands[p][h] > 0.0).collect();
                let worst = mine.iter().copied().max_by(|&a, &b| off(a).total_cmp(&off(b))).unwrap();
                assert!(off(worst) < close, "stack {}, player {}, hand {:?}: {} of the pot, {} by the other solver", stack, p, ct().cards[worst], got[worst], want[p][worst] / 10.0);
            }
        }
    }

    /// On a full board hands with the same ranks have one plan, unless one of them has a card of the suit that can make a flush
    #[test]
    fn hands_that_make_the_same_have_one_plan() {
        let plans = |board: &str, hands: &[&str]| {
            let (plan, n) = Board::plans(&cards(board), hands.iter().map(|h| (cards(h)[0], cards(h)[1])));
            assert_eq!(n, *plan.iter().max().unwrap() as usize + 1);
            plan
        };
        let hands = ["AhKh", "KdAs", "AhKs", "AsKh", "QsJs", "7h7d", "7s7c"];
        assert_eq!(plans("Tc8d5c2s3h", &hands), [0, 0, 0, 0, 1, 2, 2], "no flush");
        assert_eq!(plans("Th8h5h2s3c", &hands), [0, 1, 2, 3, 4, 5, 6], "each has another heart, or none");
        assert_eq!(plans("Th8h5h2s3c", &["AsKd", "KcAd", "9h9s", "9d9h"]), [0, 0, 1, 1]);
    }

    /// the mean of `x` over the hands of `me`, each as often as it is dealt
    fn mean_of(three: &Three, me: usize, x: &[f32]) -> f64 {
        let deal = three.deal(me);
        let w = |h: usize| (three.ranges[me][h] * deal[h]) as f64;
        (0..NC).map(|h| w(h) * x[h] as f64).sum::<f64>() / (0..NC).map(w).sum::<f64>()
    }

    /// all of the pot goes to somebody, whatever they do
    #[test]
    fn three_players_share_the_pot() {
        for (turns, rivers, most) in [(49, 48, 1e-3), (7, 5, 1e-2)] {
            let spot = Spot { flop: flop("Kd8s3c"), pot: 6.0, stack: 40.0, bets: [0.5, 0.75, 0.75], raise: 3.0, turns, rivers, deal: 0 };
            let mut three = Three::new(&spot, &apart());
            three.learn(3);
            let shares = [0, 1, 2].map(|q| { let x = three.average(q); mean_of(&three, q, &x) });
            assert!((shares.iter().sum::<f64>() - 1.0).abs() < most, "{:?}", shares);
        }
    }

    /// 45 rounds are enough to measure with: what is remembered of the first ones (everybody calls too much, and strong hands get too much) has gone
    #[test]
    fn a_few_rounds_tell_what_hundreds_do() {
        let spot = Spot { flop: flop("Kd8s3c"), pot: 6.0, stack: 40.0, bets: [0.5, 0.75, 0.75], raise: 3.0, turns: 5, rivers: 4, deal: 0 };
        let mut three = Three::new(&spot, &[some_range(150, 1), some_range(100, 2), some_range(120, 3)]);
        let mut after = |rounds: u32| {
            three.learn(rounds - three.rounds);
            [0, 1, 2].map(|q| three.average(q))
        };
        let (few, many) = (after(45), after(300));
        for q in 0..3 {
            let off = |power: i32| mean_of(&three, q, &few[q].iter().zip(&many[q]).map(|(a, b)| (a - b).powi(power)).collect::<Vec<_>>());
            assert!(off(1).abs() < 2e-3 && off(2).sqrt() < 0.016, "player {}: his range gets {} more, his hands by {}", q, off(1), off(2).sqrt());
        }
    }

    /// The longer they learn, the less anybody can do better; and what the best answers get, by hand, agrees with that
    #[test]
    fn nobody_can_do_much_better_in_the_end() {
        let spot = Spot { flop: flop("Kd8s3c"), pot: 6.0, stack: 40.0, bets: [0.5, 0.75, 0.75], raise: 3.0, turns: 8, rivers: 6, deal: 0 };
        let ranges = [some_range(150, 1), some_range(100, 2), some_range(120, 3)];
        let mut three = Three::new(&spot, &ranges);
        let mut gains = Vec::new();
        for rounds in [10, 40, 160] {
            three.learn(rounds - three.rounds);
            let (mut could, mut shares) = (0.0, 0.0);
            for q in 0..3 {
                let (average, best) = (three.average(q), three.best(q));
                assert!((0..NC).all(|h| best[h] >= average[h] - 1e-4), "the best answer is worth no less");
                let share = mean_of(&three, q, &average);
                could += mean_of(&three, q, &best) - share;
                shares += share;
            }
            gains.push(three.gain() as f64);
            assert!((gains[gains.len() - 1] - could).abs() < 1e-3, "{} rounds: {:?}, {} by hand", rounds, gains, could);
            // (hands of two opponents that block each other are dealt too: a little more than the pot)
            assert!(shares > 0.99 && shares < 1.03, "{} rounds: {} of the pot", rounds, shares);
        }
        assert!(gains[1] < 0.2 * gains[0] && gains[2] < 0.5 * gains[1] && gains[2] < 0.02, "{:?}", gains);
    }
}
