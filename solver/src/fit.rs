//! From measured flops to the table of lines that `gen_preflop --lines` solves with (REFACTOR_PLAN 6-11, docs/07 §2).
//!
//! On a flop a hand wins a share of the pot that differs from its equity.  By how much is explained by the parts it plays there
//! (`lines::PARTS`) and by its equity on that flop, in the same way for all hands of a player, less what the hands of a range take from each
//! other (`engine::Added`, in the same way for all lines).  What is then left of a class, over all its flops, counts as far as it is more than
//! noise.  Every hand is compared with the mean of its range on the same flop: these means add up to the pot, and how the pot is split
//! between the players goes with the flop too (their equities and parts), so a few flops tell it for all.
//!
//! With three players the equity of a hand is a third of its equities against the two others: what it would get if every two of them played for a
//! third of the pot (`engine::Class::Added`).
use crate::cards::*;
use crate::equity::EquityTables;
use crate::lines::{alike, crowd, mean_parts, AtTheFlop, LineTable, LineValues, Table, PARTS};
use crate::solution_io::PfSolution;

const K: usize = NUM_CLASSES;
/// what explains the share of a hand: 16 parts (the 17th, `nothing`, is what is left) and its equity
const F: usize = 17;
/// what the hands of a range take from each other: a hand from itself, and one weight per part
const C: usize = 18;

/// A hand class on one flop
#[derive(Clone, Debug)]
pub struct Hand {
    pub flop: usize,
    pub class: usize,
    /// its combos that the range has on this flop
    pub combos: f64,
    /// the opponents' hands (with two of them, pairs of hands) that its combos meet, whether the range has them or not
    pub meets: f64,
    /// how much its value matters (`PfSolution::near`: 1 = always played)
    pub counts: f64,
    pub equity: f64,
    /// the share of the pot it gets, less its equity
    pub more: f64,
    /// how many of its combos play each of the `PARTS` (0 to 1)
    pub plays: [f64; 17],
}

/// A line measured on the ranges of one solution; by player, the first to act after the flop first
#[derive(Clone, Debug)]
pub struct Measured {
    pub id: String,
    pub at: AtTheFlop,
    pub flops: usize,
    /// class weights, 0 to 1
    pub ranges: Vec<Vec<f64>>,
    /// if the line ends with a call: how often every class folds instead
    pub folds: Vec<f64>,
    pub hands: Vec<Vec<Hand>>,
    /// the rounds of measuring and solving are counted up: a later one is nearer to the ranges that are looked for
    pub round: u32,
}

/// What the fit found out about a line
pub struct Found {
    pub id: String,
    /// flops, each times the weight of its round
    pub flops: f64,
    /// by player: mean equity and mean share of the pot of his range
    pub equity: Vec<f64>,
    pub share: Vec<f64>,
    /// by round: how far the share of the last player, in position, is from the mean
    pub rounds: Vec<(u32, f64)>,
    /// by player: what is left of a hand on one flop, and how different the classes are beyond their parts and equity
    pub noise: Vec<f64>,
    pub classes: Vec<f64>,
}

/// A tree with one bet size gives strong hands less of a deep pot than the one the app's flops are solved with (`--sizes plan`), and the range in
/// position 0.3% too much.  By the pots behind: what is added to the share of a hand that gets `SHARES` of the pot, `[out of position, in position]`
/// (from line-flops solved with both trees and the same ranges: 42 with 40 bb, 28 with 100 bb; in 28 of 3-bet pots there was nothing to correct)
const MORE_SIZES: [(f64, [[f64; 6]; 2]); 3] = [
    (5.0, [[0.0; 6]; 2]),
    (6.8, [[-0.0053, 0.0131, 0.0094, 0.0212, 0.0359, 0.0373], [-0.0241, -0.0009, 0.0012, 0.0030, 0.0109, 0.0077]]),
    (17.0, [[-0.0068, -0.0006, 0.0094, 0.0515, 0.1116, 0.2296], [-0.0163, -0.0135, 0.0095, 0.0394, 0.0894, 0.1588]]),
];
const SHARES: [f64; 6] = [0.0, 0.5, 1.0, 1.5, 2.0, 3.0];

fn more_sizes(player: usize, behind: f64, share: f64) -> f64 {
    let by_share = |added: &[f64; 6]| between(&std::array::from_fn::<_, 6, _>(|i| (SHARES[i], added[i])), share);
    between(&MORE_SIZES.map(|(spr, added)| (spr, by_share(&added[player]))), behind)
}

/// Three players are solved on 8 turn and 6 river cards.  Whoever knows which cards can come plays weak hands too well: strong hands get less than on
/// all cards and weak ones more, and so do strong and weak ranges.  Added to the share, by the share; and to all hands of a range that much of what it
/// gets above a third of the pot (from 40 flops of 5 lines, 20 to 100bb deep, solved with 24 x 16 cards as well, times 1.3 for all 49 x 48: with two
/// players that is what is left of the difference)
const FEW_CARDS: [(f64, f64); 7] = [(0.0, -0.0505), (0.15, -0.0851), (0.35, -0.1017), (0.7, -0.0069), (1.1, 0.0111), (1.6, 0.0889), (2.4, 0.1441)];
const FEW_CARDS_LEAD: f64 = 0.112;

fn between(points: &[(f64, f64)], x: f64) -> f64 {
    let i = points.iter().position(|p| x < p.0).unwrap_or(points.len());
    match i {
        0 => points[0].1,
        i if i == points.len() => points[i - 1].1,
        i => {
            let ((x0, y0), (x1, y1)) = (points[i - 1], points[i]);
            y0 + (y1 - y0) * (x - x0) / (x1 - x0)
        }
    }
}

/// What is left of a measurement that was interrupted (`text`: the output of `measure_lines`, which begins with `head` and writes a flop in one
/// go, a row for each class of each of the players, the last one being "IP"): the text up to the last flop that is complete, and the line and flop
/// of each.  None if it is another measurement
pub fn finished(text: &str, head: &str) -> Option<(String, Vec<(String, String)>)> {
    let (mut kept, mut flops) = (head.to_string(), Vec::new());
    let mut from = 0;
    let rows: Vec<&str> = text.strip_prefix(head)?.split_inclusive('\n').filter(|r| r.ends_with('\n')).collect();
    for (i, row) in rows.iter().enumerate() {
        let cells: Vec<&str> = row.split('\t').take(4).map(str::trim_end).collect();
        if let [id, flop, "IP", "168"] = cells[..] {
            flops.push((id.to_string(), flop.to_string()));
            kept.extend(rows[from..=i].iter().copied());
            from = i + 1;
        }
    }
    Some((kept, flops))
}

