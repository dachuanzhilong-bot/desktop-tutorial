//! Preflop game of 2 to 9 seats (6 by default, the shipped solutions): tree construction, equity-realisation payoff
//! model and export of the solved strategy in the app's binary format.
//!
//! IMPORTANT – this is an *approximation* (see docs/07-preflop-model.md):
//!   * 169 hand classes (suit isomorphism) with exact card-removal counts
//!   * a flop is only ever seen heads-up (one caller per raise level)
//!   * post-flop value of a non-all-in pot is modelled by an equity-realisation
//!     (EQR) function of position, hand shape and stack-to-pot ratio.
use crate::cards::*;
use crate::engine::*;
use crate::eqr::{Aggr, EqrTable};
use crate::equity::EquityTables;
use crate::lines::{depth, LineTable};
use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;

/// names of the seats from the back of the table, big blind first
const FROM_BACK: [&str; 6] = ["BB", "SB", "BTN", "CO", "HJ", "LJ"];

/// Names of the seats of an n-player table in preflop acting order (REFACTOR_PLAN 3-6; the rule of the web app's
/// `lib/solution/seats.ts`): the last two seats are the blinds, the seats are named from the back BB, SB, BTN, CO, HJ,
/// LJ, and a table of six or more starts with UTG, then UTG+1, UTG+2 ...  Six seats are UTG HJ CO BTN SB BB (the
/// shipped solutions), two are SB BB, nine are UTG UTG+1 UTG+2 LJ HJ CO BTN SB BB.
pub fn seat_names(n: usize) -> Vec<String> {
    assert!((2..=MAXP).contains(&n), "a table of 2 to {} seats, not {}", MAXP, n);
    let back = if n <= 5 { n } else { FROM_BACK.len().min(n - 1) };
    let front = (0..n - back).map(|i| if i == 0 { "UTG".to_string() } else { format!("UTG+{}", i) });
    front.chain(FROM_BACK[..back].iter().rev().map(|s| s.to_string())).collect()
}

/// the small blind's seat: the second to last (heads-up also the button)
pub fn sb_seat(n: usize) -> usize {
    n - 2
}

/// the big blind's seat: the last
pub fn bb_seat(n: usize) -> usize {
    n - 1
}

/// post-flop acting order of seat `p` at an n-player table (0 acts first): SB, BB, then seat 0 ... the button; heads-up
/// BB, then SB (the button)
pub fn post_rank(p: usize, n: usize) -> usize {
    if n == 2 {
        1 - p
    } else {
        (p + n - sb_seat(n)) % n
    }
}

#[derive(Clone, Debug)]
pub struct Realization {
    pub ip_mean: f32,
    pub ip_slope: f32,
    pub oop_mean: f32,
    pub oop_slope: f32,
    /// k(spr) = 1 - exp(-spr / spr_scale)
    pub spr_scale: f32,
    /// REFACTOR_PLAN 3-1: the realisation by hand class, role and aggressor, measured on solved flops (`eqr.rs`,
    /// `gen_eqr`): `R = 1 + k m`.  `None` = the hand-made means and slopes above (the output is then unchanged).
    pub table: Option<Arc<EqrTable>>,
    /// REFACTOR_PLAN 6-11: what the flop is worth to every hand class, line by line, measured on solved flops.  With it neither
    /// the hand-made realisation nor `table` is used for a pot that sees a flop.
    pub lines: Option<Arc<LineTable>>,
}

impl Default for Realization {
    fn default() -> Self {
        Realization { ip_mean: 0.10, ip_slope: 0.25, oop_mean: -0.22, oop_slope: 0.32, spr_scale: 3.5, table: None, lines: None }
    }
}

impl Realization {
    /// Heads-up (REFACTOR_PLAN 3-6, `docs/07` §2 "ヘッズアップの SB がほとんど降りない件"): the means and slopes fitted to the
    /// realisation measured on solved flops (`data/eqr-loop7.tsv`; IP on BTN's opening range, OOP on BB's defence against
    /// it, weighted by combos x frequency).  The hand-made IP line gives every hand R >= 1.04, harmless at 6 seats where
    /// only narrow ranges play in position but not heads-up, where the small blind's whole range does (it folded 1.8%).
    /// The 6 and 9 seat solutions keep the hand-made line.
    pub fn heads_up() -> Self {
        Realization { ip_mean: -0.189, ip_slope: 1.29, oop_mean: -0.274, oop_slope: 0.30, ..Realization::default() }
    }

    /// Pots with antes (REFACTOR_PLAN 5-13, `docs/07` §2 "トーナメントの係数"): in position the line fitted to solved flops
    /// (`heads_up`); out of position a steeper line set by hand so that the big blind's folds come near published levels.
    /// With either of the other two lines he never folded to a 2bb open: the antes make his price so good (18% of the pot)
    /// that the weakest hands' realisation, which hardly matters without antes, decides everything.  The realisation also
    /// falls away from 1 at smaller stack-to-pot ratios (`spr_scale` 2), for the shallow stacks tournaments are played at;
    /// the in-position line is `heads_up`'s, rescaled to be the same as there at 40bb (stack-to-pot ratio 6).
    pub fn tournament() -> Self {
        Realization { ip_mean: -0.164, ip_slope: 1.12, oop_mean: -0.43, oop_slope: 0.87, spr_scale: 2.0, table: None, lines: None }
    }

    /// What the `info` of a solution's manifest says about the value of a flop (fields of a JSON object): the numbers of the hand-made model,
    /// or how many lines were measured and the first line of the table's note
    pub fn info(&self) -> String {
        match &self.lines {
            None => format!(
                "\"model\":\"169-class CFR+, up to 3-way flops, EQR model\",\"real\":{{\"ipMean\":{},\"ipSlope\":{},\"oopMean\":{},\"oopSlope\":{},\"sprScale\":{}}}",
                self.ip_mean, self.ip_slope, self.oop_mean, self.oop_slope, self.spr_scale
            ),
            Some(t) => {
                let note: String = t.note.lines().next().unwrap_or("").chars().map(|c| if c == '"' || c == '\\' { '\'' } else { c }).collect();
                format!("\"model\":\"169-class CFR+, up to 3-way flops, measured flops\",\"lines\":{{\"count\":{},\"note\":\"{}\"}}", t.lines.len(), note)
            }
        }
    }
}

/// "playability" of a hand class in [0,1]: suitedness, connectedness, high cards.
pub fn play_score(cls: usize) -> f32 {
    let (hi, lo, suited, pair) = class_info(cls);
    let hn = hi as f32 / 12.0;
    let ln = lo as f32 / 12.0;
    if pair {
        return 0.55 + 0.40 * hn;
    }
    let gap = (hi - lo - 1) as f32;
    let conn = (1.0 - gap / 4.0).max(0.0);
    let mut s = 0.10 + 0.40 * hn + 0.20 * ln;
    if suited {
        s += 0.17;
    }
    s += 0.13 * conn;
    if hi == 12 && !suited && lo < 8 {
        s -= 0.08; // dominated ace-x offsuit
    }
    s.clamp(0.0, 1.0)
}

impl Realization {
    pub fn k(&self, spr: f32) -> f32 {
        1.0 - (-spr / self.spr_scale).exp()
    }
    pub fn factor(&self, cls: usize, ip: bool, k: f32) -> f32 {
        let pl = play_score(cls) - 0.5;
        let (m, s) = if ip { (self.ip_mean, self.ip_slope) } else { (self.oop_mean, self.oop_slope) };
        1.0 + k * (m + s * pl)
    }

