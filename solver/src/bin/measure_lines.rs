//! What a flop is worth to every hand class on given pre-flop lines (REFACTOR_PLAN 6-11): solves a sample of flops on
//! every turn and river card with a small set of bet sizes and writes, per line, flop, player and hand class, the share of
//! the pot the class gets and its equity.
//!
//!   measure_lines --pre out/pre/cash6max-100bb --flops 12 --seed 1 --out values.tsv
//!                 [--lines data/lines-6max.tsv] [--pots deep|shallow] [--only LINE[,LINE]] [--min-played 0.0008]
//!                 [--bets 0.5/0.75/0.75] [--target 5] [--check-every 15] [--threads 1] [--solve-threads 4] [--boards As7d2c,Kd8s3c]
//! (three times `--flops` for the biggest pots, with less than twice the pot behind: they take seconds, and 1% of them is half a big blind)
//!   measure_lines --from-tsp1 DIR --only ID[,ID] --out values.tsv      (the same table from flops that `gen_postflop` solved)
//!
//! `fit_lines` makes the table for `gen_preflop --lines` from it; `scripts/pre-loop.sh` runs the three in turn.
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;
use tessera_solver::allcards::{checked_exploitability, run_until, Looks};
use tessera_solver::cards::{card_name, class_name, class_of};
use tessera_solver::lines::{parts, read_lines, sample_flops, PARTS};
use tessera_solver::postflop::*;
use tessera_solver::scenarios::{expand, range_to_measure};
use tessera_solver::solution_io;

fn arg<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// `--from-tsp1 DIR --only a,b`: the same table from solved flop files (`gen_postflop`), for the hands of their ranges
fn from_files(dir: &str, only: &str, out: &str) {
    let mut text = format!("# tree plan\nline\tflop\trole\tclass\tname\tcombos\tw\tshare\tequity\tall_w\tall_share\tall_equity\t{}\n", PARTS.join("\t"));
    for id in only.split(',') {
        for n in 0.. {
            let Ok(bytes) = std::fs::read(format!("{}/{}/{}.bin", dir, id, n)) else { break };
            let f = tessera_solver::measure::parse_tsp1(&bytes).unwrap();
            let v = tessera_solver::eqr::flop_values(&f).unwrap();
            let name: String = v.board.iter().map(|&c| card_name(c)).collect();
            for p in 0..2 {
                let other = tessera_solver::eqr::compat_mass(&v.hands[1 - p].w);
                let hands = &v.hands[p];
                let mut acc = vec![[0f64; 22]; 169];
                for h in 0..NC {
                    if hands.w[h] <= 0.0 {
                        continue;
                    }
                    let (a, b) = ct().cards[h];
                    let x = &mut acc[class_of(a, b)];
                    let w = (hands.w[h] * other[h]) as f64;
                    x[0] += hands.w[h] as f64;
                    x[1] += w;
                    x[2] += w * hands.s[h] as f64;
                    x[3] += w * hands.e[h] as f64;
                    parts((a, b), &v.board).iter().enumerate().for_each(|(i, &k)| x[4 + i] += w * k as u8 as f64);
                    x[21] += other[h] as f64;
                }
                for (c, x) in acc.iter().enumerate().filter(|(_, x)| x[1] > 0.0) {
                    let (s, e) = (x[2] / x[1], x[3] / x[1]);
                    let m = (0..17).map(|i| format!("{:.4}", x[4 + i] / x[1])).collect::<Vec<_>>().join("\t");
                    text.push_str(&format!("{}\t{}\t{}\t{}\t{}\t{:.4}\t{:.4}\t{:.5}\t{:.5}\t{:.4}\t{:.5}\t{:.5}\t{}\n", id, name, if p == 0 { "OOP" } else { "IP" }, c, class_name(c), x[0], x[1], s, e, x[21], s, e, m));
                }
            }
        }
    }
    std::fs::write(out, text).unwrap();
}

struct Line {
    id: String,
    ranges: [Vec<f32>; 2],
    pot: f32,
    stack: f32,
}