/// The measurements in `text` (the output of `measure_lines`), made on the ranges of `sol`; `lines` says what the ids stand for.
pub fn read(text: &str, sol: &PfSolution, lines: &[(String, AtTheFlop)], round: u32) -> Result<Vec<Measured>, String> {
    let told = |what: &str| text.lines().take_while(|l| l.starts_with('#')).any(|l| l.contains(what));
    let plan_tree = told("tree plan");
    let few_cards = told("three players 8x6x");
    let mut rows = text.lines().filter(|l| !l.starts_with('#')).map(|l| l.split('\t').collect::<Vec<_>>());
    let head = rows.next().ok_or("no line")?;
    let at = |name: &str| head.iter().position(|h| *h == name);
    let col = |name: &str| at(name).ok_or(format!("no column {}", name));
    let (line, flop, role, class) = (col("line")?, col("flop")?, col("role")?, col("class")?);
    let numbers = [col("combos")?, col("w")?, col("share")?, col("all_w")?, col("all_share")?, col("all_equity")?];
    // (the 17th part was not written at first)
    let marks: Vec<usize> = PARTS[..16].iter().map(|p| col(p)).collect::<Result<_, _>>()?;
    let mut out: Vec<Measured> = Vec::new();
    // per line of `out`: the names of its flops, and per player and flop the sums that shift the best values to the mean of the range's
    let mut names: Vec<Vec<String>> = Vec::new();
    let mut shift: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
    let mut near: Vec<Vec<Vec<f32>>> = Vec::new();
    // per line, player and class: the combos of its range on all flops, and how many the flops leave it
    let mut dealt: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
    for r in rows {
        let cell = |i: usize| r.get(i).copied().ok_or("a short row".to_string());
        let number = |i: usize| cell(i)?.parse::<f64>().map_err(|e| format!("{}: {}", r.join(" "), e));
        let id = cell(line)?;
        let l = match out.iter().position(|m| m.id == id) {
            Some(l) => l,
            None => {
                let end = &lines.iter().find(|x| x.0 == id).ok_or(format!("{}: not in the list of lines", id))?.1;
                let range = |key: &str| -> Result<Vec<f64>, String> {
                    let (node, ai) = sol.line_end(key).ok_or(format!("{}: the solution has no line {}", id, key))?;
                    Ok(sol.range_at(node, ai).ok_or(format!("{}: no range at {}", id, key))?.iter().map(|&x| x as f64).collect())
                };
                let folds = end.call.map(|(p, _)| range(&format!("{}F", end.keys[p].strip_suffix('C').unwrap()))).transpose()?.unwrap_or_default();
                let ranges: Vec<Vec<f64>> = end.keys.iter().map(|key| range(key)).collect::<Result<_, _>>()?;
                near.push(end.keys.iter().map(|key| sol.near(key, 0.04 * end.pot).unwrap()).collect());
                dealt.push(ranges.iter().map(|_| vec![[0.0; 2]; K]).collect());
                shift.push(vec![Vec::new(); ranges.len()]);
                names.push(Vec::new());
                out.push(Measured { id: id.to_string(), at: end.clone(), flops: 0, hands: vec![Vec::new(); ranges.len()], ranges, folds, round });
                out.len() - 1
            }
        };
        let m = &mut out[l];
        let p = match cell(role)? {
            "OOP" => 0,
            "MID" if m.ranges.len() == 3 => 1,
            "IP" => m.ranges.len() - 1,
            other => return Err(format!("{}: no player {}", id, other)),
        };
        let name = cell(flop)?;
        let f = names[l].iter().position(|n| n == name).unwrap_or_else(|| {
            names[l].push(name.to_string());
            shift[l].iter_mut().for_each(|s| s.push([0.0; 2]));
            names[l].len() - 1
        });
        m.flops = names[l].len();
        let c = number(class)? as usize;
        let [combos, w, mut share, meets, mut best, equity] = [number(numbers[0])?, number(numbers[1])?, number(numbers[2])?, number(numbers[3])?, number(numbers[4])?, number(numbers[5])?];
        let free = class_combos(c).iter().filter(|(a, b)| !name.contains(&card_name(*a)) && !name.contains(&card_name(*b))).count();
        let d = &mut dealt[l][p][c];
        (d[0], d[1]) = (d[0] + combos, d[1] + free as f64);
        if meets <= 0.0 {
            continue;
        }
        if !plan_tree && m.ranges.len() == 2 {
            let behind = (m.at.stack / m.at.pot) as f64;
            (share, best) = (share + more_sizes(p, behind, share), best + more_sizes(p, behind, best));
        }
        let mut lead = 0.0;
        if few_cards && m.ranges.len() == 3 {
            lead = FEW_CARDS_LEAD * (share - 1.0 / 3.0);
            (share, best) = (share + between(&FEW_CARDS, share), best + between(&FEW_CARDS, best));
        }
        let s = &mut shift[l][p][f];
        (s[0], s[1]) = (s[0] + w, s[1] + w * (best - share - lead));
        let mut plays = [0.0; 17];
        for (x, &i) in plays.iter_mut().zip(&marks) {
            *x = number(i)?;
        }
        plays[16] = (1.0 - plays[..10].iter().sum::<f64>()).clamp(0.0, 1.0);
        m.hands[p].push(Hand { flop: f, class: c, combos, meets, counts: (near[l][p][c] as f64).max(0.01), equity, more: best - equity, plays });
    }
    // the ranges the flops were solved with (a class that no flop leaves a combo to keeps the solution's)
    for (m, dealt) in out.iter_mut().zip(&dealt) {
        for (range, dealt) in m.ranges.iter_mut().zip(dealt) {
            for (r, [combos, free]) in range.iter_mut().zip(dealt).filter(|(_, d)| d[1] > 0.0) {
                *r = combos / free;
            }
        }
    }
    // the value of a hand is its best answer's: on every flop the hands of the range get together what they get in the solution
    for (m, shift) in out.iter_mut().zip(&shift) {
        for (hands, shift) in m.hands.iter_mut().zip(shift) {
            for h in hands {
                let [w, more] = shift[h.flop];
                h.more -= if w > 0.0 { more / w } else { 0.0 };
            }
        }
    }
    Ok(out)
}

fn mean(v: &[f64], w: &[f64]) -> f64 {
    v.iter().zip(w).map(|(v, w)| v * w).sum::<f64>() / w.iter().sum::<f64>()
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// `a x = b` (Gauss, with the largest pivot); `a` is symmetric and has something on its diagonal
fn solve<const N: usize>(mut a: [[f64; N]; N], mut b: [f64; N]) -> [f64; N] {
    for i in 0..N {
        let p = (i..N).max_by(|&x, &y| a[x][i].abs().total_cmp(&a[y][i].abs())).unwrap();
        a.swap(i, p);
        b.swap(i, p);
        for r in i + 1..N {
            let f = a[r][i] / a[i][i];
            for c in i..N {
                a[r][c] -= f * a[i][c];
            }
            b[r] -= f * b[i];
        }
    }
    for i in (0..N).rev() {
        b[i] = (b[i] - (i + 1..N).map(|c| a[i][c] * b[c]).sum::<f64>()) / a[i][i];
    }
    b
}

/// The weighted sums of least squares on the features `x`; a little is added to the diagonal, so that a part no hand plays gets 0
struct Squares {
    a: [[f64; F]; F],
}

impl Squares {
    fn new<'a>(rows: impl Iterator<Item = (&'a [f64; F], f64)>) -> Squares {
        let (mut a, mut all) = ([[0.0; F]; F], 0.0);
        for (x, w) in rows {
            all += w;
            for i in 0..F {
                for j in 0..F {
                    a[i][j] += w * x[i] * x[j];
                }
            }
        }
        for (i, row) in a.iter_mut().enumerate() {
            row.iter_mut().for_each(|v| *v /= all);
            row[i] += 1e-3 * row[i] + 1e-6;
        }
        Squares { a }
    }

    /// the coefficients of `x` that explain `y`
    fn fit<'a>(&self, rows: impl Iterator<Item = (&'a [f64; F], f64, f64)>) -> [f64; F] {
        let (mut b, mut all) = ([0.0; F], 0.0);
        for (x, y, w) in rows {
            all += w;
            (0..F).for_each(|i| b[i] += w * x[i] * y);
        }
        solve(self.a, b.map(|v| v / all))
    }
}

/// The hands of one player of a measured line, each less the mean of his range on the same flop
struct Side {
    x: Vec<[f64; F]>,
    /// what the hands of the range take from each other, per unit of the weights that are looked for
    z: Vec<[f64; C]>,
    y: Vec<f64>,
    /// adds up to 1 on every flop, times 1 / flops
    w: Vec<f64>,
    class: Vec<usize>,
    /// per flop, the mean of the range
    mean_x: Vec<[f64; F]>,
    mean_y: Vec<f64>,
}

fn part(at: &AtTheFlop) -> f64 {
    crowd(at.stack / at.pot) as f64
}

/// The hands of every player of a measured line; what their ranges get above their equities adds up to 0 on every flop (three players: nearly, the
/// opponents of a hand count as if they did not block each other)
fn sides(m: &Measured) -> Vec<Side> {
    let mut sides: Vec<Side> = (0..m.ranges.len()).map(|p| side(m, p)).collect();
    for f in 0..m.flops {
        let over = sides.iter().map(|s| s.mean_y[f]).sum::<f64>() / sides.len() as f64;
        sides.iter_mut().for_each(|s| s.mean_y[f] -= over);
    }
    sides
}

