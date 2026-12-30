//! The table of lines for `gen_preflop --lines` from measured flops (REFACTOR_PLAN 6-11, docs/07 §2; `fit.rs`).
//!
//!   fit_lines --round out/pre/r1=out/lines/r1-deep.tsv,out/lines/r1-shallow.tsv --round out/pre/r2=... --out table.tsv
//!             [--lines data/lines-6max.tsv] [--seats 6 --stack 100 --ante 0] [--keep 0.7]
//!
//! A round is a pre-flop solution (raw, `gen_preflop --out`) and the outputs of `measure_lines` on its ranges; the last one counts most.
//! Of every round it says whether the calls of its solution pay: its flops are new to the table that the solution was made with.
use tessera_solver::{equity, fit, lines, solution_io};

fn arg<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let file = |path: &str| std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {}", path, e));
    let list = lines::read_lines(&file(&arg(&args, "--lines", "data/lines-6max.tsv".to_string())), arg(&args, "--seats", 6), arg(&args, "--stack", 100.0), arg(&args, "--ante", 0.0)).unwrap();
    let eq = equity::load("cache/equity-60000-20260101.bin").expect("run gen_preflop once: it writes the equity table");
    let keep: f64 = arg(&args, "--keep", 0.7);
    let mut measured = Vec::new();
    println!("{:<14} {:>6} {:>6} {:>6} {:>9} {:>9} {:>11} {:>11} {:>11}", "calls", "flops", "price", "pot", "call", "fold", "calls lose", "folds miss", "mixed hands");
    let rounds: Vec<&String> = args.iter().enumerate().filter(|(i, _)| *i > 0 && args[i - 1] == "--round").map(|(_, a)| a).collect();
    for (n, round) in rounds.iter().enumerate() {
        let (pre, files) = round.split_once('=').expect("--round SOLUTION=FILE[,FILE]");
        let sol = solution_io::load(pre).unwrap_or_else(|e| panic!("{}: {}", pre, e));
        let from = measured.len();
        for path in files.split(',') {
            measured.extend(fit::read(&file(path), &sol, &list, n as u32).unwrap_or_else(|e| panic!("{}: {}", path, e)));
        }
        println!("{} (round {}; combos, then bb per hand)", pre, n);
        for c in fit::calls(&measured[from..], &eq) {
            println!("{:<14} {:>6} {:>6.1} {:>6.1} {:>9.1} {:>9.1} {:>11.2} {:>11.2} {:>+11.2}", c.id, c.flops, c.price, c.pot, c.combos[0], c.combos[1], c.loses, c.misses, c.mixed);
        }
    }
    let (mut table, found) = fit::fit(&measured, &eq, keep);
    println!("own {:.4}, alike {}", table.own, lines::PARTS.iter().zip(table.alike).filter(|(_, w)| *w > 0.0).map(|(p, w)| format!("{} {:.2}", p, w)).collect::<Vec<_>>().join(", "));
    println!("{:<14} {:>6} {:>8} {:>8}   {:<13} {:<13} the share in position by round", "line", "flops", "equity", "share", "noise", "classes");
    for f in &found {
        let rounds: Vec<String> = f.rounds.iter().map(|(r, d)| format!("{}: {:+.3}", r, d)).collect();
        println!("{:<14} {:>6.1} {:>8.3} {:>8.3}   {:.2} / {:.2}   {:.3} / {:.3} {}", f.id, f.flops, f.equity, f.share, f.noise[0], f.noise[1], f.classes[0], f.classes[1], rounds.join("  "));
    }
    let out: String = arg(&args, "--out", String::new());
    if !out.is_empty() {
        table.note = arg(&args, "--note", String::new());
        std::fs::write(&out, table.to_text()).unwrap_or_else(|e| panic!("{}: {}", out, e));
    }
}