    /// `factor`, knowing whether the player is the pot's aggressor, a caller or (three-way) either: with a table the
    /// measured value, without it the hand-made one (which has no aggressor)
    pub fn factor_aggr(&self, cls: usize, ip: bool, aggr: Aggr, k: f32) -> f32 {
        match &self.table {
            Some(t) => (1.0 + k * t.get(cls, ip, aggr)).max(0.05),
            None => self.factor(cls, ip, k),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Config {
    /// the number of seats, 2 to `MAXP` (REFACTOR_PLAN 3-6); 6 = the shipped solutions
    pub seats: usize,
    pub stack: f32,
    pub open: f32,
    pub sb_open: f32,
    pub bb_iso: f32,
    pub three_bet_ip_mult: f32,
    pub three_bet_oop_add: f32,
    pub four_bet_mult: f32,
    /// a 4-bet at least this fraction of the stack becomes a jam
    pub jam_threshold: f32,
    /// at stacks up to this many bb a player may also jam instead of the normal open
    pub open_jam_max: f32,
    /// at stacks up to this many bb a player may also jam (re-shove) over an open instead of the normal 3-bet
    pub shove_3bet_max: f32,
    /// REFACTOR_PLAN 3-4: a second, smaller 3-bet next to the normal one, this fraction of it rounded to 0.5bb (0.8: IP
    /// 6 / OOP 9 against a 2.5bb open, next to 7.5 / 11); the two are offered smaller first.  0 = one 3-bet size, the
    /// tree before 3-4
    pub three_bet_small: f32,
    /// whether a player may play a 3-bet or a later raise "cold", with less in the pot than the bet before it: call it
    /// (BB calling a 3-bet over a UTG open) or raise it (BB 4-betting it).  false since REFACTOR_PLAN 3-4: from the 3-bet
    /// on only the players in the pot at the level before go on, the others fold (3-bet pots stay heads-up, `docs/07`
    /// §1).  With a cold call the opener could be left with fold as the only answer to a jam and a call after his 4-bet,
    /// which made opening a loss at 40bb once the smaller 3-bet's 4-bet was below all-in; with a cold 4-bet the 3-bettor
    /// could be left with fold against the opener's jam over it, and the never-trained cold 4-bets (their reach falls
    /// to 0) made HJ and CO stop 3-betting at 100bb.  true = the tree before 3-4
    pub cold_play: bool,
    /// REFACTOR_PLAN 6-11: a 4-bet out of position is this many times the 3-bet, one in position `four_bet_mult` times
    pub four_bet_oop_mult: f32,
    /// REFACTOR_PLAN 6-11: a player with less in the pot than the bet before a 3-bet (the blinds, the seats behind) may 4-bet over it,
    /// not call it (`docs/07` §1).  Without it they only fold, and a 3-bet in position meets nobody but the opener.  So that nobody is
    /// left with fold as the only answer to an all-in, which spoiled the solutions with cold play before 3-4: over a 4-bet the ones who
    /// are in (they have opened, called or raised) may go all-in, and an all-in may be called by everybody while only the raiser is in,
    /// and by the ones who are in as the third player too (the one whose raise the all-in went over before the others).
    pub cold_four_bet: bool,
    pub real: Realization,
    /// rake in % of the pot of a hand that sees the flop (REFACTOR_PLAN 3-2, `rake.rs`); 0 = no rake
    pub rake_pct: f32,
    /// at most this many bb of rake (`rake::NO_CAP` = no cap)
    pub rake_cap: f32,
    /// REFACTOR_PLAN 5-13: the antes of a tournament hand in bb, all seats together (1 = the usual "big blind ante"); 0 = a
    /// cash game. Dead money: it is in the pot from the start and no part of a player's result, whoever paid it, and
    /// `stack` is what each player has once it is paid.
    pub ante: f32,
}

impl Config {
    /// the id of the solution (docs/03): `cash<seats>max-<bb>bb`, with antes `mtt<seats>max-<bb>bb` (`-a<bb>` when they are not
    /// the usual 1bb in all), and the rake's part
    pub fn solution_id(&self) -> String {
        let game = if self.ante > 0.0 { "mtt" } else { "cash" };
        let ante = if self.ante > 0.0 && self.ante != 1.0 { format!("-a{}", self.ante) } else { String::new() };
        format!("{}{}max-{}bb{}{}", game, self.seats, self.stack.round() as i64, ante, crate::rake::id_suffix(self.rake_pct, self.rake_cap))
    }

    /// the defaults of an n-seat table: heads-up the small blind (the button) opens 2.5bb and the realisation is
    /// `Realization::heads_up` (REFACTOR_PLAN 3-6, the owner's decision of 2026-12-16/17); any other size is `default()`
    /// with `seats = n`, so the 6 and 9 seat solutions are unchanged
    pub fn for_seats(n: usize) -> Self {
        if n == 2 {
            Config { seats: 2, sb_open: 2.5, real: Realization::heads_up(), ..Config::default() }
        } else {
            Config { seats: n, ..Config::default() }
        }
    }

    /// the defaults of a tournament hand at `n` seats with `ante` bb of antes in all and `stack` bb behind (REFACTOR_PLAN
    /// 5-13): opens to 2bb up to 40bb deep and 2.3bb deeper (the small blind to 3bb), `Realization::tournament`
    pub fn tournament(n: usize, stack: f32, ante: f32) -> Self {
        Config { seats: n, stack, ante, open: if stack <= 40.0 { 2.0 } else { 2.3 }, real: Realization::tournament(), ..Config::default() }
    }

    /// This game with flops that were measured (REFACTOR_PLAN 6-11): a pot that sees a flop is shared as `lines` says, and the tree is the
    /// larger one, in which the players behind may 4-bet over a 3-bet and a 4-bet out of position is 2.8 times the 3-bet.  Once a call of a
    /// 3-bet was worth what it really is, the button 3-bet far too much on the old tree: nobody but the opener could answer (`docs/07` §1)
    pub fn measured(mut self, lines: Arc<LineTable>) -> Self {
        self.real.lines = Some(lines);
        self.cold_four_bet = true;
        self.four_bet_oop_mult = 2.8;
        self
    }
}

impl Default for Config {
    fn default() -> Self {
        Config {
            seats: 6,
            stack: 100.0,
            open: 2.5,
            sb_open: 3.0,
            bb_iso: 4.0,
            three_bet_ip_mult: 3.0,
            three_bet_oop_add: 3.5,
            four_bet_mult: 2.3,
            jam_threshold: 0.4,
            open_jam_max: 25.0,
            shove_3bet_max: 45.0,
            three_bet_small: 0.8,
            cold_play: false,
            four_bet_oop_mult: 2.3,
            cold_four_bet: false,
            real: Realization::default(),
            rake_pct: 0.0,
            rake_cap: crate::rake::NO_CAP,
            ante: 0.0,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ActKind {
    Fold = 0,
    Call = 1,
    Raise = 2,
    AllIn = 3,
}

#[derive(Clone, Debug, Default)]
pub struct NodeMeta {
    pub actions: Vec<(u8, f32)>,
    /// for a `call` that ends the betting: (spr bucket, caller is IP, the caller's side of the pot: a caller, or either in a
    /// three-way pot)
    pub call_real: Option<(i32, bool, Aggr)>,
}

#[derive(Clone, Debug)]
enum ClassDef {
    AllIn,
    /// `kind`: who the aggressor is among the two players (0 OOP, 1 IP), 2 nobody (a limped pot), 3 three-way; 7 when the
    /// realisation has no table (the aggressor does not matter then, one class per SPR bucket as before)
    Flop { kq: i32, kind: u8 },
    /// REFACTOR_PLAN 6-11: the values of measured lines (`LineTable::like`), brought to this depth (`lines::depth`), and `crowd` of what the hands of
    /// a range take from each other.  For three players two lists of lines, if no line of three was measured
    Line { like: Vec<Vec<(usize, f32)>>, spr: f32, crowd: f32, trio: bool },
}

#[derive(Clone)]
struct St {
    /// what each seat has put in (seats past `Config::seats` stay 0)
    inv: [f32; MAXP],
    folded: [bool; MAXP],
    level: u8,
    cur: f32,
    /// the bet before `cur` (what a player who is in the pot at the previous level has put in)
    prev: f32,
    callers: u8,
    pending: Vec<usize>,
    last_raiser: Option<usize>,
}

pub struct Preflop {
    pub game: Game,
    pub meta: Vec<NodeMeta>,
    pub cfg: Config,
    #[allow(dead_code)]
    classes: Vec<ClassDef>,
    /// per node: terminal type for `terms` (0 fold, 1 flop, 2 all-in); decision nodes: 255
    pub term_type: Vec<u8>,
}

struct Builder<'a> {
    cfg: &'a Config,
    /// the number of seats
    n: usize,
    nodes: Vec<Node>,
    meta: Vec<NodeMeta>,
    term_type: Vec<u8>,
    class_ids: HashMap<i32, usize>,
    /// the same for `ClassDef::Line`: by the seats (from the back of the table), the raises, who raised last, the bet and the pots behind (bits)
    line_ids: HashMap<(Vec<usize>, u8, u8, [u32; 2]), usize>,
    #[allow(dead_code)]
    classes: Vec<ClassDef>,
}

fn round_half(x: f32) -> f32 {
    (x * 2.0).round() / 2.0
}

impl<'a> Builder<'a> {
    /// the pot: what everybody has put in, and the antes (`x + 0.0 == x`, so without them nothing changes)
    fn pot(&self, st: &St) -> f32 {
        st.inv.iter().sum::<f32>() + self.cfg.ante
    }

    fn raise_to(&self, st: &St, p: usize) -> Option<f32> {
        let c = self.cfg;
        if st.level >= 4 || st.cur >= c.stack - 1e-3 {
            return None;
        }
        let mut size = match st.level {
            0 if p == sb_seat(self.n) => c.sb_open,
            0 if p == bb_seat(self.n) => c.bb_iso,
            0 => c.open,
            1 => {
                let ip = post_rank(p, self.n) > post_rank(st.last_raiser.unwrap(), self.n);
                let base = if ip { c.three_bet_ip_mult * st.cur } else { c.three_bet_ip_mult * st.cur + c.three_bet_oop_add };
                base + st.callers as f32 * st.cur
            }
            2 if post_rank(p, self.n) > post_rank(st.last_raiser.unwrap(), self.n) => c.four_bet_mult * st.cur,
            2 => c.four_bet_oop_mult * st.cur,
            _ => c.stack,
        };
        // the first raise is the configured size (2.3bb stays 2.3bb, REFACTOR_PLAN 5-13); the computed ones go to the half bb
        if st.level > 0 {
            size = round_half(size);
        }
        if size >= c.stack * c.jam_threshold && st.level >= 2 || size >= c.stack - 1e-3 {
            size = c.stack;
        }
        if size <= st.cur + 1e-3 {
            return None;
        }
        Some(size)
    }

    /// REFACTOR_PLAN 3-4: the smaller 3-bet next to the normal one (`Config::three_bet_small` of it, rounded to 0.5bb),
    /// when that is a legal raise (at least twice the open) below the normal size; none for opens, 4-bets and later, and
    /// none when the normal 3-bet is all-in
    fn small_three_bet(&self, st: &St, normal: Option<f32>) -> Option<f32> {
        let n = normal?;
        if st.level != 1 || self.cfg.three_bet_small <= 0.0 || n >= self.cfg.stack - 1e-3 {
            return None;
        }
        let s = round_half(n * self.cfg.three_bet_small);
        (s >= 2.0 * st.cur - 1e-3 && s < n - 1e-3).then_some(s)
    }

    fn terminal(&mut self, kind: Kind, st: &St, tt: u8) -> usize {
        // no flop, no drop: a hand everybody folds to pays no rake; a flop (even one valued by the EQR model) or an
        // all-in pays it on the whole pot (the folded players' dead money included)
        let rake = if tt == 0 { 0.0 } else { crate::rake::amount(self.pot(st), self.cfg.rake_pct, self.cfg.rake_cap) };
        self.nodes.push(Node { kind, inv: st.inv, aggressor: None, rake, dead: self.cfg.ante });
        self.meta.push(NodeMeta::default());
        self.term_type.push(tt);
        self.nodes.len() - 1
    }

    /// returns (players ordered OOP -> IP, class id, terminal type 1 flop / 2 all-in / 3 three-way flop)
    fn class_for(&mut self, st: &St) -> (Vec<usize>, usize, u8) {
        let n = self.n;
        let mut live: Vec<usize> = (0..n).filter(|&p| !st.folded[p]).collect();
        assert!(live.len() == 2 || live.len() == 3, "showdown must be 2 or 3 handed");
        live.sort_by_key(|&p| post_rank(p, n));
        let allin = st.cur >= self.cfg.stack - 1e-3;
        if allin {
            let id = *self.class_ids.entry(-1).or_insert_with(|| {
                self.classes.push(ClassDef::AllIn);
                self.classes.len() - 1
            });
            return (live, id, 2);
        }
        let pot = self.pot(st);
        let spr = (self.cfg.stack - st.cur) / pot;
        if let Some(lines) = &self.cfg.real.lines {
            let trio = live.len() == 3;
            let about = |who: &[usize]| (who.iter().map(|&p| n - 1 - p).collect::<Vec<_>>(), who.iter().position(|&p| st.last_raiser == Some(p)).unwrap_or(who.len()) as u8);
            let like = |who: &[usize]| {
                let (seats, kind) = about(who);
                lines.like(&seats, st.level, st.cur, kind, spr, self.cfg.ante)
            };
            let (seats, kind) = about(&live);
            let id = *self.line_ids.entry((seats, st.level, kind, [st.cur, spr].map(f32::to_bits))).or_insert_with(|| {
                let mut of = vec![like(&live)];
                if trio && of[0].is_empty() {
                    // three players, and no line of three was measured: the lines of the two that each of the others plays against the last
                    of = [0, 1].map(|p| like(&[live[p], live[2]])).into();
                }
                assert!(of.iter().all(|l| !l.is_empty()), "no measured line");
                self.classes.push(ClassDef::Line { like: of, spr, crowd: lines.crowded_at(spr), trio });
                self.classes.len() - 1
            });
            return (live, id, if trio { 3 } else { 1 });
        }
        let kq = (self.cfg.real.k(spr) * 32.0).round() as i32;
        let kind: u8 = if self.cfg.real.table.is_none() {
            7
        } else if live.len() == 3 {
            3
        } else {
            // live is ordered OOP -> IP
            match st.last_raiser {
                Some(r) if r == live[1] => 1,
                Some(r) if r == live[0] => 0,
                _ => 2,
            }
        };
        let id = *self.class_ids.entry((kq << 3) | kind as i32).or_insert_with(|| {
            self.classes.push(ClassDef::Flop { kq, kind });
            self.classes.len() - 1
        });
        let tt = if live.len() == 3 { 3 } else { 1 };
        (live, id, tt)
    }

    fn build(&mut self, st: &St) -> usize {
        let n = self.n;
        let live: Vec<usize> = (0..n).filter(|&p| !st.folded[p]).collect();
        if live.len() == 1 {
            return self.terminal(Kind::Fold { winner: live[0] }, st, 0);
        }
        if st.pending.is_empty() {
            let (order, class, tt) = self.class_for(st);
            let kind = if order.len() == 3 {
                Kind::Showdown3 { p: [order[0], order[1], order[2]], class }
            } else if tt == 2 {
                Kind::Showdown { x: order[0], y: order[1], class }
            } else {
                // heads-up flop: x = in position, y = out of position
                Kind::Showdown { x: order[1], y: order[0], class }
            };
            return self.terminal(kind, st, tt);
        }
        let p = st.pending[0];
        let to_call = st.cur - st.inv[p];
        // (kind, to, next state)
        let mut acts: Vec<(ActKind, f32, St)> = Vec::new();
        if to_call > 1e-6 {
            let mut n = st.clone();
            n.folded[p] = true;
            n.pending.remove(0);
            acts.push((ActKind::Fold, 0.0, n));
        }
        // players already matched to the current bet (the raiser included)
        let matched = (0..n).filter(|&q| !st.folded[q] && (st.inv[q] - st.cur).abs() < 1e-4).count();
        // from the 3-bet on, a player with less in than the bet before this raise does not call it, and raises it only with
        // `cold_four_bet`: a 3-bet always, a 4-bet when he has put in more than a blind
        let cold = st.level >= 2 && !self.cfg.cold_play && st.inv[p] < st.prev - 1e-4;
        let entered = st.inv[p] > 1.0 + 1e-4;
        let cold_raise = self.cfg.cold_four_bet && (st.level == 2 || entered);
        let can_call = if self.cfg.cold_four_bet && st.level >= 2 && st.cur >= self.cfg.stack - 1e-3 {
            // an all-in: the third place is for a player who is in, and kept for the one whose raise it went over until he has acted
            let raised = |q: usize| st.inv[q] > st.prev - 1e-4;
            matched <= if entered && (raised(p) || !st.pending.iter().any(|&q| raised(q))) { 2 } else { 1 }
        } else if cold {
            false
        } else if st.level == 0 {
            p == sb_seat(n) || p == bb_seat(n)
        } else if st.level == 1 && st.cur >= self.cfg.stack - 1e-3 {
            to_call > 1e-6 && matched <= 1 // an open-jam can be called by one player only (no three-way all-ins)
        } else if st.level == 1 {
            to_call > 1e-6 && matched <= 2 // up to three players see the flop of a single-raised pot
        } else {
            to_call > 1e-6 && matched <= 1 // 3-bet pots and deeper stay heads-up
        };
        let mut call_real = None;
        if can_call {
            let mut n = st.clone();
            n.inv[p] = st.cur;
            if st.level > 0 {
                n.callers += 1;
            }
            n.pending.remove(0);
            if n.pending.is_empty() {
                // the call closes the action -> remember which realisation applies
                let live2: Vec<usize> = (0..self.n).filter(|&q| !n.folded[q]).collect();
                if n.cur < self.cfg.stack - 1e-3 {
                    let pot = self.pot(&n);
                    let spr = (self.cfg.stack - n.cur) / pot;
                    let kq = (self.cfg.real.k(spr) * 32.0).round() as i32;
                    let is_ip = live2.iter().all(|&q| q == p || post_rank(p, self.n) > post_rank(q, self.n));
                    call_real = Some((kq, is_ip, if live2.len() == 3 { Aggr::Mixed } else { Aggr::Caller }));
                }
            }
            acts.push((ActKind::Call, st.cur, n));
        }
        let normal = if cold && !cold_raise { None } else { self.raise_to(st, p) };
        // short stacks: a jam is a real option next to the normal raise (open-shove, re-shove over an open)
        let jam_too = st.cur < self.cfg.stack - 1e-3
            && ((st.level == 0 && self.cfg.stack <= self.cfg.open_jam_max) || (st.level == 1 && st.callers == 0 && self.cfg.stack <= self.cfg.shove_3bet_max))
            && normal.map(|x| x < self.cfg.stack - 1e-3).unwrap_or(false);
        let mut sizes: Vec<f32> = self.small_three_bet(st, normal).into_iter().chain(normal).collect();
        if jam_too {
            sizes.push(self.cfg.stack);
        }
        for size in sizes {
            let mut n = st.clone();
            n.inv[p] = size;
            n.level += 1;
            n.prev = st.cur;
            n.cur = size;
            n.callers = 0;
            n.last_raiser = Some(p);
            n.pending = (1..self.n).map(|i| (p + i) % self.n).filter(|&q| !n.folded[q]).collect();
            let kind = if size >= self.cfg.stack - 1e-3 { ActKind::AllIn } else { ActKind::Raise };
            acts.push((kind, size, n));
        }
        let idx = self.nodes.len();
        self.nodes.push(Node { kind: Kind::Fold { winner: 0 }, inv: st.inv, aggressor: st.last_raiser, rake: 0.0, dead: self.cfg.ante });
        self.meta.push(NodeMeta {
            actions: acts.iter().map(|(k, t, _)| (*k as u8, *t)).collect(),
            call_real,
        });
        self.term_type.push(255);
        let mut children = Vec::new();
        for (_, _, n) in &acts {
            children.push(self.build(n));
        }
        self.nodes[idx].kind = Kind::Decision { player: p, children };
        idx
    }
}

pub fn build_preflop(cfg: &Config, t: &EquityTables) -> Preflop {
    let n = cfg.seats;
    assert!((2..=MAXP).contains(&n), "a table of 2 to {} seats, not {}", MAXP, n);
    let mut b = Builder {
        cfg,
        n,
        nodes: Vec::new(),
        meta: Vec::new(),
        term_type: Vec::new(),
        class_ids: HashMap::new(),
        line_ids: HashMap::new(),
        classes: Vec::new(),
    };
    let mut inv = [0f32; MAXP];
    inv[sb_seat(n)] = 0.5;
    inv[bb_seat(n)] = 1.0;
    let st = St {
        inv,
        folded: [false; MAXP],
        level: 0,
        cur: 1.0,
        prev: 0.0,
        callers: 0,
        pending: (0..n).collect(),
        last_raiser: None,
    };
    b.build(&st);

    let k = NUM_CLASSES;
    let mut compat = vec![0f32; k * k];
    for a in 0..k {
        for c in 0..k {
            compat[a * k + c] = t.n[a * k + c] / (class_count(a) * class_count(c)) as f32;
        }
    }
    let prior: Vec<f32> = (0..k).map(|c| class_count(c) as f32 / 1326.0).collect();
    let pm = build_pm(k, &compat, &prior);

    // measured lines share a pot by the equity and something for each hand: all pots use the same matrices (`Class::Added`)
    let added = cfg.real.lines.as_ref().map(|lines| Added {
        even: (0..k * k).map(|i| pm[i % k * k + i / k] * t.eq[i % k * k + i / k]).collect(),
        own: lines.own,
        alike: if lines.crowded() { crate::lines::alike(&lines.alike) } else { vec![0.0; k * k] },
        cards: (0..k * k).all(|i| t.n[i] == disjoint_pairs(i / k, i % k) as f32),
    });
    let mut classes = Vec::new();
    for def in &b.classes {
        match def {
            ClassDef::AllIn if added.is_some() => classes.push(Class::Added { above: vec![vec![0.0; k]; 3], crowd: 0.0 }),
            ClassDef::AllIn => {
                let mut m = vec![0f32; k * k];
                for i in 0..k * k {
                    m[i] = pm[i] * t.eq[i];
                }
                classes.push(Class::Table { a: m.clone(), b: m });
            }
            ClassDef::Line { like, spr, crowd, trio } => {
                let lines = &cfg.real.lines.as_ref().expect("a line without a table").lines;
                // what the hands of player `p` are worth by these lines, each as deep as this pot
                let worth = |like: &[(usize, f32)], p: usize| -> Vec<f32> {
                    let parts: Vec<(f32, &Vec<f32>)> = like.iter().map(|&(i, part)| (part * depth(*spr) / depth(lines[i].spr), &lines[i].bonus[p])).collect();
                    (0..k).map(|h| parts.iter().map(|(w, bonus)| w * bonus[h]).sum()).collect()
                };
                let above = match (&like[..], trio) {
                    // (the first of a showdown of two is in position)
                    ([of], false) => vec![worth(of, 1), worth(of, 0)],
                    ([of], true) => (0..3).map(|p| worth(of, p)).collect(),
                    // everybody gets a third of what he would get against each of the others
                    _ => {
                        let [oop, ip] = [0, 1].map(|p| worth(&like[0], p).iter().zip(worth(&like[1], p)).map(|(a, b)| (a + b) / 3.0).collect::<Vec<f32>>());
                        vec![oop.clone(), oop.iter().zip(&ip).map(|(a, b)| (a + b) / 2.0).collect(), ip]
                    }
                };
                classes.push(Class::Added { above, crowd: *crowd });
            }
            &ClassDef::Flop { kq, kind } => {
                let kk = kq as f32 / 32.0;
                let (a_ip, a_oop) = match kind {
                    0 => (Aggr::Caller, Aggr::Aggressor),
                    1 => (Aggr::Aggressor, Aggr::Caller),
                    3 => (Aggr::Mixed, Aggr::Mixed),
                    _ => (Aggr::Caller, Aggr::Caller),
                };
                let r_ip: Vec<f32> = (0..k).map(|h| cfg.real.factor_aggr(h, true, a_ip, kk)).collect();
                let r_oop: Vec<f32> = (0..k).map(|h| cfg.real.factor_aggr(h, false, a_oop, kk)).collect();
                let mut ma = vec![0f32; k * k];
                let mut mb = vec![0f32; k * k];
                for a in 0..k {
                    for c in 0..k {
                        let e = t.eq[a * k + c];
                        let ip_w = e * r_ip[a];
                        let oop_w = (1.0 - e) * r_oop[c];
                        let den = ip_w + oop_w;
                        let s = if den > 1e-9 { ip_w / den } else { 0.5 };
                        ma[a * k + c] = pm[a * k + c] * s; // rows = IP, cols = OOP
                        mb[c * k + a] = pm[c * k + a] * (1.0 - s); // rows = OOP, cols = IP
                    }
                }
                classes.push(Class::Table { a: ma, b: mb });
            }
        }
    }
    let game = Game {
        n_players: n,
        k,
        pm: vec![pm; n],
        prior: vec![prior; n],
        classes,
        added,
        nodes: b.nodes,
        raw_eq: Some(t.eq.clone()),
    };
    Preflop { game, meta: b.meta, cfg: cfg.clone(), classes: b.classes, term_type: b.term_type }
}

// ------------------------------------------------------------------ reporting

/// Find a decision node from a path string such as "FFFRF" (F fold, C call, R raise/all-in).
pub fn find_node(pf: &Preflop, path: &str) -> Option<usize> {
    let mut cur = 0usize;
    for ch in path.chars() {
        let kinds = &pf.meta[cur].actions;
        let want: &[u8] = match ch {
            'F' => &[0],
            'C' => &[1],
            'R' => &[2, 3],
            _ => return None,
        };
        let ai = kinds.iter().position(|(k, _)| want.contains(k))?;
        match &pf.game.nodes[cur].kind {
            Kind::Decision { children, .. } => cur = children[ai],
            _ => return None,
        }
    }
    matches!(pf.game.nodes[cur].kind, Kind::Decision { .. }).then_some(cur)
}

/// Find a decision node from a position key such as "F-F-F-R2.5-F-R11" (docs/03 "局面キー": F fold, C call or X check,
/// R<to> raise, A<to> all-in; "root" is the root).  Unlike `find_node`'s "R", a key names the raise size.
pub fn find_key(pf: &Preflop, key: &str) -> Option<usize> {
    let mut cur = 0usize;
    if key != "root" {
        for token in key.split('-') {
            let ai = pf.meta[cur].actions.iter().position(|&(k, to)| crate::solution_io::key_token_matches(k, to, token))?;
            match &pf.game.nodes[cur].kind {
                Kind::Decision { children, .. } => cur = children[ai],
                _ => return None,
            }
        }
    }
    matches!(pf.game.nodes[cur].kind, Kind::Decision { .. }).then_some(cur)
}

/// Combo-weighted action frequencies of the acting range at a node.
pub fn node_summary(pf: &Preflop, ev: &[Option<NodeEval>], node: usize) -> Option<(f32, Vec<f32>)> {
    let e = ev[node].as_ref()?;
    let k = pf.game.k;
    let na = pf.meta[node].actions.len();
    let mut tot = 0f64;
    let mut fr = vec![0f64; na];
    for h in 0..k {
        let w = class_count(h) as f64 * e.weight[h] as f64;
        tot += w;
        for a in 0..na {
            fr[a] += w * e.freq[a * k + h] as f64;
        }
    }
    if tot <= 0.0 {
        return None;
    }
    // fraction of all 1326 combos that reach the node (range width) and the action mix
    Some(((tot / 1326.0) as f32, fr.iter().map(|x| (*x / tot) as f32).collect()))
}

pub fn act_name(k: u8) -> &'static str {
    match k {
        0 => "F",
        1 => "C",
        2 => "R",
        _ => "A",
    }
}

/// How far a solution is from an equilibrium of its own model: the most (bb) that an action played in 30% and more of the cases is worth less
/// than the best one, over the nodes reached in 2%, 0.1% and 0.01% of the hands (web's solution.test.ts wants less than 0.05 and 0.15), and what
/// all such choices together cost per hand
pub fn unsettled(prior: &[Vec<f32>], ev: &[Option<NodeEval>]) -> ([f32; 3], f64) {
    let (mut gaps, mut loss) = ([0f32; 3], 0f64);
    for e in ev.iter().flatten() {
        let k = e.weight.len();
        let range: Vec<f32> = prior[e.player].iter().zip(&e.weight).map(|(p, w)| p * w).collect();
        let width: f32 = range.iter().sum();
        for h in (0..k).filter(|_| width > 0.0) {
            let best = e.ev.iter().skip(h).step_by(k).fold(f32::MIN, |m, &v| m.max(v));
            for (f, v) in e.freq.iter().skip(h).step_by(k).zip(e.ev.iter().skip(h).step_by(k)) {
                loss += (e.reach * range[h] / width * f * (best - v)) as f64;
                if *f >= 0.3 && e.weight[h] >= 0.05 {
                    for (gap, _) in gaps.iter_mut().zip([0.02, 0.001, 0.0001]).filter(|(_, from)| e.reach >= *from) {
                        *gap = gap.max(best - v);
                    }
                }
            }
        }
    }
    (gaps, loss)
}

pub fn report(pf: &Preflop, ev: &[Option<NodeEval>]) -> String {
    // position keys (`find_key`) at the configured sizes (`f32` prints 3.0 as "3", like the position keys); a line the tree
    // does not have is left out.  Every table has the first-in lines; the lines after them are those of the last six seats
    // (at a bigger table once the seats in front of them have folded), and the big blind against the first seat's open.
    let n = pf.cfg.seats;
    let names = seat_names(n);
    let mut lines: Vec<(String, String)> =
        (0..n - 1).map(|i| (format!("{} RFI", names[i]), if i == 0 { "root".to_string() } else { vec!["F"; i].join("-") })).collect();
    if n >= 6 {
        let front = "F-".repeat(n - 6);
        let first = &names[n - 6];
        let (open, sb_open) = (format!("R{}", pf.cfg.open), format!("R{}", pf.cfg.sb_open));
        for (name, key) in [
            ("BB vs SB limp".to_string(), "F-F-F-F-C".to_string()),
            ("BB vs SB open".to_string(), format!("F-F-F-F-{}", sb_open)),
            ("BB vs BTN open".to_string(), format!("F-F-F-{}-F", open)),
            ("BB vs CO open".to_string(), format!("F-F-{}-F-F", open)),
            (format!("BB vs {} open", first), format!("{}-F-F-F-F", open)),
            (format!("BTN vs {} open", first), format!("{}-F-F", open)),
        ] {
            lines.push((name, format!("{}{}", front, key)));
        }
        if n > 6 {
            lines.push((format!("BB vs {} open", names[0]), format!("{}{}", open, "-F".repeat(n - 2))));
        }
        // the button's answers to the blinds' 3-bets, the normal (bigger) size first
        for (who, line, after) in [("SB", format!("{}F-F-F-{}", front, open), "-F"), ("BB", format!("{}F-F-F-{}-F", front, open), "")] {
            let Some(node) = find_key(pf, &line) else { continue };
            let raises: Vec<f32> = pf.meta[node].actions.iter().filter(|a| a.0 == 2).map(|a| a.1).collect();
            for (i, to) in raises.iter().rev().enumerate() {
                let size = if i == 0 { String::new() } else { format!(" {}", to) };
                lines.push((format!("BTN open vs {} 3bet{}", who, size), format!("{}-R{}{}", line, to, after)));
            }
        }
    }
    // heads-up (REFACTOR_PLAN 3-6): the small blind (the button) opens or limps; the big blind 3-bets out of position.
    // The keys follow the configured sizes (`f32` prints 3.0 as "3", like the position keys).
    if n == 2 {
        let open = format!("R{}", pf.cfg.sb_open);
        lines.push(("BB vs SB limp".to_string(), "C".to_string()));
        lines.push(("BB vs SB open".to_string(), open.clone()));
        lines.push(("SB limp vs BB raise".to_string(), format!("C-R{}", pf.cfg.bb_iso)));
        if let Some(node) = find_key(pf, &open) {
            for &(kind, to) in &pf.meta[node].actions {
                if kind == 2 {
                    lines.push((format!("SB open vs BB 3bet {}", to), format!("{}-R{}", open, to)));
                }
            }
        }
    }
    let mut s = String::new();
    for (name, key) in lines {
        if let Some(n) = find_key(pf, &key) {
            if let Some((width, mix)) = node_summary(pf, ev, n) {
                let acts: Vec<String> = pf.meta[n]
                    .actions
                    .iter()
                    .zip(mix.iter())
                    .map(|((k, to), f)| format!("{}{}:{:5.1}%", act_name(*k), if *to > 0.0 { format!("{:.1}", to) } else { String::new() }, f * 100.0))
                    .collect();
                let _ = writeln!(s, "{:<22} reach {:5.1}%  {}", name, width * 100.0, acts.join("  "));
            }
        }
    }
    s
}

// ------------------------------------------------------------------ export

pub fn quantize_freq(f: &[f32]) -> Vec<u8> {
    // largest remainder so that the u8 values sum to exactly 255
    let total: f32 = f.iter().sum();
    let na = f.len();
    let scaled: Vec<f32> = f.iter().map(|x| if total > 0.0 { x / total * 255.0 } else { 255.0 / na as f32 }).collect();
    let mut q: Vec<u8> = scaled.iter().map(|x| x.floor() as u8).collect();
    let mut rem = 255i32 - q.iter().map(|&x| x as i32).sum::<i32>();
    let mut order: Vec<usize> = (0..na).collect();
    order.sort_by(|&a, &b| (scaled[b] - scaled[b].floor()).partial_cmp(&(scaled[a] - scaled[a].floor())).unwrap());
    let mut i = 0;
    while rem > 0 {
        q[order[i % na]] += 1;
        rem -= 1;
        i += 1;
    }
    q
}

pub struct ExportStats {
    pub nodes: usize,
    pub bytes: usize,
}

/// What a call that ends the betting realises of its equity, by hand class (`None`: others act after it).  It is the model's factor;
/// with measured lines (REFACTOR_PLAN 6-11) it is the share of the pot that the value of the call stands for, over the equity
/// against the raiser (when three players see the flop a third of the pot is even).
fn realisation(pf: &Preflop, node: usize, e: &NodeEval) -> Option<Vec<f32>> {
    let (kq, ip, aggr) = pf.meta[node].call_real?;
    let k = pf.game.k;
    if pf.cfg.real.lines.is_none() {
        return Some((0..k).map(|h| pf.cfg.real.factor_aggr(h, ip, aggr, kq as f32 / 32.0)).collect());
    }
    let Kind::Decision { player, children } = &pf.game.nodes[node].kind else { return None };
    let call = pf.meta[node].actions.iter().position(|a| a.0 == ActKind::Call as u8)?;
    let end = &pf.game.nodes[children[call]];
    let even = if matches!(end.kind, Kind::Showdown3 { .. }) { 1.5 } else { 1.0 };
    let pot = end.pot() - end.rake;
    Some((0..k).map(|h| even * (e.ev[call * k + h] + end.inv[*player]) / pot / e.eq[h].max(0.01)).collect())
}

/// Write `manifest.json` and one raw `.bin` per chunk into `dir`.
/// (gzip is applied by `web/scripts/pack-solutions.mjs`; the crate has no deps.)
pub fn export(
    pf: &Preflop,
    ev: &[Option<NodeEval>],
    dir: &str,
    id: &str,
    info: &str,
    min_reach: f32,
) -> std::io::Result<ExportStats> {
    std::fs::create_dir_all(dir)?;
    let g = &pf.game;
    let k = g.k;

    // keep decision nodes that are actually played
    let keep: Vec<bool> = (0..g.nodes.len())
        .map(|i| matches!(g.nodes[i].kind, Kind::Decision { .. }) && ev[i].as_ref().map(|e| e.reach >= min_reach).unwrap_or(false))
        .collect();

    // DFS numbering + chunk assignment
    let mut new_id = vec![-1i32; g.nodes.len()];
    let mut order: Vec<usize> = Vec::new();
    let mut chunk_of: HashMap<usize, String> = HashMap::new();
    fn dfs(
        pf: &Preflop,
        keep: &[bool],
        i: usize,
        chunk: &str,
        order: &mut Vec<usize>,
        new_id: &mut Vec<i32>,
        chunk_of: &mut HashMap<usize, String>,
    ) {
        if !keep[i] {
            return;
        }
        new_id[i] = order.len() as i32;
        order.push(i);
        chunk_of.insert(i, chunk.to_string());
        if let Kind::Decision { player, children } = &pf.game.nodes[i].kind {
            for (ai, &c) in children.iter().enumerate() {
                let (kind, _) = pf.meta[i].actions[ai];
                let ch = if chunk == "root" && kind != 0 {
                    format!("{}-{}", seat_names(pf.cfg.seats)[*player].to_lowercase(), if kind == 1 { "limp" } else { "open" })
                } else {
                    chunk.to_string()
                };
                dfs(pf, keep, c, &ch, order, new_id, chunk_of);
            }
        }
    }
    dfs(pf, &keep, 0, "root", &mut order, &mut new_id, &mut chunk_of);

    let mut chunk_names: Vec<String> = Vec::new();
    for &i in &order {
        let c = &chunk_of[&i];
        if !chunk_names.contains(c) {
            chunk_names.push(c.clone());
        }
    }

    // manifest (`rake` only with rake, `game` and `ante` only with antes: without them it is the manifest made before they
    // existed, docs/03)
    let mut js = String::new();
    let rake = crate::rake::json(pf.cfg.rake_pct, pf.cfg.rake_cap).map(|r| format!(",\"rake\":{}", r)).unwrap_or_default();
    let ante = if pf.cfg.ante > 0.0 { format!(",\"game\":\"mtt\",\"ante\":{}", pf.cfg.ante) } else { String::new() };
    let _ = write!(
        js,
        "{{\"format\":1,\"id\":\"{}\",\"players\":[{}],\"stack\":{},\"blinds\":[0.5,1]{}{},\"info\":{},\"chunks\":[{}],\"nodes\":[",
        id,
        seat_names(pf.cfg.seats).iter().map(|p| format!("\"{}\"", p)).collect::<Vec<_>>().join(","),
        pf.cfg.stack,
        ante,
        rake,
        info,
        chunk_names.iter().map(|c| format!("\"{}\"", c)).collect::<Vec<_>>().join(",")
    );
    for (n, &i) in order.iter().enumerate() {
        let (player, children) = match &g.nodes[i].kind {
            Kind::Decision { player, children } => (*player, children),
            _ => unreachable!(),
        };
        let e = ev[i].as_ref().unwrap();
        if n > 0 {
            js.push(',');
        }
        let acts: Vec<String> = children
            .iter()
            .enumerate()
            .map(|(ai, &c)| {
                let (kind, to) = pf.meta[i].actions[ai];
                let (child, term) = if keep[c] {
                    (new_id[c], -1)
                } else {
                    match g.nodes[c].kind {
                        Kind::Decision { .. } => (-2, -1),
                        _ => (-1, pf.term_type[c] as i32),
                    }
                };
                format!("[{},{},{},{}]", kind, to, child, term)
            })
            .collect();
        let chunk_idx = chunk_names.iter().position(|c| c == &chunk_of[&i]).unwrap();
        let _ = write!(js, "[{},{:.6},{},[{}]]", player, e.reach, chunk_idx, acts.join(","));
    }
    js.push_str("]}");
    std::fs::write(format!("{}/manifest.json", dir), js)?;

    // chunk files
    let mut total_bytes = 0;
    for (ci, name) in chunk_names.iter().enumerate() {
        let mut buf: Vec<u8> = Vec::new();
        buf.extend_from_slice(b"TSR1");
        let members: Vec<usize> = order.iter().cloned().filter(|i| &chunk_of[i] == name).collect();
        buf.extend_from_slice(&(members.len() as u32).to_le_bytes());
        for &i in &members {
            let e = ev[i].as_ref().unwrap();
            let na = pf.meta[i].actions.len();
            buf.extend_from_slice(&(new_id[i] as u32).to_le_bytes());
            buf.push(na as u8);
            let real = realisation(pf, i, e);
            buf.push(if real.is_some() { 1 } else { 0 });
            for h in 0..k {
                buf.push((e.weight[h].clamp(0.0, 1.0) * 255.0).round() as u8);
            }
            for h in 0..k {
                buf.push((e.eq.get(h).copied().unwrap_or(0.5).clamp(0.0, 1.0) * 255.0).round() as u8);
            }
            // freq[a][h]
            let mut fq = vec![0u8; na * k];
            for h in 0..k {
                let f: Vec<f32> = (0..na).map(|a| e.freq[a * k + h]).collect();
                let q = quantize_freq(&f);
                for a in 0..na {
                    fq[a * k + h] = q[a];
                }
            }
            buf.extend_from_slice(&fq);
            for a in 0..na {
                for h in 0..k {
                    let v = (e.ev[a * k + h] * 256.0).round().clamp(-32000.0, 32000.0) as i16;
                    buf.extend_from_slice(&v.to_le_bytes());
                }
            }
            for r in real.into_iter().flatten() {
                buf.push((r * 100.0).round().clamp(0.0, 255.0) as u8);
            }
        }
        total_bytes += buf.len();
        std::fs::write(format!("{}/chunk-{}.bin", dir, ci), buf)?;
    }
    Ok(ExportStats { nodes: order.len(), bytes: total_bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// the sizes of the tree with one 3-bet size (before REFACTOR_PLAN 3-4; `three_bet_small` 0, cold calls)
    #[test]
    fn sizing_table() {
        let cfg = Config { three_bet_small: 0.0, cold_play: true, ..Config::default() };
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        let pf = build_preflop(&cfg, &t);
        // UTG open 2.5, then HJ 3-bet (IP) to 7.5, UTG 4-bet to 17.5, jam
        let n = find_node(&pf, "R").unwrap();
        assert_eq!(pf.meta[n].actions[2], (2, 7.5));
        let n = find_node(&pf, "RR").unwrap();
        assert_eq!(pf.meta[n].actions.last().unwrap(), &(2u8, 17.5));
        // BB 3-bet vs BTN open is OOP-sized
        let n = find_node(&pf, "FFFRF").unwrap();
        assert_eq!(pf.meta[n].actions.last().unwrap(), &(2u8, 11.0));
        // every showdown is heads-up, tree is finite and non-trivial
        assert!(pf.game.nodes.len() > 1000);
    }

    /// REFACTOR_PLAN 3-4: every 3-bet comes in two sizes, the smaller (0.8 of the normal one, 0.5bb) first; 4-bets and
    /// opens keep one size; with `three_bet_small` 0 the tree is the one-size tree
    #[test]
    fn two_three_bet_sizes_smaller_first() {
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        let pf = build_preflop(&Config::default(), &t);
        let acts = |key: &str| pf.meta[find_key(&pf, key).unwrap_or_else(|| panic!("no node {}", key))].actions.clone();
        // HJ over a UTG open (in position): 6 and 7.5; BB over a BTN open (out of position): 9 and 11
        assert_eq!(acts("R2.5"), vec![(0, 0.0), (1, 2.5), (2, 6.0), (2, 7.5)]);
        assert_eq!(acts("F-F-F-R2.5-F"), vec![(0, 0.0), (1, 2.5), (2, 9.0), (2, 11.0)]);
        // a squeeze over an open and a call: 8 and 10 in position; BB over the small blind's open (in position): 7 and 9
        assert_eq!(acts("R2.5-C"), vec![(0, 0.0), (1, 2.5), (2, 8.0), (2, 10.0)]);
        assert_eq!(acts("F-F-F-F-R3"), vec![(0, 0.0), (1, 3.0), (2, 7.0), (2, 9.0)]);
        // one 4-bet size over either 3-bet (2.3 times it), by the opener
        assert_eq!(acts("R2.5-R6-F-F-F-F").last(), Some(&(2u8, 14.0)));
        assert_eq!(acts("R2.5-R7.5-F-F-F-F").last(), Some(&(2u8, 17.5)));
        assert_eq!(acts("R2.5-R7.5-F-F-F-F").iter().filter(|a| a.0 == 2).count(), 1);
        // a short stack keeps the re-shove after the two 3-bets
        let short = build_preflop(&Config { stack: 20.0, ..Config::default() }, &t);
        let n = find_key(&short, "F-F-F-R2.5-F").unwrap();
        assert_eq!(short.meta[n].actions, vec![(0, 0.0), (1, 2.5), (2, 9.0), (2, 11.0), (3, 20.0)]);
        // `three_bet_small` 0 and cold calls: one size, the tree before 3-4 (whose node count the docs give as 6,309 decisions)
        let one = build_preflop(&Config { three_bet_small: 0.0, cold_play: true, ..Config::default() }, &t);
        assert_eq!(one.meta[find_key(&one, "F-F-F-R2.5-F").unwrap()].actions, vec![(0, 0.0), (1, 2.5), (2, 11.0)]);
        let decisions = |p: &Preflop| p.game.nodes.iter().filter(|n| matches!(n.kind, Kind::Decision { .. })).count();
        assert_eq!(decisions(&one), 6309);
        // the second size adds decisions to the tree of the same rules with one size
        let one_size = build_preflop(&Config { three_bet_small: 0.0, ..Config::default() }, &t);
        assert!(decisions(&pf) > decisions(&one_size));
        // a key names the size; the old path's "R" takes the first (smaller) one
        assert_eq!(find_node(&pf, "R"), find_key(&pf, "R2.5"));
        assert_eq!(find_node(&pf, "RR"), find_key(&pf, "R2.5-R6"));
        assert_eq!(find_key(&pf, "root"), Some(0));
        assert_eq!(find_key(&pf, "R2.5-R7"), None);
    }

    /// REFACTOR_PLAN 3-4: nobody plays a 3-bet or a later raise cold (calls or raises it with less in than the bet before
    /// it; `docs/07` §1).  A cold call let the opener be left with fold as the only answer to a jam and a call after his
    /// 4-bet (the 40bb solution stopped opening UTG and HJ), a cold 4-bet the 3-bettor against the opener's jam (and HJ
    /// and CO stopped 3-betting at 100bb).  The ones in the pot at the level before go on; with `cold_play` the tree is
    /// the one before 3-4.
    #[test]
    fn no_cold_play_of_a_3_bet() {
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        let pf = build_preflop(&Config { stack: 40.0, ..Config::default() }, &t);
        let acts = |p: &Preflop, key: &str| p.meta[find_key(p, key).unwrap_or_else(|| panic!("no node {}", key))].actions.clone();
        // UTG opens, BTN 3-bets to 6: the blinds only fold (no cold call, no cold 4-bet)
        assert_eq!(acts(&pf, "R2.5-F-F-R6"), vec![(0, 0.0)]);
        assert_eq!(acts(&pf, "R2.5-F-F-R6-F"), vec![(0, 0.0)]);
        assert_eq!(find_key(&pf, "R2.5-F-F-R6-F-C"), None);
        assert_eq!(find_key(&pf, "R2.5-F-F-R6-F-R14"), None);
        // the opener calls or 4-bets, and calls a jam over his 4-bet
        assert_eq!(acts(&pf, "R2.5-F-F-R6-F-F"), vec![(0, 0.0), (1, 6.0), (2, 14.0)]);
        assert_eq!(acts(&pf, "R2.5-F-F-R6-F-F-R14-A40"), vec![(0, 0.0), (1, 40.0)]);
        // a squeeze: the opener and the player who called the open may both call it (the first call closes the pot)
        assert_eq!(acts(&pf, "R2.5-C-F-R10-F-F").iter().filter(|a| a.0 == 1).count(), 1);
        assert_eq!(acts(&pf, "R2.5-C-F-R10-F-F-F").iter().filter(|a| a.0 == 1).count(), 1);
        // the opener 4-bets the squeeze (all-in at 40bb): the player who only called the open folds, the squeezer goes on
        assert_eq!(acts(&pf, "R2.5-C-F-R10-F-F-A40"), vec![(0, 0.0)]);
        assert_eq!(acts(&pf, "R2.5-C-F-R10-F-F-A40-F"), vec![(0, 0.0), (1, 40.0)]);
        // HJ 3-bets UTG: the players behind fold, UTG goes on, and HJ answers UTG's 4-bet
        assert_eq!(acts(&pf, "R2.5-R6"), vec![(0, 0.0)]);
        assert_eq!(acts(&pf, "R2.5-R6-F-F-F-F"), vec![(0, 0.0), (1, 6.0), (2, 14.0)]);
        assert_eq!(acts(&pf, "R2.5-R6-F-F-F-F-R14"), vec![(0, 0.0), (1, 14.0), (3, 40.0)]);
        // the big blind still calls an open (no 3-bet yet) and the small blind's limp-raise
        assert!(acts(&pf, "F-F-F-R2.5-F").contains(&(1, 2.5)));
        assert!(acts(&pf, "F-F-F-F-C-R4").contains(&(1, 4.0)));
        // the tree before 3-4 had the cold call and the cold 4-bet
        let old = build_preflop(&Config { stack: 40.0, three_bet_small: 0.0, cold_play: true, ..Config::default() }, &t);
        assert!(acts(&old, "R2.5-F-F-R7.5-F").contains(&(1, 7.5)));
        assert!(acts(&old, "R2.5-F-F-R7.5-F").iter().any(|a| a.0 >= 2));
    }

    /// REFACTOR_PLAN 6-11: a 4-bet out of position may have a size of its own (2.8 times the 3-bet), one in position keeps 2.3
    #[test]
    fn a_4_bet_out_of_position_has_its_own_size() {
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        let raise = |p: &Preflop, key: &str| p.meta[find_key(p, key).unwrap_or_else(|| panic!("no node {}", key))].actions.last().copied();
        let pf = build_preflop(&Config { four_bet_oop_mult: 2.8, ..Config::default() }, &t);
        // CO against the button's 3-bets, the small blind against the big blind's: out of position
        assert_eq!(raise(&pf, "F-F-R2.5-R7.5-F-F"), Some((2, 21.0)));
        assert_eq!(raise(&pf, "F-F-R2.5-R6-F-F"), Some((2, 17.0)));
        assert_eq!(raise(&pf, "F-F-F-F-R3-R9"), Some((2, 25.0)));
        // the button against the blinds' 3-bets: in position
        assert_eq!(raise(&pf, "F-F-F-R2.5-F-R11"), Some((2, 25.5)));
        assert_eq!(raise(&pf, "F-F-F-R2.5-R9-F"), Some((2, 20.5)));
        // the 5-bet is all-in as before, and at 40bb a 4-bet to 17 (more than 40% of the stack) is too
        assert_eq!(raise(&pf, "F-F-R2.5-R7.5-F-F-R21"), Some((3, 100.0)));
        let short = build_preflop(&Config { stack: 40.0, four_bet_oop_mult: 2.8, ..Config::default() }, &t);
        assert_eq!(raise(&short, "F-F-R2.5-R6-F-F"), Some((3, 40.0)));
        // without it both are 2.3 times the 3-bet
        let plain = build_preflop(&Config::default(), &t);
        assert_eq!(raise(&plain, "F-F-R2.5-R7.5-F-F"), Some((2, 17.5)));
        assert_eq!(raise(&plain, "F-F-F-F-R3-R9"), Some((2, 20.5)));
    }

    /// REFACTOR_PLAN 6-11: a game whose flops were measured is played on the larger tree: the players behind may 4-bet over a 3-bet, and a
    /// 4-bet out of position is 2.8 times the 3-bet.  Everything else stays as the game was
    #[test]
    fn a_measured_game_has_the_larger_tree() {
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        for game in [Config::for_seats(6), Config { stack: 40.0, ..Config::for_seats(2) }, Config::tournament(9, 40.0, 1.0)] {
            let id = game.solution_id();
            let by_hand = Config { cold_four_bet: true, four_bet_oop_mult: 2.8, real: Realization { lines: Some(some_lines()), ..game.real.clone() }, ..game.clone() };
            let measured = game.measured(some_lines());
            assert_eq!(format!("{:?}", measured), format!("{:?}", by_hand), "{}", id);
            assert_eq!(measured.solution_id(), id);
        }
        let pf = build_preflop(&Config::for_seats(6).measured(some_lines()), &t);
        assert!(find_key(&pf, "F-F-R2.5-R7.5-F-R21").is_some(), "the big blind 4-bets over the button's 3-bet");
        assert!(find_key(&pf, "F-F-R2.5-R7.5-F-F-R21").is_some(), "CO 4-bets to 21");
    }

    /// REFACTOR_PLAN 6-11: with `cold_four_bet` the players who are not in the pot yet may 4-bet over a 3-bet (not call it), and
    /// nobody is left with fold as the only answer to an all-in
    #[test]
    fn players_behind_may_4_bet() {
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        let acts = |p: &Preflop, key: &str| p.meta[find_key(p, key).unwrap_or_else(|| panic!("no node {}", key))].actions.clone();
        let pf = build_preflop(&Config { cold_four_bet: true, four_bet_oop_mult: 2.8, ..Config::default() }, &t);
        let (fold, jam) = ((0u8, 0.0f32), (3u8, 100.0f32));
        // UTG opens, HJ 3-bets: the button (in position) 4-bets to 17.5, the big blind (out of position) to 21, nobody calls
        assert_eq!(acts(&pf, "R2.5-R7.5-F"), vec![fold, (2, 17.5)]);
        assert_eq!(acts(&pf, "R2.5-R7.5-F-F-F"), vec![fold, (2, 21.0)]);
        // over the big blind's 4-bet the opener, whose 2.5 is less than the 3-bet, folds or goes all-in, the 3-bettor may call too
        assert_eq!(acts(&pf, "R2.5-R7.5-F-F-F-R21"), vec![fold, jam]);
        assert_eq!(acts(&pf, "R2.5-R7.5-F-F-F-R21-F"), vec![fold, (1, 21.0), jam]);
        // a player who has only a blind in folds to a 4-bet
        assert_eq!(acts(&pf, "R2.5-R7.5-F-F-R21"), vec![fold]);
        // the opener's all-in: the 3-bettor may call it, and the big blind still may when he has (three players all-in)
        let call = (1u8, 100.0f32);
        assert_eq!(acts(&pf, "R2.5-R7.5-F-F-F-R21-A100"), vec![fold, call]);
        assert_eq!(acts(&pf, "R2.5-R7.5-F-F-F-R21-A100-C"), vec![fold, call]);
        let end = |key: &str, a: usize| match &pf.game.nodes[find_key(&pf, key).unwrap()].kind {
            Kind::Decision { children, .. } => children[a],
            _ => panic!("no decision at {}", key),
        };
        let three = end("R2.5-R7.5-F-F-F-R21-A100-C", 1);
        assert!(matches!(pf.game.nodes[three].kind, Kind::Showdown3 { p: [5, 0, 1], .. }), "the big blind, UTG and HJ");
        assert_eq!(pf.term_type[three], 2, "all-in");
        // at 20bb a 3-bet is all-in: a player behind may call it when nobody has, not as the third
        let short = build_preflop(&Config { stack: 20.0, cold_four_bet: true, ..Config::default() }, &t);
        assert_eq!(acts(&short, "F-F-R2.5-A20-F"), vec![fold, (1, 20.0)]);
        assert_eq!(acts(&short, "F-F-R2.5-A20-F-C"), vec![fold, (1, 20.0)]);
        assert_eq!(acts(&short, "F-F-R2.5-A20-C"), vec![fold]);
        // without it they only fold (`no_cold_play_of_a_3_bet`)
        let plain = build_preflop(&Config::default(), &t);
        assert_eq!(acts(&plain, "R2.5-R7.5-F"), vec![fold]);
    }

    /// REFACTOR_PLAN 6-11: the player whose raise was moved all-in on can always call, whoever has called before him.  The third place used to go to the
    /// opener first: with a short stack everybody behind a small 3-bet moves in or calls while nothing is learned yet, the 3-bettor could only fold,
    /// aces included, gave the 3-bet up, and nobody ever learned how to answer it (at 20bb no solution had a 3-bet below all-in)
    #[test]
    fn the_raiser_can_always_call_an_all_in() {
        /// how often it is the turn of the player whose raise an all-in went over (`raisers`: who has raised so far)
        fn turns(pf: &Preflop, ni: usize, raisers: &mut Vec<usize>, stack: f32) -> usize {
            let Kind::Decision { player, children } = &pf.game.nodes[ni].kind else { return 0 };
            let (inv, actions) = (&pf.game.nodes[ni].inv, &pf.meta[ni].actions);
            let mut seen = 0;
            if let [.., before, last] = raisers[..] {
                if before == *player && inv[last] > stack - 1e-3 {
                    assert!(actions.contains(&(1, stack)), "{} seats, {}bb: {:?}", pf.game.n_players, stack, inv);
                    seen = 1;
                }
            }
            for (&c, a) in children.iter().zip(actions) {
                let raise = a.0 >= 2;
                raisers.extend(raise.then_some(*player));
                seen += turns(pf, c, raisers, stack);
                raisers.truncate(raisers.len() - raise as usize);
            }
            seen
        }
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        for cfg in [Config { stack: 20.0, ..Config::for_seats(6) }, Config::for_seats(6), Config::tournament(9, 20.0, 1.0), Config::tournament(9, 40.0, 1.0)] {
            let stack = cfg.stack;
            let pf = build_preflop(&Config { cold_four_bet: true, four_bet_oop_mult: 2.8, ..cfg }, &t);
            assert!(turns(&pf, 0, &mut Vec::new(), stack) > 100);
        }
        // the opener is in too, and takes the third place when the 3-bettor's turn is over
        let pf = build_preflop(&Config { stack: 20.0, cold_four_bet: true, ..Config::default() }, &t);
        let acts = |key: &str| pf.meta[find_key(&pf, key).unwrap_or_else(|| panic!("no node {}", key))].actions.clone();
        assert_eq!(acts("R2.5-R6-A20-C-F-F"), vec![(0, 0.0)]);
        assert_eq!(acts("R2.5-R6-A20-C-F-F-F"), vec![(0, 0.0), (1, 20.0)]);
        assert_eq!(acts("R2.5-R6-A20-F-F-F"), vec![(0, 0.0), (1, 20.0)]);
        assert_eq!(acts("R2.5-F-F-R6-A20-F-C"), vec![(0, 0.0), (1, 20.0)]);
    }

    /// REFACTOR_PLAN 6-11: the lines whose flops are measured are lines of the tree the solutions are made with
    #[test]
    fn every_measured_line_is_in_the_tree() {
        let t = EquityTables { eq: vec![0.5; 169 * 169], n: vec![1.0; 169 * 169], samples: 0 };
        let (six, two, nine, antes) =
            (include_str!("../data/lines-6max.tsv"), include_str!("../data/lines-2max.tsv"), include_str!("../data/lines-9max.tsv"), include_str!("../data/lines-9max-ante.tsv"));
        // (a tournament's opens are 2bb at 40bb and 2.3bb at 100bb: every line is in one of the two trees)
        let lists = [(six, vec![Config::for_seats(6)]), (two, vec![Config::for_seats(2)]), (nine, vec![Config::for_seats(9)]), (antes, vec![Config::tournament(9, 40.0, 1.0), Config::tournament(9, 100.0, 1.0)])];
        for (lines, games) in lists {
            let trees: Vec<Preflop> = games.into_iter().map(|c| build_preflop(&Config { cold_four_bet: true, four_bet_oop_mult: 2.8, ..c }, &t)).collect();
            let mut ids = Vec::new();
            for line in lines.lines().filter(|l| !l.starts_with('#')) {
                let (id, path) = line.split_once('\t').unwrap();
                let (before, last) = path.rsplit_once('-').unwrap();
                let there = |pf: &Preflop| find_key(pf, before).is_some_and(|n| pf.meta[n].actions.iter().any(|&(k, to)| crate::solution_io::key_token_matches(k, to, last)));
                assert!(trees.iter().any(there), "{}: no {} with {} seats", id, path, trees[0].cfg.seats);
                ids.push(id);
            }
            let names = ids.len();
            ids.sort();
            ids.dedup();
            assert_eq!(ids.len(), names, "two lines with one name");
        }
    }

    /// Equity tables in which every pair of classes can meet with its full combo count (so the blocker matrix is the
    /// prior, `P[a][b] = prior[b]`, and the two contestants' views of a pair carry the same weight) and the lower
    /// class number wins 70% (so the all-in shares of the two sides add up to 1 as in the real table).
    fn toy_tables() -> EquityTables {
        let k = NUM_CLASSES;
        let mut eq = vec![0.5f32; k * k];
        let mut n = vec![0f32; k * k];
        for a in 0..k {
            for c in 0..k {
                n[a * k + c] = (class_count(a) * class_count(c)) as f32;
                eq[a * k + c] = match a.cmp(&c) {
                    std::cmp::Ordering::Less => 0.7,
                    std::cmp::Ordering::Greater => 0.3,
                    std::cmp::Ordering::Equal => 0.5,
                };
            }
        }
        EquityTables { eq, n, samples: 0 }
    }

    /// FNV-1a, for the fingerprints below
    fn fnv(h: &mut u64, bytes: &[u8]) {
        for &b in bytes {
            *h ^= b as u64;
            *h = h.wrapping_mul(0x100000001b3);
        }
    }

    /// a fingerprint of the game `build_preflop` makes (the tree, the payoff classes, the priors) and of the export of a
    /// short solve of it (`manifest.json` and the chunks, byte for byte)
    fn fingerprint(cfg: &Config, t: &EquityTables, tag: &str) -> u64 {
        let pf = build_preflop(cfg, t);
        let g = &pf.game;
        let mut h = 0xcbf29ce484222325u64;
        let f32s = |h: &mut u64, v: &[f32]| v.iter().for_each(|x| fnv(h, &x.to_bits().to_le_bytes()));
        let usizes = |h: &mut u64, v: &[usize]| v.iter().for_each(|x| fnv(h, &(*x as u64).to_le_bytes()));
        usizes(&mut h, &[g.n_players, g.k, g.nodes.len(), g.classes.len()]);
        for (i, n) in g.nodes.iter().enumerate() {
            match &n.kind {
                Kind::Decision { player, children } => {
                    usizes(&mut h, &[0, *player]);
                    usizes(&mut h, children);
                }
                Kind::Fold { winner } => usizes(&mut h, &[1, *winner]),
                Kind::Showdown { x, y, class } => usizes(&mut h, &[2, *x, *y, *class]),
                Kind::Showdown3 { p, class } => usizes(&mut h, &[3, p[0], p[1], p[2], *class]),
                Kind::Const { .. } | Kind::Icm { .. } => panic!("not a preflop node"),
            }
            f32s(&mut h, &n.inv);
            fnv(&mut h, format!("{:?} {} {:?} {:?} {}", n.aggressor, n.rake.to_bits(), pf.meta[i].actions, pf.meta[i].call_real, pf.term_type[i]).as_bytes());
        }
        for c in &g.classes {
            let Class::Table { a, b } = c else { panic!("no table") };
            f32s(&mut h, a);
            f32s(&mut h, b);
        }
        for q in 0..g.n_players {
            f32s(&mut h, &g.pm[q]);
            f32s(&mut h, &g.prior[q]);
        }
        let mut s = Solver::new(g);
        s.explore = 0.2;
        for _ in 0..20 {
            s.iterate();
        }
        s.finalize_avg();
        let ev = s.evaluate();
        let dir = std::env::temp_dir().join(format!("tessera-preflop-fp-{}-{}", tag, std::process::id()));
        let dir = dir.to_str().unwrap().to_string();
        let st = export(&pf, &ev, &dir, "cash6max-test", "{}", 2e-7).unwrap();
        fnv(&mut h, &std::fs::read(format!("{}/manifest.json", dir)).unwrap());
        let mut ci = 0;
        while let Ok(b) = std::fs::read(format!("{}/chunk-{}.bin", dir, ci)) {
            fnv(&mut h, &b);
            ci += 1;
        }
        assert!(st.nodes > 0 && ci > 1, "{} nodes, {} chunks", st.nodes, ci);
        std::fs::remove_dir_all(&dir).ok();
        h
    }

    /// REFACTOR_PLAN 3-6: the six-seat game and its export are the ones made while six seats were fixed (`[f32; 6]`,
    /// `POS`), bit for bit.  The fingerprints were taken with that code; a change of them is a change of the shipped
    /// solutions' tree or format, not of the number of seats.
    #[test]
    fn six_seats_are_the_game_made_while_six_seats_were_fixed() {
        let t = toy_tables();
        let mut got = Vec::new();
        for (tag, cfg) in [
            ("100", Config::default()),
            ("40", Config { stack: 40.0, ..Config::default() }),
            ("20-old-tree", Config { stack: 20.0, three_bet_small: 0.0, cold_play: true, ..Config::default() }),
            ("100-rake", Config { rake_pct: 5.0, rake_cap: 3.0, ..Config::default() }),
        ] {
            got.push(fingerprint(&cfg, &t, tag));
        }
        assert_eq!(got, vec![0x340dfe5a7b226f0b, 0x0c4b741c56edea0b, 0x8db67b97703020c6, 0xedca4621ee595c2b], "{:#x?}", got);
    }

    /// REFACTOR_PLAN 3-6: the seats are named and ordered as the web app does (`lib/solution/seats.ts`, `lib/icm/model.ts`)
    #[test]
    fn seat_names_and_the_postflop_order_follow_the_web_app() {
        let names = |n: usize| seat_names(n).join(" ");
        assert_eq!(names(2), "SB BB");
        assert_eq!(names(3), "BTN SB BB");
        assert_eq!(names(5), "HJ CO BTN SB BB");
        assert_eq!(names(6), "UTG HJ CO BTN SB BB");
        assert_eq!(names(7), "UTG LJ HJ CO BTN SB BB");
        assert_eq!(names(9), "UTG UTG+1 UTG+2 LJ HJ CO BTN SB BB");
        // after the flop: SB, BB, then seat 0 ... the button; heads-up BB, then SB (the button)
        assert_eq!((0..2).map(|p| post_rank(p, 2)).collect::<Vec<_>>(), vec![1, 0]);
        assert_eq!((0..6).map(|p| post_rank(p, 6)).collect::<Vec<_>>(), vec![2, 3, 4, 5, 0, 1]);
        assert_eq!((0..9).map(|p| post_rank(p, 9)).collect::<Vec<_>>(), vec![2, 3, 4, 5, 6, 7, 8, 0, 1]);
        assert_eq!((sb_seat(2), bb_seat(2), sb_seat(9), bb_seat(9)), (0, 1, 7, 8));
    }

    /// REFACTOR_PLAN 3-6: heads-up and nine seats make games whose payouts add up to the pot at every terminal, with the
    /// blinds, the sizes and the positions of the six-seat rules; a short solve exports the table's seat names
    #[test]
    fn heads_up_and_nine_seats_make_whole_games() {
        let t = toy_tables();
        let acts = |pf: &Preflop, key: &str| -> Vec<(u8, f32)> { pf.meta[find_key(pf, key).unwrap_or_else(|| panic!("no {}", key))].actions.clone() };
        let actor = |pf: &Preflop, key: &str| match pf.game.nodes[find_key(pf, key).unwrap()].kind {
            Kind::Decision { player, .. } => player,
            _ => unreachable!(),
        };
        for seats in [2usize, 9] {
            let cfg = Config { seats, ..Config::default() };
            let pf = build_preflop(&cfg, &t);
            let g = &pf.game;
            assert_eq!((g.n_players, g.pm.len(), g.prior.len()), (seats, seats, seats));
            let s = Solver::new(g);
            let mut three_way = 0;
            for (i, node) in g.nodes.iter().enumerate() {
                assert!(node.inv[seats..].iter().all(|&x| x == 0.0), "node {}: a seat past the table put chips in", i);
                if matches!(node.kind, Kind::Decision { .. }) {
                    continue;
                }
                if matches!(node.kind, Kind::Showdown3 { .. }) {
                    three_way += 1;
                }
                let out = s.terminal_values(i);
                let paid: f64 = (0..seats).map(|q| (0..g.k).map(|h| g.prior[q][h] as f64 * (out[q * g.k + h] + node.inv[q]) as f64).sum::<f64>()).sum();
                let pot = node.pot();
                assert!((paid - pot as f64).abs() < 1e-4 * pot as f64, "{} seats, node {}: payouts {} for a pot of {}", seats, i, paid, pot);
            }
            assert_eq!(three_way > 0, seats > 2, "{} seats: {} three-way flops", seats, three_way);
            // a short solve exports the seat names and one chunk per first-in seat and action
            let mut sv = Solver::new(g);
            for _ in 0..5 {
                sv.iterate();
            }
            sv.finalize_avg();
            let ev = sv.evaluate();
            let dir = std::env::temp_dir().join(format!("tessera-preflop-seats-{}-{}", seats, std::process::id()));
            let dir = dir.to_str().unwrap().to_string();
            export(&pf, &ev, &dir, "test", "{}", 0.0).unwrap();
            let manifest = std::fs::read_to_string(format!("{}/manifest.json", dir)).unwrap();
            std::fs::remove_dir_all(&dir).ok();
            let players = format!("\"players\":[{}]", seat_names(seats).iter().map(|p| format!("\"{}\"", p)).collect::<Vec<_>>().join(","));
            assert!(manifest.contains(&players), "{}", &manifest[..200]);
            assert!(manifest.contains("\"sb-limp\"") && manifest.contains("\"sb-open\""), "{}", &manifest[..300]);
        }

        // heads-up: SB (the button) acts first and folds, limps or opens to 3; BB is out of position after the flop
        let hu = build_preflop(&Config { seats: 2, ..Config::default() }, &t);
        assert_eq!(actor(&hu, "root"), 0);
        assert_eq!(acts(&hu, "root"), vec![(0, 0.0), (1, 1.0), (2, 3.0)]);
        assert_eq!(acts(&hu, "C"), vec![(1, 1.0), (2, 4.0)]);
        // BB 3-bets out of position: 3 x 3 + 3.5 = 12.5, and the smaller one 10
        assert_eq!(acts(&hu, "R3"), vec![(0, 0.0), (1, 3.0), (2, 10.0), (2, 12.5)]);
        let open = find_key(&hu, "R3").unwrap();
        let call = match &hu.game.nodes[open].kind {
            Kind::Decision { children, .. } => children[1],
            _ => unreachable!(),
        };
        // a heads-up flop: x = in position (SB, the button), y = out of position (BB)
        assert!(matches!(hu.game.nodes[call].kind, Kind::Showdown { x: 0, y: 1, .. }));
        assert!(!hu.meta[open].call_real.unwrap().1, "BB's call is out of position");

        // nine seats: UTG first; the button (seat 6) opens to 2.5 and BB 3-bets it out of position to 11, as at six seats
        let nine = build_preflop(&Config { seats: 9, ..Config::default() }, &t);
        assert_eq!(actor(&nine, "root"), 0);
        assert_eq!(actor(&nine, "F-F-F-F-F-F"), 6);
        assert_eq!(actor(&nine, "F-F-F-F-F-F-F"), 7);
        assert_eq!(acts(&nine, "F-F-F-F-F-F-F"), vec![(0, 0.0), (1, 1.0), (2, 3.0)]);
        assert_eq!(acts(&nine, "F-F-F-F-F-F-R2.5-F"), vec![(0, 0.0), (1, 2.5), (2, 9.0), (2, 11.0)]);
        assert_eq!(actor(&nine, "F-F-F-F-F-F-R2.5-F"), 8);
        // the 3-bet in position (HJ over a UTG open): 7.5, and 6
        assert_eq!(acts(&nine, "R2.5-F-F-F"), vec![(0, 0.0), (1, 2.5), (2, 6.0), (2, 7.5)]);
    }

    /// The rule of solution.test.ts: an action played in 30% and more of the cases by a hand that is in the range is nearly the best one
    #[test]
    fn what_a_solution_still_loses_is_counted() {
        let prior = vec![vec![0.25, 0.75]];
        // hand 0 loses 0.2bb in half of the cases, hand 1 loses 1bb in one of ten: seldom enough not to be a mistake of the solution
        let node = |reach: f32, weight: [f32; 2]| NodeEval {
            reach,
            weight: weight.to_vec(),
            freq: vec![0.5, 0.1, 0.5, 0.9],
            ev: vec![1.0, 0.0, 1.2, 1.0],
            ..NodeEval::default()
        };
        let (gaps, loss) = unsettled(&prior, &[None, Some(node(0.01, [1.0, 1.0]))]);
        assert_eq!(gaps.map(|g| (g * 1000.0).round()), [0.0, 200.0, 200.0]);
        assert!((loss - 0.01 * (0.25 * 0.5 * 0.2 + 0.75 * 0.1 * 1.0)).abs() < 1e-8, "{}", loss);
        // a hand that hardly ever gets there
        let (gaps, _) = unsettled(&prior, &[Some(node(0.5, [0.04, 1.0]))]);
        assert_eq!(gaps, [0.0; 3]);
    }

    /// REFACTOR_PLAN 6-11: CFR+ goes round and round, and what everybody played on average is not the best there is against the averages of all the
    /// others when three players meet or the hands of a range take value from each other.  `Solver::rest` ends where every hand plays an action the
    /// more rarely, the less it is worth there
    #[test]
    fn a_solution_comes_to_rest() {
        let pf = build_preflop(&Config { seats: 3, ..Config::default() }.measured(some_lines()), &toy_tables());
        let mut s = Solver::new(&pf.game);
        s.discount = Some([1.5, 3.0]);
        (0..600).for_each(|_| s.iterate());
        s.finalize_avg();
        let (before, _) = unsettled(&pf.game.prior, &s.evaluate());
        let alpha = 0.001;
        s.start_rest(alpha);
        (0..2000).for_each(|_| s.rest(alpha, 4.0));
        let ev = s.evaluate();
        let (after, _) = unsettled(&pf.game.prior, &ev);
        assert!(before.iter().zip(&after).all(|(b, a)| *a < 0.3 * b), "{:?} -> {:?}", before, after);
        let (mut mixed, mut pure) = (0, 0);
        for (ni, e) in ev.iter().enumerate().filter_map(|(ni, e)| e.as_ref().map(|e| (ni, e))).filter(|(_, e)| e.reach > 1e-5) {
            let (node, k) = (&pf.game.nodes[ni], pf.game.k);
            let at_stake = node.pot() + 2.0 * node.inv.iter().fold(0f32, |m, &x| m.max(x));
            for h in 0..k {
                let (f, v): (Vec<f32>, Vec<f32>) = (e.freq.iter().skip(h).step_by(k).copied().collect(), e.ev.iter().skip(h).step_by(k).copied().collect());
                let best = (0..f.len()).max_by(|&a, &b| f[a].total_cmp(&f[b])).unwrap();
                for a in (0..f.len()).filter(|&a| a != best) {
                    let (rarer, worse) = ((f[best] / f[a]).ln(), (v[best] - v[a]) / (alpha * at_stake));
                    if f[a] > 1e-4 {
                        mixed += 1;
                        assert!((rarer - worse).abs() < 0.1 + 0.05 * worse, "node {} hand {} action {}: {} times e more rarely, worse by {}", ni, h, a, rarer, worse);
                    } else {
                        pure += 1;
                        assert!(worse > 8.0, "node {} hand {} action {} is hardly ever played: {} times e, worse by {}", ni, h, a, rarer, worse);
                    }
                }
            }
        }
        assert!(mixed > 1000 && pure > 1000, "{} {}", mixed, pure);
    }

    /// REFACTOR_PLAN 3-6: a solve saved half way (`Solver::save_state`) and resumed in a new solver ends bit for bit where
    /// an uninterrupted one does, with the tremble on (it remembers action values between iterations) and across the
    /// reset of the averages; a state of another game or note is refused and changes nothing
    #[test]
    fn a_saved_solve_resumes_bit_for_bit() {
        let t = toy_tables();
        let pf = build_preflop(&Config { seats: 3, ..Config::default() }, &t);
        let path = std::env::temp_dir().join(format!("tessera-state-{}.ck", std::process::id()));
        let path = path.to_str().unwrap().to_string();
        let run = |s: &mut Solver, from: u32, to: u32| {
            for i in from + 1..=to {
                if i == 7 {
                    s.explore = 0.0;
                    s.reset_average();
                }
                s.iterate();
            }
        };
        let start = |s: &mut Solver| {
            s.explore = 0.2;
            s.lambda = 3.0;
        };
        let mut whole = Solver::new(&pf.game);
        start(&mut whole);
        run(&mut whole, 0, 12);
        for stop in [4u32, 9] {
            let mut first = Solver::new(&pf.game);
            start(&mut first);
            run(&mut first, 0, stop);
            first.save_state(&path, "toy", 1, stop).unwrap();
            let mut second = Solver::new(&pf.game);
            start(&mut second);
            if stop >= 7 {
                second.explore = 0.0;
            }
            assert_eq!(second.load_state(&path, "toy").unwrap(), (1, stop));
            run(&mut second, stop, 12);
            assert_eq!(second.iters, whole.iters);
            for (i, (a, b)) in whole.regret.iter().zip(&second.regret).enumerate() {
                assert!(a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits()), "stopped at {}: regrets of node {} differ", stop, i);
            }
            for (i, (a, b)) in whole.ssum.iter().zip(&second.ssum).enumerate() {
                assert!(a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits()), "stopped at {}: sums of node {} differ", stop, i);
            }
        }
        // and while it comes to rest: what is played is in the state
        let mut first = Solver::new(&pf.game);
        start(&mut first);
        run(&mut first, 0, 12);
        first.finalize_avg();
        first.start_rest(0.001);
        (0..3).for_each(|_| first.rest(0.001, 2.0));
        first.save_state(&path, "toy", 2, 3).unwrap();
        let mut second = Solver::new(&pf.game);
        assert_eq!(second.load_state(&path, "toy").unwrap(), (2, 3));
        second.go_on_resting(0.001);
        for s in [&mut first, &mut second] {
            (0..3).for_each(|_| s.rest(0.001, 2.0));
        }
        assert_eq!(first.avg.len(), second.avg.len());
        for (i, (a, b)) in first.avg.iter().zip(&second.avg).enumerate() {
            assert!(a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits()), "stopped at rest: node {} differs", i);
        }
        // another note, or another tree: refused, nothing changed
        let mut fresh = Solver::new(&pf.game);
        assert!(fresh.load_state(&path, "other").is_err());
        assert!(fresh.regret.iter().all(|v| v.iter().all(|&x| x == 0.0)) && fresh.iters == 0);
        let hu = build_preflop(&Config { seats: 2, ..Config::default() }, &t);
        assert!(Solver::new(&hu.game).load_state(&path, "toy").is_err());
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn heads_up_has_its_own_open_and_realisation_and_the_other_tables_keep_theirs() {
        // REFACTOR_PLAN 3-6 / docs/07 §2: heads-up opens 2.5bb with the fitted realisation; 6 and 9 seats are unchanged
        let hu = Config::for_seats(2);
        assert_eq!((hu.seats, hu.sb_open), (2, 2.5));
        assert_eq!((hu.real.ip_mean, hu.real.ip_slope, hu.real.oop_mean, hu.real.oop_slope), (-0.189, 1.29, -0.274, 0.30));
        assert_eq!(hu.real.spr_scale, Realization::default().spr_scale);
        for n in [3, 6, 9] {
            let c = Config::for_seats(n);
            let d = Config::default();
            assert_eq!((c.seats, c.sb_open, c.open), (n, d.sb_open, d.open));
            assert_eq!((c.real.ip_mean, c.real.ip_slope, c.real.oop_mean, c.real.oop_slope), (0.10, 0.25, -0.22, 0.32));
        }
        // the reason: with the hand-made line every hand in position realises more than its equity, the worst included;
        // with the fitted one the weakest hands realise less (deep stacks, k ~ 1)
        let k = Realization::default().k(100.0);
        let trash: Vec<usize> = (0..169).filter(|&c| ["72o", "32o", "T2o"].contains(&class_name(c).as_str())).collect();
        assert_eq!(trash.len(), 3);
        for &c in &trash {
            assert!(Realization::default().factor(c, true, k) > 1.0, "{}", class_name(c));
            assert!(Realization::heads_up().factor(c, true, k) < 1.0, "{}", class_name(c));
        }
        let aa = (0..169).find(|&c| class_name(c) == "AA").unwrap();
        assert!(Realization::heads_up().factor(aa, true, k) > 1.0);
    }

    /// REFACTOR_PLAN 3-6: the heads-up report shows the spots after the first action, at the configured small blind open
    /// (2.5bb: BB 3-bets to 3 x 2.5 + 3.5 = 11, and the smaller 0.8 x 11 = 8.8, rounded to the half bb: 9); six seats keep
    /// their lines
    #[test]
    fn the_heads_up_report_follows_the_small_blind_open() {
        let t = toy_tables();
        let lines = |cfg: &Config| -> Vec<String> {
            let pf = build_preflop(cfg, &t);
            let mut sv = Solver::new(&pf.game);
            for _ in 0..5 {
                sv.iterate();
            }
            sv.finalize_avg();
            let ev = sv.evaluate();
            report(&pf, &ev).lines().map(|l| l.split(" reach ").next().unwrap().trim().to_string()).collect()
        };
        let three = Config { seats: 2, ..Config::default() };
        let names = ["SB RFI", "BB vs SB limp", "BB vs SB open", "SB limp vs BB raise", "SB open vs BB 3bet 10", "SB open vs BB 3bet 12.5"];
        assert_eq!(lines(&three), names);
        let small = Config { seats: 2, sb_open: 2.5, ..Config::default() };
        let pf = build_preflop(&small, &t);
        assert_eq!(pf.meta[find_key(&pf, "root").unwrap()].actions, vec![(0, 0.0), (1, 1.0), (2, 2.5)]);
        let names = ["SB RFI", "BB vs SB limp", "BB vs SB open", "SB limp vs BB raise", "SB open vs BB 3bet 9", "SB open vs BB 3bet 11"];
        assert_eq!(lines(&small), names);
        let six = lines(&Config::default());
        assert_eq!(six.len(), 15, "{:?}", six);
        assert!(six.iter().all(|l| !l.starts_with("SB open vs")), "{:?}", six);
    }

    /// REFACTOR_PLAN 3-2: at every terminal of the preflop tree the players' payouts (net result + what they put in,
    /// averaged over the hands they can hold) add up to the pot minus the rake; the rake is x% of the pot, at most
    /// y bb, at the terminals that see a flop (heads-up, three-way, all-in) and 0 where everybody folds.
    #[test]
    fn payouts_add_up_to_the_pot_minus_the_rake_at_every_terminal() {
        let t = toy_tables();
        for (pct, cap) in [(5.0f32, 3.0f32), (10.0, crate::rake::NO_CAP)] {
            let cfg = Config { rake_pct: pct, rake_cap: cap, ..Config::default() };
            let pf = build_preflop(&cfg, &t);
            let g = &pf.game;
            let s = Solver::new(g);
            let k = g.k;
            // terminals per type (0 fold, 1 flop, 2 all-in, 3 three-way flop), raked terminals with the cap / below it
            let mut seen = [0usize; 4];
            let (mut capped, mut below) = (0, 0);
            for (i, node) in g.nodes.iter().enumerate() {
                if matches!(node.kind, Kind::Decision { .. }) {
                    assert_eq!(node.rake, 0.0);
                    continue;
                }
                let tt = pf.term_type[i] as usize;
                let pot = node.pot();
                let want = if tt == 0 { 0.0 } else { (pot * pct / 100.0).min(cap) };
                assert_eq!(node.rake, want, "node {} type {} pot {}", i, tt, pot);
                seen[tt] += 1;
                if tt != 0 {
                    if want == cap {
                        capped += 1;
                    } else {
                        below += 1;
                    }
                }
                let out = s.terminal_values(i);
                let paid: f64 = (0..g.n_players)
                    .map(|q| (0..k).map(|h| g.prior[q][h] as f64 * (out[q * k + h] + node.inv[q]) as f64).sum::<f64>())
                    .sum();
                let tol = 1e-4 * pot as f64;
                assert!((paid - (pot - want) as f64).abs() < tol, "node {} type {}: payouts {} for a pot of {} with rake {}", i, tt, paid, pot, want);
            }
            assert!(seen.iter().all(|&n| n > 0), "every kind of terminal: {:?}", seen);
            assert!(below > 0 && (capped > 0 || !cap.is_finite()), "below the cap {}, at the cap {}", below, capped);
        }
    }

    /// REFACTOR_PLAN 5-13: with antes every pot has them on top of what the players put in, the payouts add up to that pot
    /// (so all the results together are the antes), the sizes stay, the stack-to-pot ratios shrink, and the manifest
    /// says so; without antes nothing of it is there (the fingerprints above are those of a game without them)
    #[test]
    fn antes_are_dead_money_in_every_pot() {
        let t = toy_tables();
        for seats in [2usize, 6] {
            let cash = build_preflop(&Config { stack: 40.0, ..Config::for_seats(seats) }, &t);
            let pf = build_preflop(&Config { stack: 40.0, ante: 1.0, ..Config::for_seats(seats) }, &t);
            let g = &pf.game;
            assert_eq!(g.nodes.len(), cash.game.nodes.len(), "the same tree");
            let s = Solver::new(g);
            let mut flops = 0;
            for (i, node) in g.nodes.iter().enumerate() {
                assert_eq!((node.inv, node.dead, cash.game.nodes[i].dead), (cash.game.nodes[i].inv, 1.0, 0.0));
                assert_eq!(pf.meta[i].actions, cash.meta[i].actions);
                assert!((node.pot() - cash.game.nodes[i].pot() - 1.0).abs() < 1e-4);
                if let (Some((with, ip, _)), Some((without, ip0, _))) = (pf.meta[i].call_real, cash.meta[i].call_real) {
                    assert_eq!(ip, ip0);
                    assert!(with <= without, "node {}: the realisation bucket {} against {} without antes", i, with, without);
                    flops += 1;
                }
                if matches!(node.kind, Kind::Decision { .. }) {
                    continue;
                }
                let out = s.terminal_values(i);
                let results: f64 = (0..seats).map(|q| (0..g.k).map(|h| g.prior[q][h] as f64 * out[q * g.k + h] as f64).sum::<f64>()).sum();
                assert!((results - 1.0).abs() < 1e-4 * node.pot() as f64, "{} seats, node {}: the results add up to {}", seats, i, results);
            }
            assert!(flops > 0);
        }
        let manifest = |cfg: &Config| {
            let pf = build_preflop(cfg, &t);
            let mut sv = Solver::new(&pf.game);
            sv.iterate();
            sv.finalize_avg();
            let ev = sv.evaluate();
            let dir = std::env::temp_dir().join(format!("tessera-preflop-ante-{}-{}", cfg.ante, std::process::id()));
            let dir = dir.to_str().unwrap().to_string();
            export(&pf, &ev, &dir, "test", "{}", 0.0).unwrap();
            let m = std::fs::read_to_string(format!("{}/manifest.json", dir)).unwrap();
            assert_eq!(crate::solution_io::table(&dir).unwrap(), crate::lines::Table { seats: cfg.seats, stack: cfg.stack, ante: cfg.ante });
            std::fs::remove_dir_all(&dir).ok();
            m
        };
        let two = Config { stack: 40.0, ..Config::for_seats(2) };
        assert_eq!(two.solution_id(), "cash2max-40bb");
        assert_eq!(Config { ante: 1.0, ..two.clone() }.solution_id(), "mtt2max-40bb");
        assert_eq!(Config { ante: 0.5, seats: 9, ..two.clone() }.solution_id(), "mtt9max-40bb-a0.5");
        assert_eq!(Config { rake_pct: 5.0, rake_cap: 3.0, ..Config::default() }.solution_id(), "cash6max-100bb-r5c3");
        assert!(manifest(&Config { ante: 1.0, ..two.clone() }).contains("\"blinds\":[0.5,1],\"game\":\"mtt\",\"ante\":1,\"info\""));
        assert!(manifest(&two).contains("\"blinds\":[0.5,1],\"info\""));
    }

    /// REFACTOR_PLAN 5-13: antes make every hand more worth fighting for: heads-up, the small blind folds less and the big
    /// blind gives up less often against his open
    #[test]
    fn antes_loosen_the_blinds() {
        let t = toy_tables();
        let folds = |ante: f32| {
            let pf = build_preflop(&Config { stack: 40.0, ante, ..Config::for_seats(2) }, &t);
            let mut sv = Solver::new(&pf.game);
            for _ in 0..400 {
                sv.iterate();
            }
            sv.finalize_avg();
            let ev = sv.evaluate();
            ["root", "R2.5"].map(|key| node_summary(&pf, &ev, find_key(&pf, key).unwrap()).unwrap().1[0])
        };
        let (cash, mtt) = (folds(0.0), folds(1.0));
        assert!(mtt[0] < cash[0] && mtt[1] < cash[1], "folds without antes {:?}, with {:?}", cash, mtt);
    }

    /// REFACTOR_PLAN 5-13: a tournament hand has its own open sizes and realisation; nothing else differs from a cash game's
    #[test]
    fn a_tournament_has_its_own_opens_and_realisation() {
        for (stack, open) in [(15.0, 2.0), (40.0, 2.0), (60.0, 2.3), (100.0, 2.3)] {
            let c = Config::tournament(9, stack, 1.0);
            assert_eq!((c.seats, c.stack, c.ante, c.open, c.sb_open), (9, stack, 1.0, open, 3.0));
            let cash = Config { stack, ante: 1.0, open, real: c.real.clone(), ..Config::for_seats(9) };
            assert_eq!(format!("{:?}", c), format!("{:?}", cash));
        }
        // out of position the weakest hands realise much less than with the hand-made line, the best about as much or more
        let (t, d, h) = (Realization::tournament(), Realization::default(), Realization::heads_up());
        let cls = |name: &str| (0..169).find(|&c| class_name(c) == name).unwrap();
        for name in ["72o", "32o", "T2o", "J4o"] {
            let (a, b) = (t.factor(cls(name), false, t.k(6.2)), d.factor(cls(name), false, d.k(6.2)));
            assert!(a > 0.2 && a < b - 0.2, "{}: {} against {}", name, a, b);
        }
        assert!(t.factor(cls("AA"), false, t.k(6.2)) > d.factor(cls("AA"), false, d.k(6.2)));
        // in position it is the line of `heads_up`, at the stack-to-pot ratio of a 2.3bb open called at 40bb
        for c in 0..169 {
            let (a, b) = (t.factor(c, true, t.k(6.2)), h.factor(c, true, h.k(6.2)));
            assert!((a - b).abs() < 0.01, "{}: {} against {}", class_name(c), a, b);
        }
    }

    /// without rake every node keeps rake 0.0 (the payoffs, hence the solution, are those made before rake existed)
    #[test]
    fn no_rake_by_default() {
        let t = toy_tables();
        let pf = build_preflop(&Config::default(), &t);
        assert!(pf.game.nodes.iter().all(|n| n.rake.to_bits() == 0f32.to_bits()));
    }

    /// the hand-made realisation written as a table (the same `m + slope * (play - 0.5)` for a caller and an aggressor)
    fn hand_made_as_table() -> Arc<EqrTable> {
        let d = Realization::default();
        let one = |ip: bool| -> Vec<f32> {
            let (m, sl) = if ip { (d.ip_mean, d.ip_slope) } else { (d.oop_mean, d.oop_slope) };
            (0..169).map(|c| m + sl * (play_score(c) - 0.5)).collect()
        };
        Arc::new(EqrTable { m: [[one(false), one(false)], [one(true), one(true)]], note: "hand-made".into() })
    }

    /// REFACTOR_PLAN 3-1: a table that holds the hand-made values changes no payoff (bit for bit) at any terminal; the only
    /// difference is that the terminals are sorted into more classes (the aggressor's side)
    #[test]
    fn a_table_with_the_hand_made_values_changes_nothing() {
        let t = toy_tables();
        let base = build_preflop(&Config::default(), &t);
        let mut cfg = Config::default();
        cfg.real.table = Some(hand_made_as_table());
        let with = build_preflop(&cfg, &t);
        assert_eq!(base.game.nodes.len(), with.game.nodes.len());
        assert!(with.game.classes.len() > base.game.classes.len(), "{} classes with a table, {} without", with.game.classes.len(), base.game.classes.len());
        let (sb, sw) = (Solver::new(&base.game), Solver::new(&with.game));
        let k = base.game.k;
        let mut flops = 0;
        for i in 0..base.game.nodes.len() {
            if matches!(base.game.nodes[i].kind, Kind::Decision { .. }) {
                continue;
            }
            let (a, b) = (sb.terminal_values(i), sw.terminal_values(i));
            assert_eq!(a.len(), b.len());
            for j in 0..a.len() {
                assert_eq!(a[j].to_bits(), b[j].to_bits(), "node {} value {} (k {})", i, j, k);
            }
            if base.term_type[i] == 1 || base.term_type[i] == 3 {
                flops += 1;
            }
        }
        assert!(flops > 100, "{} flop terminals", flops);
    }

    /// with a table that tells the aggressor from the caller, the payouts still add up to the pot at every terminal, and the
    /// closing call of a node exports the caller's factor
    #[test]
    fn a_table_that_knows_the_aggressor_keeps_the_payouts_zero_sum() {
        let t = toy_tables();
        let mut tab = (*hand_made_as_table()).clone();
        // an aggressor realises more than a caller, whatever the role (the measured pattern of a 3-bet pot)
        for r in 0..2 {
            for c in 0..169 {
                tab.m[r][1][c] += 0.15;
                tab.m[r][0][c] -= 0.05;
            }
        }
        let mut cfg = Config::default();
        cfg.real.table = Some(Arc::new(tab.clone()));
        let pf = build_preflop(&cfg, &t);
        let g = &pf.game;
        let s = Solver::new(g);
        let k = g.k;
        for (i, node) in g.nodes.iter().enumerate() {
            if matches!(node.kind, Kind::Decision { .. }) {
                continue;
            }
            let out = s.terminal_values(i);
            let paid: f64 = (0..g.n_players).map(|q| (0..k).map(|h| g.prior[q][h] as f64 * (out[q * k + h] + node.inv[q]) as f64).sum::<f64>()).sum();
            let pot = node.pot();
            assert!((paid - pot as f64).abs() < 1e-4 * pot as f64, "node {}: payouts {} for a pot of {}", i, paid, pot);
        }
        // the closing call of BB against a BTN open (FFFRF C): the caller's side of a single-raised pot
        let n = find_node(&pf, "FFFRF").unwrap();
        let (kq, ip, aggr) = pf.meta[n].call_real.expect("the call closes the betting");
        assert!(!ip, "BB is out of position");
        assert_eq!(aggr, Aggr::Caller);
        let want = (1.0 + (kq as f32 / 32.0) * tab.get(0, false, Aggr::Caller)).max(0.05);
        assert_eq!(cfg.real.factor_aggr(0, false, aggr, kq as f32 / 32.0), want);
    }

    /// a table of measured lines (REFACTOR_PLAN 6-11): the caller out of position gets less, the raiser in position more, and the
    /// strong classes (low numbers) more of both
    fn some_lines() -> Arc<LineTable> {
        let line = |id: &str, seats: [usize; 2], level, bet, kind, spr, less: f32| crate::lines::LineValues {
            id: id.into(),
            seats: seats.into(),
            level,
            bet,
            kind,
            spr,
            ante: 0.0,
            bonus: vec![(0..169).map(|c| 0.1 - 0.001 * c as f32 - less).collect(), (0..169).map(|c| 0.2 - 0.002 * c as f32).collect()],
        };
        let lines = vec![
            line("srp-btn-bb", [0, 2], 1, 2.5, 1, 97.5 / 5.5, 0.05),
            line("srp-co-btn", [3, 2], 1, 2.5, 0, 97.5 / 6.5, 0.02),
            line("3bp-btn-bb", [0, 2], 2, 11.0, 0, 89.0 / 22.5, 0.0),
            line("limp-sb-bb", [1, 0], 0, 1.0, 2, 99.0 / 2.0, 0.01),
        ];
        Arc::new(LineTable { lines, own: 0.0, alike: [0.0; 17], note: String::new() })
    }

    /// REFACTOR_PLAN 6-11: a pot that sees a flop is shared as its line says (the equity, moved by what the two classes are worth), a
    /// shallower one with less of it, one that was not measured by the lines like it, a three-way pot by the lines of three, or if there are none by the
    /// lines of its pairs; the payouts add up to the pot
    #[test]
    fn measured_lines_share_the_pots_that_see_a_flop() {
        let t = toy_tables();
        let lines = some_lines();
        let mut cfg = Config::default();
        cfg.real.lines = Some(lines.clone());
        let pf = build_preflop(&cfg, &t);
        let k = pf.game.k;
        let class_after = |pf: &Preflop, key: &str| {
            let n = find_key(pf, key).unwrap_or_else(|| panic!("no node {}", key));
            let Kind::Decision { children, .. } = &pf.game.nodes[n].kind else { panic!("no decision") };
            let c = children[pf.meta[n].actions.iter().position(|a| a.0 == 1).expect("no call")];
            match pf.game.nodes[c].kind {
                Kind::Showdown { class, .. } | Kind::Showdown3 { class, .. } => (class, pf.term_type[c]),
                _ => panic!("{}: no flop", key),
            }
        };
        let share = |pf: &Preflop, class: usize, a: usize, c: usize| match &pf.game.classes[class] {
            Class::Added { above, .. } => t.eq[a * k + c] + above[0][a] - above[1][c],
            Class::Table { .. } => panic!("a table"),
        };
        let near = |x: f32, y: f32| assert!((x - y).abs() < 1e-5, "{} is not {}", x, y);
        let of = |l: usize, a: usize, c: usize| lines.lines[l].bonus[1][a] - lines.lines[l].bonus[0][c];
        // BTN opens, BB calls: the line itself; BB 3-bets and BTN calls: the other
        for (key, l) in [("F-F-F-R2.5-F", 0), ("F-F-F-R2.5-F-R11", 2)] {
            let (class, kind) = class_after(&pf, key);
            assert_eq!(kind, 1);
            for (a, c) in [(0, 168), (90, 3), (77, 77)] {
                near(share(&pf, class, a, c), t.eq[a * k + c] + of(l, a, c));
            }
        }
        // CO opens, BTN and BB call: BTN is in position against both.  97.5 behind for a pot of 8 instead of 5.5
        let less = |spr: f32, of: usize| crate::lines::depth(spr) / crate::lines::depth(lines.lines[of].spr);
        let (class, kind) = class_after(&pf, "F-F-R2.5-C-F");
        assert_eq!(kind, 3);
        let above = |pf: &Preflop, class: usize| match &pf.game.classes[class] {
            Class::Added { above, .. } => above.clone(),
            Class::Table { .. } => panic!("a table"),
        };
        // a third of what each gets against the two others: BB is out of position twice, CO once
        let a = above(&pf, class);
        for h in [0, 40, 168] {
            let [oop, ip] = [0, 1].map(|p| [0, 1].map(|l| less(97.5 / 8.0, l) * lines.lines[l].bonus[p][h]).iter().sum::<f32>());
            near(a[0][h], oop / 3.0);
            near(a[1][h], (oop + ip) / 6.0);
            near(a[2][h], ip / 3.0);
        }
        // a measured line of three is taken as it is, also by the blinds' calls of a CO open, who do not raise either
        let mut measured = (*lines).clone();
        let bonus = (0..3).map(|p| (0..169).map(|c| 0.01 * p as f32 - 0.0001 * c as f32).collect()).collect();
        measured.lines.push(crate::lines::LineValues { id: "srp-co-btn-bb".into(), seats: vec![0, 3, 2], level: 1, bet: 2.5, kind: 1, spr: 97.5 / 8.0, ante: 0.0, bonus });
        let mut with = Config::default();
        with.real.lines = Some(Arc::new(measured));
        let pf3 = build_preflop(&with, &t);
        for (key, pot) in [("F-F-R2.5-C-F", 8.0), ("F-F-R2.5-F-C", 7.5)] {
            let (class, kind) = class_after(&pf3, key);
            assert_eq!(kind, 3);
            let (a, more) = (above(&pf3, class), crate::lines::depth(97.5 / pot) / crate::lines::depth(97.5 / 8.0));
            (0..3).for_each(|p| near(a[p][100], more * (0.01 * p as f32 - 0.01)));
        }
        near(share(&pf3, class_after(&pf3, "F-F-F-R2.5-F").0, 90, 3), t.eq[90 * k + 3] + of(0, 90, 3)); // (two players: as before)
        // 20bb: 17.5 behind
        let mut short = Config { stack: 20.0, ..Config::default() };
        short.real.lines = Some(lines.clone());
        let pf20 = build_preflop(&short, &t);
        let (class, _) = class_after(&pf20, "F-F-F-R2.5-F");
        let less = less(17.5 / 5.5, 0);
        assert!(less > 0.9 && less < 0.95, "{}", less);
        near(share(&pf20, class, 0, 168), t.eq[168] + less * of(0, 0, 168));

        for pf in [&pf, &pf20, &pf3] {
            let (g, s) = (&pf.game, Solver::new(&pf.game));
            for (i, node) in g.nodes.iter().enumerate().filter(|(_, n)| !matches!(n.kind, Kind::Decision { .. })) {
                let out = s.terminal_values(i);
                let paid: f64 = (0..g.n_players).map(|q| (0..k).map(|h| g.prior[q][h] as f64 * (out[q * k + h] + node.inv[q]) as f64).sum::<f64>()).sum();
                assert!((paid - node.pot() as f64).abs() < 1e-4 * node.pot() as f64, "node {}: {} paid out of a pot of {}", i, paid, node.pot());
            }
        }
    }

    /// With the blockers of real cards the marginals are added up by the ranks (`cards::unblocked`), without their matrix: the solution and its
    /// values are the same
    #[test]
    fn real_blockers_are_added_up_by_the_ranks() {
        let k = NUM_CLASSES;
        let t = EquityTables { n: (0..k * k).map(|i| disjoint_pairs(i / k, i % k) as f32).collect(), ..toy_tables() };
        let mut cfg = Config { seats: 3, stack: 20.0, ..Config::default() };
        cfg.real.lines = Some(Arc::new(LineTable { own: 0.01, alike: [0.1; 17], ..(*some_lines()).clone() }));
        let solved = |by_ranks: bool| {
            let mut pf = build_preflop(&cfg, &t);
            let added = pf.game.added.as_mut().unwrap();
            assert!(added.cards);
            added.cards = by_ranks;
            let mut s = Solver::new(&pf.game);
            (0..10).for_each(|_| s.iterate());
            s.finalize_avg();
            s.evaluate().into_iter().flatten().collect::<Vec<_>>()
        };
        let (fast, plain) = (solved(true), solved(false));
        for (i, (f, p)) in fast.iter().zip(&plain).enumerate() {
            assert!((f.reach - p.reach).abs() < 1e-4, "decision {}: reached {} / {}", i, f.reach, p.reach);
            for (x, y) in f.ev.iter().zip(&p.ev).chain(f.freq.iter().zip(&p.freq)) {
                assert!((x - y).abs() < 2e-3 || f.reach < 1e-3, "decision {} (reached {}): {} by the ranks, {} by the matrix", i, f.reach, x, y);
            }
        }
        // hands do not block each other in the toy tables
        assert!(!build_preflop(&cfg, &toy_tables()).game.added.unwrap().cards);
    }

    /// Who has folded loses what he has put in, whatever the others do below: with measured lines he is settled where he folds (`Solver::settled`)
    /// instead of being carried to every end of the hand, and nobody's value changes by it
    #[test]
    fn who_has_folded_is_settled_there() {
        let t = toy_tables();
        let mut cfg = Config { cold_four_bet: true, ..Config::for_seats(4) };
        assert!(Solver::new(&build_preflop(&cfg, &t).game).settled.is_empty(), "without lines everything stays as it was, bit for bit");
        cfg.real.lines = Some(Arc::new(LineTable { own: 0.01, alike: [0.1; 17], ..(*some_lines()).clone() }));
        let pf = build_preflop(&cfg, &t);
        let near = |what: &str, a: &[f32], b: &[f32]| {
            assert_eq!(a.len(), b.len(), "{}", what);
            for (i, (a, b)) in a.iter().zip(b).enumerate() {
                assert!((a - b).abs() < 2e-3, "{} {}: {} settled, {} carried along", what, i, a, b);
            }
        };
        let (mut settled, mut carried) = (Solver::new(&pf.game), Solver::new(&pf.game));
        carried.settled.clear();
        // the button folds first: the small blind may not have folded, and at the end only the winner has not
        let after = find_key(&pf, "F-F").unwrap();
        assert_eq!((settled.settled[0], settled.settled[after]), (0, 0b0011));
        settled.iterate();
        carried.iterate();
        for (i, (a, b)) in settled.regret.iter().zip(&carried.regret).enumerate() {
            near(&format!("the regrets of node {}", i), a, b);
        }
        (0..5).for_each(|_| settled.iterate());
        settled.finalize_avg();
        carried.avg = settled.avg.clone();
        near("the values", &settled.root_values(), &carried.root_values());
        near("the best answers' gains", &settled.br_gaps(), &carried.br_gaps());
        let decisions = settled.evaluate().into_iter().zip(carried.evaluate());
        for (i, (a, b)) in decisions.enumerate().filter_map(|(i, x)| Some((i, (x.0?, x.1?)))) {
            // (what a hand wins is divided by the chance to get there)
            if a.reach > 1e-6 {
                near(&format!("what node {} is worth", i), &a.ev, &b.ev);
            }
        }
    }

    /// the hands of a range take as much from each other when two others see the flop as when one does
    #[test]
    fn a_range_is_as_crowded_in_a_pot_of_three() {
        let mut lines = (*some_lines()).clone();
        lines.own = 0.02;
        let mut cfg = Config { seats: 3, ..Config::default() };
        cfg.real.lines = Some(Arc::new(lines));
        let pf = build_preflop(&cfg, &toy_tables());
        // BB calls the open of BTN, and SB has folded or called
        let crowd = |key: &str| {
            let Kind::Decision { children, .. } = &pf.game.nodes[find_key(&pf, key).unwrap()].kind else { panic!("{} is no decision", key) };
            let (Kind::Showdown { class, .. } | Kind::Showdown3 { class, .. }) = pf.game.nodes[children[1]].kind else { panic!("the call after {} sees no flop", key) };
            let Class::Added { crowd, .. } = pf.game.classes[class] else { panic!("not a measured line") };
            crowd
        };
        assert_eq!((crowd("R2.5-F"), crowd("R2.5-C")), (1.0, 1.0));
    }

    /// a solution's manifest says where the value of a flop comes from: the numbers of the hand-made model, or the table of measured lines
    #[test]
    fn the_manifest_says_what_a_flop_is_worth() {
        let mut real = Realization::default();
        assert_eq!(
            real.info(),
            r#""model":"169-class CFR+, up to 3-way flops, EQR model","real":{"ipMean":0.1,"ipSlope":0.25,"oopMean":-0.22,"oopSlope":0.32,"sprScale":3.5}"#
        );
        real.lines = Some(Arc::new(LineTable { note: "a \"test\"\nand more\n".into(), ..(*some_lines()).clone() }));
        assert_eq!(real.info(), r#""model":"169-class CFR+, up to 3-way flops, measured flops","lines":{"count":4,"note":"a 'test'"}"#);
    }

    /// with measured lines, what the app shows as the realisation of a call that ends the betting is what the solution's own value of
    /// the call says: the share of the pot it gets, for the equity it has against the raiser
    #[test]
    fn the_realisation_shown_is_the_value_of_the_call() {
        let t = toy_tables();
        let mut cfg = Config { seats: 3, ..Config::default() };
        cfg.real.lines = Some(some_lines());
        let pf = build_preflop(&cfg, &t);
        let mut s = Solver::new(&pf.game);
        (0..50).for_each(|_| s.iterate());
        s.finalize_avg();
        let ev = s.evaluate();
        // BB calls the open of BTN: 5.5 in the pot, 2.5 of it BB's
        let n = find_key(&pf, "R2.5-F").unwrap();
        let e = ev[n].as_ref().unwrap();
        let shown = realisation(&pf, n, e).expect("the call ends the betting");
        for h in [0, 50, 168] {
            let call = e.ev[pf.game.k + h];
            assert!((shown[h] - (call + 2.5) / 5.5 / e.eq[h]).abs() < 1e-4, "class {}: {} shown, the call is worth {}", h, shown[h], call);
        }
        // both of the others call: a third of the pot is even
        let n = find_key(&pf, "R2.5-C").unwrap();
        let e = ev[n].as_ref().unwrap();
        let call = e.ev[pf.game.k + 20];
        assert!((realisation(&pf, n, e).unwrap()[20] - (call + 2.5) / 7.5 * 1.5 / e.eq[20]).abs() < 1e-4);
        // a call that lets others act has none, and without lines it is the model's factor
        assert!(realisation(&pf, find_key(&pf, "R2.5").unwrap(), ev[find_key(&pf, "R2.5").unwrap()].as_ref().unwrap()).is_none());
        let plain = build_preflop(&Config { seats: 3, ..Config::default() }, &t);
        let n = find_key(&plain, "R2.5-F").unwrap();
        let (kq, ip, aggr) = plain.meta[n].call_real.unwrap();
        assert_eq!(realisation(&plain, n, e).unwrap()[7], plain.cfg.real.factor_aggr(7, ip, aggr, kq as f32 / 32.0));
    }
}