fn side(m: &Measured, p: usize) -> Side {
    let (range, hands, n) = (&m.ranges[p], &m.hands[p], m.flops);
    let width = (0..K).map(|c| range[c] * class_count(c) as f64).sum::<f64>() / 1326.0;
    // how much of the range plays each part on each flop
    let mut busy = vec![([0.0; 17], 0.0); n];
    for h in hands {
        let (sum, of) = &mut busy[h.flop];
        *of += h.combos;
        sum.iter_mut().zip(&h.plays).for_each(|(s, x)| *s += h.combos * x);
    }
    let x: Vec<[f64; F]> = hands.iter().map(|h| std::array::from_fn(|i| if i < 16 { h.plays[i] } else { h.equity })).collect();
    let z: Vec<[f64; C]> = hands
        .iter()
        .map(|h| {
            let (sum, of) = &busy[h.flop];
            let own = (range[h.class] / width).min(250.0).sqrt();
            std::array::from_fn(|i| -part(&m.at) * if i == 0 { own } else { h.plays[i - 1] * sum[i - 1] / of.max(1e-9) })
        })
        .collect();
    let mut mass = vec![0.0; n];
    let mut all = vec![0.0; n];
    let (mut mean_x, mut mean_z, mut mean_y) = (vec![[0.0; F]; n], vec![[0.0; C]; n], vec![0.0; n]);
    for (i, h) in hands.iter().enumerate() {
        let w = range[h.class] * h.meets;
        mass[h.flop] += w;
        all[h.flop] += h.meets * h.counts;
        mean_x[h.flop].iter_mut().zip(&x[i]).for_each(|(s, v)| *s += w * v);
        mean_z[h.flop].iter_mut().zip(&z[i]).for_each(|(s, v)| *s += w * v);
        mean_y[h.flop] += w * h.more;
    }
    for f in 0..n {
        let of = mass[f].max(1e-12);
        mean_x[f].iter_mut().chain(&mut mean_z[f]).for_each(|v| *v /= of);
        mean_y[f] /= of;
    }
    Side {
        x: x.iter().zip(hands).map(|(x, h)| std::array::from_fn(|i| x[i] - mean_x[h.flop][i])).collect(),
        z: z.iter().zip(hands).map(|(z, h)| std::array::from_fn(|i| z[i] - mean_z[h.flop][i])).collect(),
        y: hands.iter().map(|h| h.more - mean_y[h.flop]).collect(),
        w: hands.iter().map(|h| h.meets * h.counts / all[h.flop] / n as f64).collect(),
        class: hands.iter().map(|h| h.class).collect(),
        mean_x,
        mean_y,
    }
}

/// What the hands of a range take from each other, common to all lines and not negative: every side is one witness, however noisy it is
fn crowding(sides: &[Vec<Side>]) -> [f64; C] {
    let (mut a, mut b) = ([[0.0; C]; C], [0.0; C]);
    for s in sides.iter().flatten() {
        let squares = Squares::new(s.x.iter().zip(s.w.iter().copied()));
        let of_y = squares.fit(s.x.iter().zip(&s.y).zip(&s.w).map(|((x, y), w)| (x, *y, *w)));
        let of_z: [[f64; F]; C] = std::array::from_fn(|j| squares.fit(s.x.iter().zip(&s.z).zip(&s.w).map(|((x, z), w)| (x, z[j], *w))));
        let rest: Vec<(f64, [f64; C])> = s.x.iter().zip(&s.y).zip(&s.z).map(|((x, y), z)| (y - dot(x, &of_y), std::array::from_fn(|j| z[j] - dot(x, &of_z[j])))).collect();
        let noise = rest.iter().zip(&s.w).map(|((y, _), w)| w * y * y).sum::<f64>();
        for ((y, z), w) in rest.iter().zip(&s.w) {
            for i in 0..C {
                b[i] += w * z[i] * y / noise;
                for j in 0..C {
                    a[i][j] += w * z[i] * z[j] / noise;
                }
            }
        }
    }
    // least squares with no weight below 0: one weight after the other until none moves
    let mut k = [0.0; C];
    (0..C).for_each(|i| a[i][i] += 1e-9);
    for _ in 0..3000 {
        let mut moved = 0f64;
        for i in 0..C {
            let new = ((b[i] - dot(&a[i], &k)) / a[i][i] + k[i]).max(0.0);
            moved = moved.max((new - k[i]).abs() * a[i][i].sqrt());
            k[i] = new;
        }
        if moved < 1e-9 {
            break;
        }
    }
    k
}

/// what a player's share of the pot goes with on a flop: how much more often than the others he plays each part, and his equity
fn split_features(s: &[Side], p: usize, flop: usize) -> [f64; F] {
    let others = (s.len() - 1) as f64;
    let mine = &s[p].mean_x[flop];
    std::array::from_fn(|i| if i < 16 { mine[i] - s.iter().enumerate().filter(|(q, _)| *q != p).map(|(_, s)| s.mean_x[flop][i]).sum::<f64>() / others } else { mine[16] })
}

/// How the share of a player differs from flop to flop, by the features of the flop; common to all lines with as many players
fn split_by_flop(sides: &[Vec<Side>], players: usize) -> [f64; F] {
    let (mut a, mut b) = ([[0.0; F]; F], [0.0; F]);
    for (s, p) in sides.iter().filter(|s| s.len() == players && s[0].mean_y.len() >= 3).flat_map(|s| (0..players).map(move |p| (s, p))) {
        let n = s[p].mean_y.len();
        let x: Vec<[f64; F]> = (0..n).map(|f| split_features(s, p, f)).collect();
        let middle: [f64; F] = std::array::from_fn(|i| x.iter().map(|x| x[i]).sum::<f64>() / n as f64);
        let y = s[p].mean_y.iter().sum::<f64>() / n as f64;
        for f in 0..n {
            let d: [f64; F] = std::array::from_fn(|i| x[f][i] - middle[i]);
            // (every flop once, not once for each player)
            for i in 0..F {
                b[i] += d[i] * (s[p].mean_y[f] - y) / players as f64;
                (0..F).for_each(|j| a[i][j] += d[i] * d[j] / players as f64);
            }
        }
    }
    (0..F).for_each(|i| a[i][i] += 0.05 * a[i][i] + 1e-3);
    solve(a, b)
}

/// what the classes are worth beyond the mean of their range (over all flops, nothing taken by the range), with the noise that is left on a flop
/// and how different the classes are
fn worth(sides: &[(&Side, f64)], crowd: &[f64; C], against: &[f64], plays: &[[f64; 17]]) -> (Vec<f64>, f64, f64) {
    // the rounds together, each with its weight
    let rows = || sides.iter().flat_map(|(s, times)| (0..s.y.len()).map(move |i| (&s.x[i], s.y[i] - dot(&s.z[i], crowd), s.w[i] * times, s.class[i])));
    let flops = sides.iter().map(|(s, _)| s.mean_y.len()).sum::<usize>() as f64;
    let b = Squares::new(rows().map(|(x, _, w, _)| (x, w))).fit(rows().map(|(x, y, w, _)| (x, y, w)));
    // per class: sums of the weights, of their squares and of what is left
    let mut left = vec![[0.0; 3]; K];
    for (x, y, w, c) in rows() {
        let v = &mut left[c];
        (v[0], v[1], v[2]) = (v[0] + w, v[1] + w * w, v[2] + w * (y - dot(x, &b)));
    }
    let own: Vec<f64> = left.iter().map(|v| if v[0] > 0.0 { v[2] / v[0] } else { 0.0 }).collect();
    let seen: Vec<f64> = left.iter().map(|v| if v[0] > 0.0 { v[0] * v[0] / v[1] } else { 0.0 }).collect();
    let all: f64 = rows().map(|r| r.2).sum();
    let noise = rows().map(|(x, y, w, c)| w * (y - dot(x, &b) - own[c]).powi(2)).sum::<f64>() / all * flops / (flops - 1.0).max(1.0);
    let different = (left.iter().zip(&own).zip(&seen).map(|((v, m), n)| v[0] * (m * m - noise / n.max(1.0))).sum::<f64>() / all).max(1e-6);
    let v = (0..K)
        .map(|c| {
            let trust = if seen[c] > 0.0 { different / (different + noise / seen[c]) } else { 0.0 };
            dot(&plays[c][..16], &b[..16]) + against[c] * b[16] + trust * own[c]
        })
        .collect();
    (v, noise.sqrt(), different.sqrt())
}

