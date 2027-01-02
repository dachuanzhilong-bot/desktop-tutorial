//! The table of lines for `gen_preflop --lines` from measured flops (REFACTOR_PLAN 6-11, docs/07 §2; `fit.rs`).
//!
//!   fit_lines --round out/pre/r1=out/lines/r1-deep.tsv,out/lines/r1-shallow.tsv --round out/pre/r2=... --out table.tsv [--keep 0.7]
//!
//! A round is a pre-flop solution (raw, `gen_preflop --out`) and the outputs of `measure_lines` on its ranges; the last one of every table (seats,
//! stack, ante) counts most.  What the hands of a range take from each other is common to all tables.
//! Of every round it says whether the calls of its solution pay: its flops are new to the table that the solution was made with.
use tessera_solver::{equity, fit, lines, solution_io};

fn arg<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let file = |path: &str| std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {}", path, e));
    let eq = equity::load("cache/equity-60000-20260101.bin").expect("run gen_preflop once: it writes the equity table");
    let keep: f64 = arg(&args, "--keep", 0.7);
    let mut measured = Vec::new();
    println!("{:<18} {:>6} {:>6} {:>6} {:>9} {:>9} {:>11} {:>11} {:>11}", "calls", "flops", "price", "pot", "call", "fold", "calls lose", "folds miss", "mixed hands");
    let rounds: Vec<(&str, &str)> = args.iter().enumerate().filter(|(i, _)| *i > 0 && args[i - 1] == "--round").map(|(_, a)| a.split_once('=').expect("--round SOLUTION=FILE[,FILE]")).collect();
    let tables: Vec<lines::Table> = rounds.iter().map(|(pre, _)| solution_io::table(pre).unwrap_or_else(|e| panic!("{}: {}", pre, e))).collect();
    for ((&(pre, files), table), n) in rounds.iter().zip(&tables).zip(fit::count_rounds(&tables)) {
        let list = lines::read_lines(&file(&table.list()), table).unwrap_or_else(|e| panic!("{}: {}", table.list(), e));
        let sol = solution_io::load(pre).unwrap_or_else(|e| panic!("{}: {}", pre, e));
        let from = measured.len();
        for path in files.split(',') {
            measured.extend(fit::read(&file(path), &sol, &list, n).unwrap_or_else(|e| panic!("{}: {}", path, e)));
        }
        measured[from..].iter_mut().for_each(|m| m.id = table.name(&m.id));
        println!("{} (round {}; combos, then bb per hand)", pre, n);
        for c in fit::calls(&measured[from..], &eq) {
            println!("{:<18} {:>6} {:>6.1} {:>6.1} {:>9.1} {:>9.1} {:>11.2} {:>11.2} {:>+11.2}", c.id, c.flops, c.price, c.pot, c.combos[0], c.combos[1], c.loses, c.misses, c.mixed);
        }
    }
    let (mut table, found) = fit::fit(&measured, &eq, keep);
    println!("own {:.4}, alike {}", table.own, lines::PARTS.iter().zip(table.alike).filter(|(_, w)| *w > 0.0).map(|(p, w)| format!("{} {:.2}", p, w)).collect::<Vec<_>>().join(", "));
    let by_player = |x: &[f64], digits: usize| x.iter().map(|x| format!("{:.*}", digits, x)).collect::<Vec<_>>().join(" / ");
    println!("{:<18} {:>6} {:>21} {:>21} {:>18} {:>21} the share of the last by round", "line (by player)", "flops", "equity", "share", "noise", "classes");
    for f in &found {
        let rounds: Vec<String> = f.rounds.iter().map(|(r, d)| format!("{}: {:+.3}", r, d)).collect();
        println!("{:<18} {:>6.1} {:>21} {:>21} {:>18} {:>21} {}", f.id, f.flops, by_player(&f.equity, 3), by_player(&f.share, 3), by_player(&f.noise, 2), by_player(&f.classes, 3), rounds.join("  "));
    }
    let out: String = arg(&args, "--out", String::new());
    if !out.is_empty() {
        table.note = arg(&args, "--note", String::new());
        std::fs::write(&out, table.to_text()).unwrap_or_else(|e| panic!("{}: {}", out, e));
    }
}
