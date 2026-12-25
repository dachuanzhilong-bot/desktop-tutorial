//! Puts the equities over every run-out at the flop's decision nodes of solved flops (REFACTOR_PLAN 6-2).
//!
//!   flop_equity <gen_postflop's output directory> [--check]
//!
//! Until 2026-12-24 the solver took them from 80 sampled run-outs, which is 3 to 4 points off (up to 17). The strategies and
//! EVs do not depend on them. This reads every `<scenario>/<n>.bin` (`TSP1` v3), computes them from the ranges and
//! frequencies in the file (`measure::flop_equities`), and replaces those bytes, and `eqOop` / `eqIp` in `index.json`.
//! A file that has them already is left as it is. `--check` writes nothing.
//! The data-pack workflow runs it on a PC's raw output before packing.
use std::path::{Path, PathBuf};
use tessera_solver::measure::{flop_equities, parse_tsp1};

/// `index.json` with the range equities of one flop (`"<scenario>/<n>":{"eqOop":x,"eqIp":y,`) replaced
fn with_range_equities(index: &str, flop: &str, range: [f32; 2]) -> Option<String> {
    let entry = format!("\"{}\":{{\"eqOop\":", flop);
    let from = index.find(&entry)? + entry.len();
    let to = from + index[from..].find(",\"exploit\"")?;
    Some(format!("{}{:.4},\"eqIp\":{:.4}{}", &index[..from], range[0], range[1], &index[to..]))
}

fn sorted(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{}: {}", dir.display(), e)).map(|e| e.unwrap().path()).collect();
    v.sort();
    v
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let check = args.iter().any(|a| a == "--check");
    let Some(dir) = args.iter().find(|a| !a.starts_with("--")).map(PathBuf::from) else {
        eprintln!("usage: flop_equity <gen_postflop's output directory> [--check]");
        std::process::exit(2);
    };
    let index_file = dir.join("index.json");
    let mut index = std::fs::read_to_string(&index_file).expect("index.json");
    let (mut files, mut replaced) = (0, 0);
    for scenario in sorted(&dir).into_iter().filter(|p| p.is_dir()) {
        let name = scenario.file_name().unwrap().to_string_lossy().into_owned();
        // the difference to what the files held: hands, sum of squares, largest (points)
        let (mut hands, mut squares, mut most) = (0u64, 0f64, 0f64);
        for file in sorted(&scenario).into_iter().filter(|p| p.extension().is_some_and(|e| e == "bin")) {
            files += 1;
            let flop = format!("{}/{}", name, file.file_stem().unwrap().to_string_lossy());
            let mut bytes = std::fs::read(&file).expect("read");
            let f = parse_tsp1(&bytes).unwrap_or_else(|e| panic!("{}: {}", flop, e));
            let exact = flop_equities(&f).unwrap_or_else(|e| panic!("{}: {}", flop, e));
            // the starting ranges are in the file as they were solved: there it is off by a rounding step at most
            if exact.nodes[0].1.iter().zip(&f.nodes[0].eq).all(|(&a, &b)| a.abs_diff(b) <= 1) {
                continue;
            }
            replaced += 1;
            for (i, eq) in &exact.nodes {
                let n = &f.nodes[*i];
                for (&a, &b) in eq.iter().zip(&n.eq) {
                    let points = a.abs_diff(b) as f64 / 2.55;
                    hands += 1;
                    squares += points * points;
                    most = most.max(points);
                }
                bytes[n.eq_at..n.eq_at + eq.len()].copy_from_slice(eq);
            }
            index = with_range_equities(&index, &flop, exact.range).unwrap_or_else(|| panic!("{} is not in index.json", flop));
            if !check {
                std::fs::write(&file, &bytes).expect("write");
            }
        }
        if hands > 0 {
            println!("{:<16} {:>7} equities replaced: {:.2} points off (root mean square), {:.1} at most", name, hands, (squares / hands as f64).sqrt(), most);
        }
    }
    if replaced > 0 && !check {
        std::fs::write(&index_file, &index).expect("write index.json");
    }
    println!("{} of {} files {}", replaced, files, if check { "need it (nothing written)" } else { "replaced" });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_range_equities_of_one_flop_are_replaced() {
        let index = r#"{"stats":{"a-b/1":{"eqOop":0.1000,"eqIp":0.9000,"exploit":0.263},"a-b/11":{"eqOop":0.3906,"eqIp":0.6082,"exploit":0.263,"oop":[1]}}}"#;
        let got = with_range_equities(index, "a-b/11", [0.41237, 0.58]).unwrap();
        assert_eq!(got, r#"{"stats":{"a-b/1":{"eqOop":0.1000,"eqIp":0.9000,"exploit":0.263},"a-b/11":{"eqOop":0.4124,"eqIp":0.5800,"exploit":0.263,"oop":[1]}}}"#);
        assert!(with_range_equities(index, "b/11", [0.5; 2]).is_none(), "another scenario");
    }
}