/// The ranges of a line against each other: by player and class, its combos times what they meet, and its equity
struct Meeting {
    mass: Vec<Vec<f64>>,
    equity: Vec<Vec<f64>>,
}

fn meeting(eq: &EquityTables, ranges: &[Vec<f64>]) -> Meeting {
    let players = ranges.len();
    let pairs = (players * (players - 1) / 2) as f64;
    let (mut mass, mut equity) = (ranges.to_vec(), vec![vec![0.0; K]; players]);
    for (p, q) in (0..players).flat_map(|p| (0..players).filter(move |&q| q != p).map(move |q| (p, q))) {
        for a in 0..K {
            let (n, e) = (&eq.n[a * K..(a + 1) * K], &eq.eq[a * K..(a + 1) * K]);
            let met: f64 = n.iter().zip(&ranges[q]).map(|(n, x)| *n as f64 * x).sum();
            let won: f64 = n.iter().zip(e).zip(&ranges[q]).map(|((n, e), x)| (n * e) as f64 * x).sum();
            mass[p][a] *= met;
            equity[p][a] += if met > 0.0 { won / met } else { 0.5 } / pairs;
        }
    }
    Meeting { mass, equity }
}

/// `engine::Solver::crowding`: what every class gets more, for the classes of a range (`k` = the classes that play the same parts)
fn taken(range: &[f64], own: f64, k: &[f64], part: f64) -> Vec<f64> {
    let combos: Vec<f64> = (0..K).map(|c| range[c] * class_count(c) as f64 / 1326.0).collect();
    let width: f64 = combos.iter().sum();
    let p: Vec<f64> = combos.iter().map(|x| x / width).collect();
    let own: Vec<f64> = range.iter().map(|x| own * (x / width).min(250.0).sqrt()).collect();
    let same: Vec<f64> = k.chunks(K).map(|row| dot(row, &p)).collect();
    let even = dot(&p, &own) / 3.0 + dot(&p, &same) / 2.0;
    own.iter().zip(&same).map(|(o, s)| part * (even - o - s)).collect()
}

/// By how much a player gets more on the flops of a line than on all flops, as far as their features tell; `split`: `split_by_flop` for as many players
fn kinder(m: &Measured, s: &[Side], p: usize, split: &[f64; F], plays: &[[f64; 17]], meet: &Meeting) -> Vec<f64> {
    let part_of = |q: usize, k: usize| mean(&plays.iter().map(|x| x[k]).collect::<Vec<_>>(), &meet.mass[q]);
    let others = (s.len() - 1) as f64;
    let all: [f64; F] = std::array::from_fn(|k| {
        if k < 16 { part_of(p, k) - (0..s.len()).filter(|&q| q != p).map(|q| part_of(q, k)).sum::<f64>() / others } else { mean(&meet.equity[p], &meet.mass[p]) }
    });
    (0..m.flops).map(|f| split_features(s, p, f).iter().zip(&all).zip(split).map(|((x, a), g)| (x - a) * g).sum()).collect()
}

/// The share of the pot that every hand of a player gets on its flop, brought to the average of all flops as far as the parts tell that are played on
/// it: a few flops are not like all of them
fn on_any_flop(m: &Measured, s: &[Side], p: usize, split: &[f64; F], plays: &[[f64; 17]], eq: &EquityTables) -> Vec<f64> {
    let meet = meeting(eq, &m.ranges);
    let kinder = kinder(m, s, p, split, plays, &meet);
    let s = &s[p];
    let b = Squares::new(s.x.iter().zip(s.w.iter().copied())).fit(s.x.iter().zip(&s.y).zip(&s.w).map(|((x, y), w)| (x, *y, *w)));
    let usual: Vec<f64> = (0..K).map(|c| dot(&plays[c][..16], &b[..16]) + meet.equity[p][c] * b[16]).collect();
    let middle = mean(&usual, &meet.mass[p]);
    let hands = m.hands[p].iter().zip(&s.x).zip(&s.y);
    hands.map(|((h, x), y)| meet.equity[p][h.class] + s.mean_y[h.flop] - kinder[h.flop] + usual[h.class] - middle + y - dot(x, &b)).collect()
}

/// The number of every round of measuring (`Measured::round`), by the table it was made at: they are counted up, and the last ones of all tables
/// have the same number
pub fn count_rounds(tables: &[Table]) -> Vec<u32> {
    let of = |t: &Table, rounds: &[Table]| rounds.iter().filter(|x| *x == t).count();
    let most = tables.iter().map(|t| of(t, tables)).max().unwrap_or(0);
    tables.iter().enumerate().map(|(i, t)| (most - of(t, &tables[i..])) as u32).collect()
}

/// The table of all lines in `measured` (several rounds of the same line together: a round counts `keep` times as much as the one after it), and
/// what was found out about each.  The values are for the ranges of the last round.
pub fn fit(measured: &[Measured], eq: &EquityTables, keep: f64) -> (LineTable, Vec<Found>) {
    let sides: Vec<Vec<Side>> = measured.iter().map(sides).collect();
    let crowd = crowding(&sides);
    let split = [2, 3].map(|players| split_by_flop(&sides, players));
    let mut table = LineTable { own: crowd[0] as f32, alike: std::array::from_fn(|i| crowd[1 + i] as f32), ..LineTable::default() };
    let same: Vec<f64> = alike(&table.alike).iter().map(|&x| x as f64).collect();
    let plays = mean_parts();
    let last = measured.iter().map(|m| m.round).max().unwrap_or(0);
    let mut ids: Vec<&str> = Vec::new();
    measured.iter().filter(|m| m.flops > 0).for_each(|m| if !ids.contains(&m.id.as_str()) { ids.push(&m.id) });
    let mut found = Vec::new();
    for id in ids {
        let mut of: Vec<usize> = (0..measured.len()).filter(|&i| measured[i].id == id && measured[i].flops > 0).collect();
        of.sort_by_key(|&i| measured[i].round);
        let weight = |i: usize| keep.powi((last - measured[i].round) as i32) * measured[i].flops as f64;
        let newest = &measured[*of.last().unwrap()];
        let at = &newest.at;
        let players = at.seats.len();
        let others = (players - 1) as f64;
        let now = meeting(eq, &newest.ranges);
        let fitted: Vec<(Vec<f64>, f64, f64)> = (0..players).map(|p| worth(&of.iter().map(|&i| (&sides[i][p], weight(i))).collect::<Vec<_>>(), &crowd, &now.equity[p], plays)).collect();
        // what the hands of a range are worth above their equity, on the average
        let gaps = |meet: &Meeting, ranges: &[Vec<f64>]| -> Vec<f64> {
            let gap = |p: usize| {
                let u = taken(&ranges[p], crowd[0], &same, part(at));
                mean(&fitted[p].0.iter().zip(&u).map(|(v, u)| v + u).collect::<Vec<_>>(), &meet.mass[p])
            };
            (0..players).map(gap).collect()
        };
        // What is missing for the shares that the ranges get: told by every round on its own ranges.  A range gets what it is worth above its equity,
        // less the mean of what the others are; the players' numbers add up to 0
        let told: Vec<(u32, Vec<f64>, f64)> = of
            .iter()
            .map(|&i| {
                let (m, s) = (&measured[i], &sides[i]);
                let meet = meeting(eq, &m.ranges);
                let gap = gaps(&meet, &m.ranges);
                let missing = |p: usize| {
                    // the flops of this round, each brought to the mean of all flops
                    let level = s[p].mean_y.iter().zip(kinder(m, s, p, &split[players - 2], plays, &meet)).map(|(y, k)| y - k).sum::<f64>() / m.flops as f64;
                    others / players as f64 * level - gap[p]
                };
                let missing: Vec<f64> = (0..players).map(missing).collect();
                let over = missing.iter().sum::<f64>() / players as f64;
                (m.round, missing.iter().map(|x| x - over).collect(), weight(i))
            })
            .collect();
        let of_all = |p: usize| mean(&told.iter().map(|t| t.1[p]).collect::<Vec<_>>(), &told.iter().map(|t| t.2).collect::<Vec<_>>());
        let missing: Vec<f64> = (0..players).map(of_all).collect();
        let bonus = fitted.iter().zip(&missing).map(|(f, x)| f.0.iter().map(|v| (v + x) as f32).collect()).collect();
        // what every range gets by the table
        let worth: Vec<f64> = gaps(&now, &newest.ranges).iter().zip(&missing).map(|(g, x)| g + x).collect();
        let equity: Vec<f64> = (0..players).map(|p| mean(&now.equity[p], &now.mass[p])).collect();
        let last = players - 1;
        found.push(Found {
            id: id.to_string(),
            flops: told.iter().map(|t| t.2).sum(),
            share: (0..players).map(|p| equity[p] + worth[p] - (worth.iter().sum::<f64>() - worth[p]) / others).collect(),
            equity,
            rounds: told.iter().map(|t| (t.0, (t.1[last] - missing[last]) * players as f64 / others)).collect(),
            noise: fitted.iter().map(|f| f.1).collect(),
            classes: fitted.iter().map(|f| f.2).collect(),
        });
        table.lines.push(LineValues { id: id.to_string(), seats: at.seats.clone(), level: at.level, bet: at.bet, kind: at.kind, spr: at.stack / at.pot, ante: at.ante, bonus });
    }
    (table, found)
}

