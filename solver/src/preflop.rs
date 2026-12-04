//! 6-max preflop game: tree construction, equity-realisation payoff model and
//! export of the solved strategy in the app's binary format.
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
use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;

pub const POS: [&str; 6] = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
pub const SB: usize = 4;
pub const BB: usize = 5;

/// post-flop acting order: SB first ... BTN last
pub fn post_rank(p: usize) -> usize {
    match p {
        SB => 0,
        BB => 1,
        x => x + 2,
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
}

impl Default for Realization {
    fn default() -> Self {
        Realization { ip_mean: 0.10, ip_slope: 0.25, oop_mean: -0.22, oop_slope: 0.32, spr_scale: 3.5, table: None }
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
    pub real: Realization,
    /// rake in % of the pot of a hand that sees the flop (REFACTOR_PLAN 3-2, `rake.rs`); 0 = no rake
    pub rake_pct: f32,
    /// at most this many bb of rake (`rake::NO_CAP` = no cap)
    pub rake_cap: f32,
}

impl Default for Config {
    fn default() -> Self {
        Config {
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
            real: Realization::default(),
            rake_pct: 0.0,
            rake_cap: crate::rake::NO_CAP,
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

#[derive(Clone, Copy, Debug)]
enum ClassDef {
    AllIn,
    /// `kind`: who the aggressor is among the two players (0 OOP, 1 IP), 2 nobody (a limped pot), 3 three-way; 7 when the
    /// realisation has no table (the aggressor does not matter then, one class per SPR bucket as before)
    Flop { kq: i32, kind: u8 },
}

#[derive(Clone)]
struct St {
    inv: [f32; 6],
    folded: [bool; 6],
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
    nodes: Vec<Node>,
    meta: Vec<NodeMeta>,
    term_type: Vec<u8>,
    class_ids: HashMap<i32, usize>,
    #[allow(dead_code)]
    classes: Vec<ClassDef>,
}

fn round_half(x: f32) -> f32 {
    (x * 2.0).round() / 2.0
}

impl<'a> Builder<'a> {
    fn raise_to(&self, st: &St, p: usize) -> Option<f32> {
        let c = self.cfg;
        if st.level >= 4 || st.cur >= c.stack - 1e-3 {
            return None;
        }
        let mut size = match st.level {
            0 => match p {
                SB => c.sb_open,
                BB => c.bb_iso,
                _ => c.open,
            },
            1 => {
                let ip = post_rank(p) > post_rank(st.last_raiser.unwrap());
                let base = if ip { c.three_bet_ip_mult * st.cur } else { c.three_bet_ip_mult * st.cur + c.three_bet_oop_add };
                base + st.callers as f32 * st.cur
            }
            2 => c.four_bet_mult * st.cur,
            _ => c.stack,
        };
        size = round_half(size);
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
        let rake = if tt == 0 { 0.0 } else { crate::rake::amount(st.inv.iter().sum(), self.cfg.rake_pct, self.cfg.rake_cap) };
        self.nodes.push(Node { kind, inv: pad_inv(&st.inv), aggressor: None, rake });
        self.meta.push(NodeMeta::default());
        self.term_type.push(tt);
        self.nodes.len() - 1
    }

    /// returns (players ordered OOP -> IP, class id, terminal type 1 flop / 2 all-in / 3 three-way flop)
    fn class_for(&mut self, st: &St) -> (Vec<usize>, usize, u8) {
        let mut live: Vec<usize> = (0..6).filter(|&p| !st.folded[p]).collect();
        assert!(live.len() == 2 || live.len() == 3, "showdown must be 2 or 3 handed");
        live.sort_by_key(|&p| post_rank(p));
        let allin = st.cur >= self.cfg.stack - 1e-3;
        if allin {
            assert_eq!(live.len(), 2);
            let id = *self.class_ids.entry(-1).or_insert_with(|| {
                self.classes.push(ClassDef::AllIn);
                self.classes.len() - 1
            });
            return (live, id, 2);
        }
        let pot: f32 = st.inv.iter().sum();
        let spr = (self.cfg.stack - st.cur) / pot;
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
        let live: Vec<usize> = (0..6).filter(|&p| !st.folded[p]).collect();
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
        let matched = (0..6).filter(|&q| !st.folded[q] && (st.inv[q] - st.cur).abs() < 1e-4).count();
        // from the 3-bet on, a player with less in than the bet before this raise only folds (no cold call or raise)
        let cold = st.level >= 2 && !self.cfg.cold_play && st.inv[p] < st.prev - 1e-4;
        let can_call = if cold {
            false
        } else if st.level == 0 {
            p == SB || p == BB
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
                let live2: Vec<usize> = (0..6).filter(|&q| !n.folded[q]).collect();
                if n.cur < self.cfg.stack - 1e-3 {
                    let pot: f32 = n.inv.iter().sum();
                    let spr = (self.cfg.stack - n.cur) / pot;
                    let kq = (self.cfg.real.k(spr) * 32.0).round() as i32;
                    let is_ip = live2.iter().all(|&q| q == p || post_rank(p) > post_rank(q));
                    call_real = Some((kq, is_ip, if live2.len() == 3 { Aggr::Mixed } else { Aggr::Caller }));
                }
            }
            acts.push((ActKind::Call, st.cur, n));
        }
        let normal = if cold { None } else { self.raise_to(st, p) };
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
            n.pending = (1..6).map(|i| (p + i) % 6).filter(|&q| !n.folded[q]).collect();
            let kind = if size >= self.cfg.stack - 1e-3 { ActKind::AllIn } else { ActKind::Raise };
            acts.push((kind, size, n));
        }
        let idx = self.nodes.len();
        self.nodes.push(Node { kind: Kind::Fold { winner: 0 }, inv: pad_inv(&st.inv), aggressor: st.last_raiser, rake: 0.0 });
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
    let mut b = Builder {
        cfg,
        nodes: Vec::new(),
        meta: Vec::new(),
        term_type: Vec::new(),
        class_ids: HashMap::new(),
        classes: Vec::new(),
    };
    let mut inv = [0f32; 6];
    inv[SB] = 0.5;
    inv[BB] = 1.0;
    let st = St {
        inv,
        folded: [false; 6],
        level: 0,
        cur: 1.0,
        prev: 0.0,
        callers: 0,
        pending: vec![0, 1, 2, 3, 4, 5],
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

    let mut classes = Vec::new();
    for def in &b.classes {
        match *def {
            ClassDef::AllIn => {
                let mut m = vec![0f32; k * k];
                for i in 0..k * k {
                    m[i] = pm[i] * t.eq[i];
                }
                classes.push(Class { a: m.clone(), b: m });
            }
            ClassDef::Flop { kq, kind } => {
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
                classes.push(Class { a: ma, b: mb });
            }
        }
    }
    let game = Game {
        n_players: 6,
        k,
        pm: vec![pm; 6],
        prior: vec![prior; 6],
        classes,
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

pub fn report(pf: &Preflop, ev: &[Option<NodeEval>]) -> String {
    // position keys (`find_key`): the 3-bets are named by their size; a line the tree does not have is left out
    let lines: [(&str, &str); 15] = [
        ("UTG RFI", "root"),
        ("HJ RFI", "F"),
        ("CO RFI", "F-F"),
        ("BTN RFI", "F-F-F"),
        ("SB RFI", "F-F-F-F"),
        ("BB vs SB limp", "F-F-F-F-C"),
        ("BB vs SB open", "F-F-F-F-R3"),
        ("BB vs BTN open", "F-F-F-R2.5-F"),
        ("BB vs CO open", "F-F-R2.5-F-F"),
        ("BB vs UTG open", "R2.5-F-F-F-F"),
        ("BTN vs UTG open", "R2.5-F-F"),
        ("BTN open vs SB 3bet", "F-F-F-R2.5-R11-F"),
        ("BTN open vs SB 3bet 9", "F-F-F-R2.5-R9-F"),
        ("BTN open vs BB 3bet", "F-F-F-R2.5-F-R11"),
        ("BTN open vs BB 3bet 9", "F-F-F-R2.5-F-R9"),
    ];
    let mut s = String::new();
    for (name, key) in lines {
        if let Some(n) = find_key(pf, key) {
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
                    format!("{}-{}", POS[*player].to_lowercase(), if kind == 1 { "limp" } else { "open" })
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

    // manifest (`rake` only with rake: without it, it is the manifest made before rake existed, docs/03)
    let mut js = String::new();
    let rake = crate::rake::json(pf.cfg.rake_pct, pf.cfg.rake_cap).map(|r| format!(",\"rake\":{}", r)).unwrap_or_default();
    let _ = write!(
        js,
        "{{\"format\":1,\"id\":\"{}\",\"players\":[{}],\"stack\":{},\"blinds\":[0.5,1]{},\"info\":{},\"chunks\":[{}],\"nodes\":[",
        id,
        POS.iter().map(|p| format!("\"{}\"", p)).collect::<Vec<_>>().join(","),
        pf.cfg.stack,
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
            let eqr_a = pf.meta[i].call_real;
            buf.push(if eqr_a.is_some() { 1 } else { 0 });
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
            if let Some((kq, ip, aggr)) = eqr_a {
                for h in 0..k {
                    let r = pf.cfg.real.factor_aggr(h, ip, aggr, kq as f32 / 32.0);
                    buf.push((r * 100.0).round().clamp(0.0, 255.0) as u8);
                }
            }
        }
        total_bytes += buf.len();
        std::fs::write(format!("{}/chunk-{}.bin", dir, ci), buf)?;
    }
    Ok(ExportStats { nodes: order.len(), bytes: total_bytes })
}

/// the engine supports up to `MAXP` players; the preflop game has six
fn pad_inv(inv: &[f32; 6]) -> [f32; MAXP] {
    let mut v = [0f32; MAXP];
    v[..6].copy_from_slice(inv);
    v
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
}