fn main() {
    #[cfg(target_arch = "x86_64")]
    #[allow(deprecated)]
    unsafe {
        use std::arch::x86_64::{_mm_getcsr, _mm_setcsr};
        _mm_setcsr(_mm_getcsr() | 0x8040);
    }
    let args: Vec<String> = std::env::args().collect();
    let files: String = arg(&args, "--from-tsp1", String::new());
    if !files.is_empty() {
        return from_files(&files, &arg(&args, "--only", String::new()), &arg(&args, "--out", String::new()));
    }
    let pre: String = arg(&args, "--pre", "out/pre/cash6max-100bb".into());
    let sol = solution_io::load(&pre).unwrap_or_else(|e| panic!("{}: {}", pre, e));
    let only: String = arg(&args, "--only", String::new());
    let table = solution_io::table(&pre).unwrap_or_else(|e| panic!("{}: {}", pre, e));
    let list: String = arg(&args, "--lines", table.list());
    let text = std::fs::read_to_string(&list).unwrap_or_else(|e| panic!("{}: {}", list, e));
    let min_played: f32 = arg(&args, "--min-played", 0.0);
    let mut lines = Vec::new();
    for (id, at) in read_lines(&text, &table).unwrap_or_else(|e| panic!("{}: {}", list, e)) {
        let deep = at.stack / at.pot > 10.0;
        if !only.is_empty() && !only.split(',').any(|x| x == id) || match arg(&args, "--pots", String::new()).as_str() { "deep" => !deep, "shallow" => deep, _ => false } {
            continue;
        }
        let [Some(oop), Some(ip)] = at.keys.each_ref().map(|k| range_to_measure(&sol, k)) else {
            eprintln!("{}: the solution does not have this line (skipped)", id);
            continue;
        };
        // everybody's actions end with that of the player who acted last
        let played = at.keys.iter().max_by_key(|k| k.len()).and_then(|k| sol.played(k)).unwrap_or(0.0);
        if played < min_played {
            eprintln!("{}: played in {:.2}% of the hands (skipped)", id, 100.0 * played);
            continue;
        }
        let ranges = [expand(&oop), expand(&ip)];
        let n = ranges.each_ref().map(|r| r.iter().sum::<f32>());
        eprintln!("{:<16} OOP {:6.1} combos ({:4.1}%)  IP {:6.1} combos ({:4.1}%)  pot {} stack {}", id, n[0], n[0] / 13.26, n[1], n[1] / 13.26, at.pot, at.stack);
        if n[0] < 4.0 || n[1] < 4.0 {
            eprintln!("{}: hardly a hand (skipped)", id);
            continue;
        }
        lines.push(Line { id, ranges, pot: at.pot, stack: at.stack });
    }
    let boards: String = arg(&args, "--boards", String::new());
    let sample = |n: usize| -> Vec<(String, Vec<u8>)> {
        if boards.is_empty() {
            sample_flops(n, arg(&args, "--seed", 1)).iter().map(|f| (f.iter().rev().map(|&c| card_name(c)).collect(), f.iter().rev().copied().collect())).collect()
        } else {
            // given ones, to compare with other solutions of them
            let card = |name: &str| (0..52u8).find(|&c| card_name(c) == name).unwrap_or_else(|| panic!("--boards: no card {}", name));
            boards.split(',').map(|b| (b.to_string(), (0..3).map(|i| card(&b[2 * i..2 * i + 2])).collect())).collect()
        }
    };
    let n: usize = arg(&args, "--flops", 12);
    let flops = [sample(n), sample(3 * n)];
    let bets_arg: String = arg(&args, "--bets", "0.5/0.75/0.75".into());
    let bets: [Vec<f32>; 3] = match size_set(&bets_arg) {
        Some((b, _)) => b,
        None => {
            let v: Vec<Vec<f32>> = bets_arg.split('/').map(|s| s.split(',').map(|x| x.parse().unwrap()).collect()).collect();
            v.try_into().expect("--bets flop/turn/river")
        }
    };
    let target: f32 = arg(&args, "--target", 5.0);
    let every: u32 = arg(&args, "--check-every", 15);
    let max_iters: u32 = arg(&args, "--max-iters", 2000);
    let threads: usize = arg(&args, "--threads", 1);
    let solve_threads: usize = arg(&args, "--solve-threads", 4);
    let out: String = arg(&args, "--out", String::new());
    let mut file = std::fs::File::create(&out).unwrap_or_else(|e| panic!("{}: {}", out, e));
    writeln!(file, "# tree {}\nline\tflop\trole\tclass\tname\tcombos\tw\tshare\tequity\tall_w\tall_share\tall_equity\t{}", bets_arg, PARTS.join("\t")).unwrap();
    let file = Mutex::new(file);
    let tasks: Vec<(&Line, &(String, Vec<u8>))> = lines.iter().flat_map(|l| flops[(l.stack < 2.0 * l.pot) as usize].iter().map(move |f| (l, f))).collect();
    let next = AtomicUsize::new(0);
    let t0 = Instant::now();
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(&(l, (name, board))) = tasks.get(i) else { break };
                let t = Instant::now();
                let cfg = Config { pot: l.pot, stack: l.stack, bets: bets.clone(), turn_cards: 49, river_cards: 48, flop_runouts: 1176, seed: 11, ..Config::default() };
                let tree = build_tree(&cfg, board);
                let opts = SolverOptions { threads: solve_threads, update: Update::AltDcfrB05, half_from: 2, fold_suits: true, no_average_from: 3, avg_on_demand_from: 2, ..Default::default() };
                let mut solver = Solver::with_options(&tree, &l.ranges, opts);
                let pot = l.pot;
                let mut g1 = |s: &mut Solver| -> f32 {
                    s.finalize_avg();
                    100.0 * checked_exploitability(s) / pot
                };
                let info = run_until(&mut solver, &Looks { reset_at: 0, check_every: every, max_iters, target }, None, 0, &mut g1, &mut |_| {}).expect("no checkpoints");
                let (iters, value) = info.history.last().copied().unwrap_or((0, f32::NAN));
                solver.finalize_avg();
                let avg = solver.values_of_the_ranges();
                let mut text = String::new();
                for p in 0..2 {
                    let [best, mass, eq] = solver.values_of_every_hand(p);
                    // per class: combos in the range, and the sums of W, W s, W e in the range and over every combo
                    let mut acc = vec![[0f64; 24]; 169];
                    for h in 0..NC {
                        if blocked(mask_of(board), h) {
                            continue;
                        }
                        let (a, b) = ct().cards[h];
                        let x = &mut acc[class_of(a, b)];
                        let (r, m) = (l.ranges[p][h] as f64, mass[h] as f64);
                        x[0] += r;
                        x[1] += r * m;
                        x[2] += r * m * avg[p][h] as f64 / pot as f64;
                        x[3] += r * m * eq[h] as f64;
                        x[4] += m;
                        x[5] += m * best[h] as f64 / pot as f64;
                        x[6] += m * eq[h] as f64;
                        parts((a, b), board).iter().enumerate().for_each(|(i, &k)| x[7 + i] += m * k as u8 as f64);
                    }
                    for (c, x) in acc.iter().enumerate() {
                        let of = |s: f64, w: f64| if w > 0.0 { s / w } else { 0.0 };
                        text.push_str(&format!(
                            "{}\t{}\t{}\t{}\t{}\t{:.4}\t{:.4}\t{:.5}\t{:.5}\t{:.4}\t{:.5}\t{:.5}\t{}\n",
                            l.id, name, if p == 0 { "OOP" } else { "IP" }, c, class_name(c), x[0], x[1], of(x[2], x[1]), of(x[3], x[1]), x[4], of(x[5], x[4]), of(x[6], x[4]), (0..17).map(|i| format!("{:.4}", of(x[7 + i], x[4]))).collect::<Vec<_>>().join("\t")
                        ));
                    }
                }
                let mut f = file.lock().unwrap();
                f.write_all(text.as_bytes()).unwrap();
                f.flush().unwrap();
                eprintln!("[{:6.1}s] {:<16} {:<7} {:>4} iterations, G1 {:.3}%, {:.2} GB, {:.1}s", t0.elapsed().as_secs_f32(), l.id, name, iters, value, solver.strategy_bytes() as f64 / 1e9, t.elapsed().as_secs_f32());
            });
        }
    });
}