/// What the calls that end a line are worth on its flops, against folding
pub struct Calls {
    pub id: String,
    pub flops: usize,
    /// what a call costs, and the pot it makes
    pub price: f64,
    pub pot: f64,
    /// combos that call, and those that fold
    pub combos: [f64; 2],
    /// bb per call: what folding the hands that lose would save.  Which hands lose is told by the other flops, not by the one they are counted on:
    /// noise is no gain
    pub loses: f64,
    /// bb per fold: what calling with the hands that win would bring, told in the same way
    pub misses: f64,
    /// hands that call and fold (each at least 5%): what a call gets more than a fold, in bb.  Nothing, if the solution was right about the flop
    pub mixed: f64,
}

/// Whether the calls of a solution pay, by flops measured on its own ranges (`REFACTOR_PLAN` 6-11); all of `measured` belongs to one solution
pub fn calls(measured: &[Measured], eq: &EquityTables) -> Vec<Calls> {
    let sides: Vec<Vec<Side>> = measured.iter().map(sides).collect();
    let split = [2, 3].map(|players| split_by_flop(&sides, players));
    let plays = mean_parts();
    let mut ids: Vec<(&str, usize, f32)> = Vec::new();
    for m in measured.iter().filter(|m| m.flops > 0) {
        if let (Some((p, price)), false) = (m.at.call, ids.iter().any(|x| x.0 == m.id)) {
            ids.push((&m.id, p, price));
        }
    }
    ids.iter()
        .map(|&(id, p, price)| {
            let of: Vec<usize> = (0..measured.len()).filter(|&i| measured[i].id == id).collect();
            let first = &measured[of[0]];
            let (price, pot) = (price as f64, first.at.pot as f64);
            // per class: (how often it meets the others on a flop, what a call then gets more than a fold)
            let mut told: Vec<Vec<(f64, f64)>> = vec![Vec::new(); K];
            for &i in &of {
                let shares = on_any_flop(&measured[i], &sides[i], p, &split[first.at.seats.len() - 2], plays, eq);
                measured[i].hands[p].iter().zip(shares).for_each(|(h, share)| told[h.class].push((h.meets, share * pot - price)));
            }
            let (calls, folds) = (&first.ranges[p], &first.folds);
            let (mut loses, mut misses, mut mixed) = ([0.0; 2], [0.0; 2], [0.0; 2]);
            for c in 0..K {
                let (n, sum) = told[c].iter().fold((0.0, 0.0), |(n, s), (w, v)| (n + w, s + w * v));
                let both = calls[c].min(folds[c]) >= 0.05 * (calls[c] + folds[c]);
                for &(w, wins) in &told[c] {
                    let others = sum - w * wins;
                    loses = [loses[0] + calls[c] * w, loses[1] - if others < 0.0 { calls[c] * w * wins } else { 0.0 }];
                    misses = [misses[0] + folds[c] * w, misses[1] + if others > 0.0 { folds[c] * w * wins } else { 0.0 }];
                }
                if both && calls[c] > 0.0 {
                    mixed = [mixed[0] + (calls[c] + folds[c]) * n, mixed[1] + (calls[c] + folds[c]) * sum];
                }
            }
            let of_one = |x: [f64; 2]| if x[0] > 0.0 { x[1] / x[0] } else { 0.0 };
            let combos = [calls, folds].map(|r| (0..K).map(|c| r[c] * class_count(c) as f64).sum());
            Calls { id: id.to_string(), flops: of.iter().map(|&i| measured[i].flops).sum(), price, pot, combos, loses: of_one(loses), misses: of_one(misses), mixed: of_one(mixed) }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lines::at_the_flop;
    use crate::rng::Rng;

    /// equities that go with the order of the classes: enough for a fit, and quick
    fn tables() -> EquityTables {
        let strong = |c: usize| {
            let (hi, lo, suited, pair) = class_info(c);
            0.03 * (hi + lo) as f32 + 0.1 * pair as u8 as f32 + 0.03 * suited as u8 as f32
        };
        let eq = (0..K * K).map(|i| 0.5 + 0.5 * (strong(i / K) - strong(i % K)).tanh()).collect();
        EquityTables { eq, n: crate::equity::disjoint_counts(), samples: 0 }
    }

    /// what the measurements of the tests are made of, by player
    struct Truth {
        /// what a part and the equity are worth
        parts: Vec<[f64; F]>,
        /// what a class is worth beyond them
        class: Vec<Vec<f64>>,
        crowd: [f64; C],
        /// what the range of each player but the first gets more than its equity (the first one pays for it)
        more: Vec<f64>,
    }

    /// `flops` flops of a line, solved by a solver that knows the truth, with some noise
    fn measure(truth: &Truth, eq: &EquityTables, id: &str, line: &str, ranges: Vec<Vec<f64>>, round: u32, seed: u64) -> Measured {
        let at = at_the_flop(line, 6, 100.0, 0.0).unwrap();
        let players = ranges.len();
        assert_eq!(players, at.seats.len());
        let mut rng = Rng::new(seed);
        let usual = mean_parts();
        let lucky = |plays: &[f64; 17]| 0.2 * (plays[1] + plays[4] - plays[16]);
        let boards = crate::lines::sample_flops(12, seed);
        let mut hands: Vec<Vec<Hand>> = vec![Vec::new(); players];
        for (f, board) in boards.iter().enumerate() {
            for p in 0..players {
                for c in 0..K {
                    let live: Vec<_> = class_combos(c).into_iter().filter(|(a, b)| !board.contains(a) && !board.contains(b)).collect();
                    if live.is_empty() {
                        continue;
                    }
                    let mut plays = [0.0; 17];
                    live.iter().for_each(|&(a, b)| crate::lines::parts((a, b), board).iter().zip(&mut plays).for_each(|(&m, x)| *x += m as u8 as f64 / live.len() as f64));
                    let (mut meets, mut equity) = (live.len() as f64 / class_count(c) as f64, lucky(&plays) - lucky(&usual[c]));
                    for q in (0..players).filter(|&q| q != p) {
                        let against: Vec<f64> = (0..K).map(|b| ranges[q][b] * eq.n[c * K + b] as f64).collect();
                        meets *= against.iter().sum::<f64>();
                        equity += against.iter().enumerate().map(|(b, w)| w * eq.eq[c * K + b] as f64).sum::<f64>() / against.iter().sum::<f64>() / if players == 3 { 3.0 } else { 1.0 };
                    }
                    hands[p].push(Hand { flop: f, class: c, combos: ranges[p][c] * live.len() as f64, meets, counts: ranges[p][c].max(0.05), equity, more: 0.0, plays });
                }
            }
        }
        let folds = (0..K).map(|c| (0.5 - ranges[players - 1][c]).max(0.0)).collect();
        let mut m = Measured { id: id.into(), at, flops: 12, ranges, folds, hands, round };
        // `side` tells what the hands of the range take from each other: the shares follow from it, and add up to the pot on every flop
        let sides: Vec<Side> = (0..players).map(|p| side(&m, p)).collect();
        let of_others: Vec<Vec<f64>> = truth.more.iter().map(|x| (0..12).map(|_| x + 0.1 * (rng.unit() - 0.5)).collect()).collect();
        for p in 0..players {
            let raw: Vec<f64> = (0..m.hands[p].len()).map(|i| dot(&sides[p].x[i], &truth.parts[p]) + dot(&sides[p].z[i], &truth.crowd) + truth.class[p][m.hands[p][i].class] + 0.05 * (rng.unit() - 0.5)).collect();
            let mut sum = [[0.0; 2]; 12];
            for (h, v) in m.hands[p].iter().zip(&raw) {
                let w = m.ranges[p][h.class] * h.meets;
                sum[h.flop] = [sum[h.flop][0] + w, sum[h.flop][1] + w * v];
            }
            for (h, v) in m.hands[p].iter_mut().zip(&raw) {
                h.more = v - sum[h.flop][1] / sum[h.flop][0] + if p > 0 { of_others[p - 1][h.flop] } else { -of_others.iter().map(|x| x[h.flop]).sum::<f64>() };
            }
        }
        m
    }

    /// the classes that make at least this much of the order of the classes, and a few of the others
    fn range(from: f64, rng: &mut Rng) -> Vec<f64> {
        (0..K)
            .map(|c| {
                let (hi, lo, _, pair) = class_info(c);
                let strong = (hi + lo) as f64 + 6.0 * pair as u8 as f64;
                if strong >= from { 1.0 } else if strong >= from - 3.0 { rng.unit() } else { 0.0 }
            })
            .collect()
    }

    /// a measurement goes on after its last complete flop, be it one of two players or of three
    #[test]
    fn an_interrupted_measurement_goes_on() {
        let head = "# tree 0.5\nline\tflop\trole\tclass\tw\n";
        let flop = |id: &str, flop: &str, roles: &[&str]| roles.iter().flat_map(|r| (0..169).map(move |c| format!("{}\t{}\t{}\t{}\t1\n", id, flop, r, c))).collect::<String>();
        let (one, two, three) = (flop("srp", "As7d2c", &["OOP", "IP"]), flop("three", "As7d2c", &["OOP", "MID", "IP"]), flop("3bp", "Kd8s3c", &["OOP", "IP"]));
        let name = |id: &str, flop: &str| (id.to_string(), flop.to_string());
        let all = [head, &one, &two, &three].concat();
        assert_eq!(finished(&all, head), Some((all.clone(), vec![name("srp", "As7d2c"), name("three", "As7d2c"), name("3bp", "Kd8s3c")])));
        for cut in [1, 2, 100, three.len() - 1] {
            assert_eq!(finished(&all[..all.len() - cut], head), Some(([head, &one, &two].concat(), vec![name("srp", "As7d2c"), name("three", "As7d2c")])), "{} bytes missing", cut);
        }
        assert_eq!(finished(head, head), Some((head.to_string(), vec![])));
        assert_eq!(finished(&all, "# tree 0.33\n"), None, "another tree");
    }

    /// Measurements made of known values give the values back: what the hands of a range take from each other, what every class is worth, and how the
    /// pot is split, also for ranges that change between the rounds; with two players and with three
    #[test]
    fn known_values_come_back_from_their_measurements() {
        known_values_come_back(vec![0.06], &[("srp-btn-bb", "F-F-F-R2.5-F-C", &[8.0, 12.0]), ("srp-utg-bb", "R2.5-F-F-F-F-C", &[10.0, 16.0]), ("3bp-btn-bb", "F-F-F-R2.5-F-R11-C", &[17.0, 14.0])]);
        known_values_come_back(vec![-0.05, 0.11], &[("srp-btn-sb-bb", "F-F-F-R2.5-C-C", &[13.0, 8.0, 12.0]), ("srp-co-btn-bb", "F-F-R2.5-C-F-C", &[9.0, 14.0, 14.0]), ("srp-utg-sb-bb", "R2.5-F-F-F-C-C", &[14.0, 10.0, 16.0])]);
    }

    fn known_values_come_back(more: Vec<f64>, lines: &[(&str, &str, &[f64])]) {
        let eq = tables();
        let mut rng = Rng::new(5);
        let players = more.len() + 1;
        let parts: Vec<[f64; F]> = (0..players)
            .map(|p| {
                let mut side = [0.0; F];
                (side[0], side[1], side[4], side[7], side[10], side[16]) = (0.5, 0.6 + 0.2 * p as f64, 0.1, -0.05, 0.12, 0.3);
                side
            })
            .collect();
        let mut crowd = [0.0; C];
        (crowd[0], crowd[2], crowd[5], crowd[17]) = (0.03, 2.0, 0.4, 0.1);
        let class = (0..players).map(|_| (0..K).map(|_| 0.06 * (rng.unit() - 0.5)).collect()).collect();
        let truth = Truth { parts, class, crowd, more };
        let mut all = Vec::new();
        for &(id, line, from) in lines {
            for round in 1..=3u32 {
                // the ranges move: the first round is far from the last
                let off = (3 - round) as f64;
                let ranges = from.iter().enumerate().map(|(p, x)| range(x + if p == 0 { off } else { -off }, &mut rng)).collect();
                all.push(measure(&truth, &eq, id, line, ranges, round, round as u64 * 100 + from[0] as u64));
            }
        }
        let (table, found) = fit(&all, &eq, 0.7);
        assert_eq!(table.lines.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(), lines.iter().map(|l| l.0).collect::<Vec<_>>());
        assert!((table.own - 0.03).abs() < 0.004, "own {}", table.own);
        let same: Vec<f64> = alike(&table.alike).iter().map(|&x| x as f64).collect();
        let true_same: Vec<f64> = alike(&std::array::from_fn(|i| crowd[1 + i] as f32)).iter().map(|&x| x as f64).collect();
        let plays = mean_parts();
        let others = (players - 1) as f64;
        for (line, found) in table.lines.iter().zip(&found) {
            let m = all.iter().rev().find(|m| m.id == line.id).unwrap();
            let meet = meeting(&eq, &m.ranges);
            for p in 0..players {
                // what every class gets more than the mean of its range: from the table, and from the truth
                let (takes, truly) = (taken(&m.ranges[p], table.own as f64, &same, part(&m.at)), taken(&m.ranges[p], crowd[0], &true_same, part(&m.at)));
                let (off, size) = takes.iter().zip(&truly).fold((0f64, 0f64), |(off, size), (a, b)| (off.max((a - b).abs()), size.max(b.abs())));
                // (with three players they take less from each other, and it is harder to tell from the noise)
                assert!(off < if players == 3 { 0.4 } else { 0.15 } * size, "{} player {}: the hands take {:.4} from each other, off by {:.4}", line.id, p, size, off);
                let centred = |v: Vec<f64>| -> Vec<f64> { let of = mean(&v, &meet.mass[p]); v.iter().map(|v| v - of).collect() };
                let got = centred(line.bonus[p].iter().zip(taken(&m.ranges[p], table.own as f64, &same, part(&m.at))).map(|(b, u)| *b as f64 + u).collect());
                let want = centred((0..K).map(|c| dot(&plays[c][..16], &truth.parts[p][..16]) + truth.parts[p][16] * meet.equity[p][c] + truth.class[p][c] + taken(&m.ranges[p], crowd[0], &true_same, part(&m.at))[c]).collect());
                let off = (mean(&got.iter().zip(&want).map(|(g, w)| (g - w) * (g - w)).collect::<Vec<_>>(), &meet.mass[p])).sqrt();
                let size = mean(&want.iter().map(|w| w * w).collect::<Vec<_>>(), &meet.mass[p]).sqrt();
                assert!(off < 0.25 * size && off < 0.012, "{} player {}: off by {:.4}, the values differ by {:.4}", line.id, p, off, size);
            }
            // the table alone gives the same shares, by the solver's formula: the equity and what a hand is worth above it, less the mean of the others
            let worth: Vec<f64> = (0..players).map(|p| mean(&line.bonus[p].iter().zip(taken(&m.ranges[p], table.own as f64, &same, part(&m.at))).map(|(b, u)| *b as f64 + u).collect::<Vec<_>>(), &meet.mass[p])).collect();
            for p in 0..players {
                let by_table = found.equity[p] + worth[p] - (worth.iter().sum::<f64>() - worth[p]) / others;
                assert!((by_table - found.share[p]).abs() < 1e-4, "{} player {}: {} by the table, {} found", line.id, p, by_table, found.share[p]);
                let truly = if p > 0 { truth.more[p - 1] } else { -truth.more.iter().sum::<f64>() };
                assert!((found.share[p] - found.equity[p] - truly).abs() < 0.02, "{} player {}: {:.3} more than the equity instead of {}", line.id, p, found.share[p] - found.equity[p], truly);
            }
            assert_eq!(found.rounds.len(), 3);
        }
    }

    /// The flops tell which calls lose and what that costs, by hands they were not chosen by; what the solution gives up by folding is told in the same way
    #[test]
    fn the_flops_tell_which_calls_lose() {
        let eq = tables();
        let mut rng = Rng::new(9);
        // the button calls a 3-bet: 8.5 bb for a pot of 22.5 bb.  Every other hand is worth 0.12 of the pot less than its equity, the others as much more
        let class = vec![vec![0.0; K], (0..K).map(|c| if c % 2 == 0 { -0.12 } else { 0.12 }).collect::<Vec<f64>>()];
        let truth = Truth { parts: vec![[0.0; F]; 2], class, crowd: [0.0; C], more: vec![0.02] };
        let ranges = vec![range(16.0, &mut rng), range(10.0, &mut rng)];
        let rounds: Vec<Measured> = (0..8).map(|i| measure(&truth, &eq, "3bp-btn-bb", "F-F-F-R2.5-F-R11-C", ranges.clone(), 0, 40 + i)).collect();
        let m = &rounds[0];
        let meet = meeting(&eq, &m.ranges);
        let off = mean(&truth.class[1], &meet.mass[1]); // (`measure` brings the mean of the range to `more`)
        let wins: Vec<f64> = (0..K).map(|c| 22.5 * (meet.equity[1][c] + truth.class[1][c] - off + truth.more[0]) - 8.5).collect();
        let calling = &meet.mass[1];
        let folding: Vec<f64> = (0..K).map(|c| if m.ranges[1][c] > 0.0 { calling[c] / m.ranges[1][c] * m.folds[c] } else { 0.0 }).collect();
        let loses = mean(&wins.iter().map(|w| (-w).max(0.0)).collect::<Vec<_>>(), calling);
        let mixed: Vec<f64> = (0..K).map(|c| if m.ranges[1][c].min(m.folds[c]) >= 0.05 * (m.folds[c] + m.ranges[1][c]) { calling[c] + folding[c] } else { 0.0 }).collect();
        let found = calls(&rounds, &eq);
        assert_eq!((found.len(), found[0].id.as_str(), found[0].price, found[0].pot, found[0].flops), (1, "3bp-btn-bb", 8.5, 22.5, 96));
        assert!(loses > 0.4, "the test needs calls that lose: {}", loses);
        assert!((found[0].loses - loses).abs() < 0.1 * loses, "{} bb per call instead of {}", found[0].loses, loses);
        assert!((found[0].mixed - mean(&wins, &mixed)).abs() < 0.1, "{} instead of {}", found[0].mixed, mean(&wins, &mixed));
        assert!(found[0].misses > 0.0);
        // nobody calls at the end of these: a pot without a raise, and a call with somebody behind
        for line in ["F-F-F-F-C-X", "F-F-F-R2.5-C-F"] {
            assert!(calls(&[measure(&truth, &eq, "other", line, ranges.clone(), 0, 7)], &eq).is_empty(), "{}", line);
        }
    }

    /// the text of `measure_lines` is read by the names of its columns; the values of the range's hands are brought to what the solution gives them
    #[test]
    fn measured_flops_are_read() {
        let a = |kind: u8, to: f32, child: i32| crate::solution_io::PfAction { kind, to, child };
        let n = |actor: u8, actions: Vec<crate::solution_io::PfAction>| crate::solution_io::PfNode { actor, reach: 1.0, chunk: 0, actions };
        // heads-up: the button raises or folds, the big blind calls or folds; class 0 always goes on, class 1 half of the time, the others never
        let nodes = vec![n(0, vec![a(0, 0.0, -1), a(2, 2.5, 1)]), n(1, vec![a(0, 0.0, -1), a(1, 2.5, -1)])];
        let on = |c: usize| match c { 0 => 1.0, 1 => 0.5, _ => 0.0 };
        let data = || crate::solution_io::PfData { na: 2, weight: vec![1.0; K], freq: (0..2 * K).map(|i| if i < K { 1.0 - on(i) } else { on(i - K) }).collect(), ev: (0..2 * K).map(|i| if i == K + 2 { -0.2 } else { 0.0 }).collect() };
        let sol = PfSolution { nodes, data: vec![[(0, data()), (1, data())].into_iter().collect()] };
        let lines = vec![("srp".to_string(), at_the_flop("R2.5-C", 2, 100.0, 0.0).unwrap())];
        let none = "\t0".repeat(16);
        let head = format!("line\tflop\trole\tclass\tname\tcombos\tw\tshare\tequity\tall_w\tall_share\tall_equity\t{}", PARTS[..16].join("\t"));
        // the flops were solved with other ranges than the solution has: AA always, A Ks two times in five, A Qs never
        let row = |role: &str, class: usize, combos: f64, w: f64, share: f64, best: f64| format!("srp\tAs7d2c\t{}\t{}\tx\t{}\t{}\t{}\t0.5\t10\t{}\t0.5{}", role, class, combos, w, share, best, none);
        let text = [head.clone(), row("OOP", 0, 3.0, 10.0, 0.6, 0.62), row("OOP", 1, 1.2, 5.0, 0.5, 0.53), row("OOP", 2, 0.0, 0.0, 0.0, 0.4), row("IP", 0, 3.0, 10.0, 0.5, 0.5)].join("\n");
        let small = read(&text, &sol, &lines, 3).unwrap();
        let plan = read(&format!("# tree plan\n{}", text), &sol, &lines, 3).unwrap();
        let (m, exact) = (&small[0], &plan[0]);
        assert_eq!((small.len(), m.id.as_str(), m.flops, m.round, m.hands[0].len(), m.hands[1].len()), (1, "srp", 1, 3, 3, 1));
        assert!(m.ranges[0][..4].iter().zip([1.0, 0.4, 0.0, 0.0]).all(|(got, want)| (got - want).abs() < 1e-9), "{:?}", &m.ranges[0][..4]);
        assert_eq!(m.folds[..3], [0.0, 0.5, 1.0], "what the big blind does instead of the call");
        // the best answers are worth (10 x 0.02 + 5 x 0.03) / 15 more than the solution gives: off all of them
        let more: Vec<f64> = exact.hands[0].iter().map(|h| h.more).collect();
        for (got, want) in more.iter().zip([0.12 - 0.35 / 15.0, 0.03 - 0.35 / 15.0, -0.1 - 0.35 / 15.0]) {
            assert!((got - want).abs() < 1e-9, "{:?}", more);
        }
        // the pot is deep: with shares of about a half the small tree gives the player in position too much of it, and hardly anything to the
        // other one.  The plan's own tree is not corrected
        let off: Vec<f64> = (0..2).map(|p| m.hands[p][0].more - exact.hands[p][0].more).collect();
        assert!(off[1] < -0.01 && off[0].abs() < 0.003 && exact.hands[1][0].more == 0.0, "{:?}", off);
        // class 2 is never played: it loses 0.2 bb by it, one twenty-fifth of the pot of 5 bb
        let counts: Vec<f64> = exact.hands[0].iter().map(|h| h.counts).collect();
        assert!((counts[0] - 1.0).abs() < 1e-6 && (counts[1] - 1.0).abs() < 1e-6 && (counts[2] - (-1f64).exp()).abs() < 1e-3, "{:?}", counts);
        assert_eq!(exact.hands[0][0].plays[16], 1.0, "none of the ten hands: nothing");
        assert!(read(&text, &sol, &[], 3).is_err(), "a line nobody named");
        assert!(read(&text.replace("\tequity\tall_w", "\tequity\tall"), &sol, &lines, 3).is_err(), "a missing column");
        assert!(read(&text.replace("\t0.62\t", "\tx\t"), &sol, &lines, 3).is_err(), "no number");
    }

    /// the bet sizes that the small tree does not have are worth the more, the deeper the pot is
    #[test]
    fn the_missing_bet_sizes_count_with_the_depth() {
        let a = |kind: u8, to: f32, child: i32| crate::solution_io::PfAction { kind, to, child };
        let n = |actor: u8, actions: Vec<crate::solution_io::PfAction>| crate::solution_io::PfNode { actor, reach: 1.0, chunk: 0, actions };
        // the button raises, the big blind calls: both go on with every hand
        let nodes = vec![n(0, vec![a(0, 0.0, -1), a(2, 2.5, 1)]), n(1, vec![a(0, 0.0, -1), a(1, 2.5, -1)])];
        let data = || crate::solution_io::PfData { na: 2, weight: vec![1.0; K], freq: (0..2 * K).map(|i| (i / K) as f32).collect(), ev: vec![0.0; 2 * K] };
        let sol = PfSolution { nodes, data: vec![(0..2).map(|i| (i, data())).collect()] };
        // a hand that gets nothing and one that gets one and a half pots, out of position and in it
        let row = |role: &str, c: usize, share: f64| format!("srp\tAs7d2c\t{}\t{}\tx\t3\t1\t{}\t0.5\t1\t{}\t0.5{}\n", role, c, share, share, "\t0".repeat(16));
        let rows: String = ["OOP", "IP"].iter().flat_map(|role| [(0, 0.0), (1, 1.5)].map(|(c, share)| row(role, c, share))).collect();
        let text = format!("line\tflop\trole\tclass\tname\tcombos\tw\tshare\tequity\tall_w\tall_share\tall_equity\t{}\n{}", PARTS[..16].join("\t"), rows);
        // (what the two get more than was measured)
        let more = |stack: f32, p: usize| -> [f64; 2] {
            let lines = vec![("srp".to_string(), at_the_flop("R2.5-C", 2, stack, 0.0).unwrap())];
            let m = read(&text, &sol, &lines, 0).unwrap().remove(0);
            [m.hands[p][0].more + 0.5, m.hands[p][1].more + 0.5 - 1.5]
        };
        for p in 0..2 {
            assert!(more(20.0, p).iter().all(|x| x.abs() < 1e-9), "3.5 pots behind, as after a 3-bet: nothing is missing {:?}", more(20.0, p));
            let strong: Vec<f64> = [20.0, 34.0, 40.0, 60.0, 80.0, 100.0].iter().map(|&s| more(s, p)[1]).collect();
            assert!(strong.windows(2).all(|w| w[1] > w[0]), "the more behind, the more a strong hand gets: {:?}", strong);
            assert!(more(100.0, p)[1] > 0.03 && more(40.0, p)[1] < 0.5 * more(100.0, p)[1], "at 40 bb less than half of it: {:?}", strong);
            assert_eq!(more(100.0, p), more(200.0, p), "deeper pots than were compared are taken like the deepest of them");
            assert!(more(40.0, p)[0] < 0.0, "a hand that gets nothing bluffs less well");
        }
    }

    /// three players are solved on so few turn and river cards that weak hands and weak ranges know too well what can come
    #[test]
    fn a_small_sample_of_cards_is_corrected() {
        let a = |kind: u8, to: f32, child: i32| crate::solution_io::PfAction { kind, to, child };
        let n = |actor: u8, actions: Vec<crate::solution_io::PfAction>| crate::solution_io::PfNode { actor, reach: 1.0, chunk: 0, actions };
        // the button raises, both blinds call: everybody goes on with every hand
        let nodes = vec![n(0, vec![a(0, 0.0, -1), a(2, 2.5, 1)]), n(1, vec![a(0, 0.0, -1), a(1, 2.5, 2)]), n(2, vec![a(0, 0.0, -1), a(1, 2.5, -1)])];
        let data = || crate::solution_io::PfData { na: 2, weight: vec![1.0; K], freq: (0..2 * K).map(|i| (i / K) as f32).collect(), ev: vec![0.0; 2 * K] };
        let sol = PfSolution { nodes, data: vec![(0..3).map(|i| (i, data())).collect()] };
        let lines = vec![("trio".to_string(), at_the_flop("R2.5-C-C", 3, 100.0, 0.0).unwrap())];
        // every player has a weak hand (class 0), a middling one (1) and a strong one (2); the three get 16%, 30% and 54% of the pot
        let shares = [[0.0, 0.1, 0.38], [0.05, 0.25, 0.6], [0.1, 0.32, 1.2]];
        let row = |p: usize, c: usize| format!("trio\tAs7d2c\t{}\t{}\tx\t3\t1\t{}\t0.3\t1\t{}\t0.3{}", ["OOP", "MID", "IP"][p], c, shares[p][c], shares[p][c], "\t0".repeat(16));
        let rows: Vec<String> = (0..3).flat_map(|p| (0..3).map(move |c| (p, c))).map(|(p, c)| row(p, c)).collect();
        let head = |tree: &str| format!("# tree {}\nline\tflop\trole\tclass\tname\tcombos\tw\tshare\tequity\tall_w\tall_share\tall_equity\t{}", tree, PARTS[..16].join("\t"));
        // (what each hand of each player gets more than was measured)
        let more = |tree: &str| -> Vec<Vec<f64>> {
            let m = read(&format!("{}\n{}\n", head(tree), rows.join("\n")), &sol, &lines, 0).unwrap().remove(0);
            m.hands.iter().zip(&shares).map(|(hands, s)| hands.iter().map(|h| h.more + 0.3 - s[h.class]).collect()).collect()
        };
        let got = more("0.5/0.75/0.75, three players 8x6x45");
        assert!(got[2][2] > 0.02, "a strong hand gets more than was measured: {:?}", got);
        assert!(got.iter().zip(&shares).all(|(x, s)| (0..3).all(|c| s[c] > 0.5 || x[c] < -0.02)), "weak hands get less: {:?}", got);
        assert!(got[2][0] - got[0][1] > 0.03, "the same share is worth more in the strong range (54%) than in the weak one (16%): {:?}", got);
        // a larger sample is taken as it is
        assert!(more("0.5/0.75/0.75, three players 24x16x45").iter().flatten().all(|x| x.abs() < 1e-9));
    }

    #[test]
    fn the_last_round_of_every_table_is_as_new() {
        let at = |stack| Table { seats: 6, stack, ante: 0.0 };
        assert_eq!(count_rounds(&[at(100.0), at(100.0), at(40.0), at(100.0), at(40.0), at(20.0)]), [0, 1, 1, 2, 2, 2]);
        assert_eq!(count_rounds(&[]), []);
    }
}
