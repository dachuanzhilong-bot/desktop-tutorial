//! Does a set of bet sizes change the equilibrium (REFACTOR_PLAN 3-4)?  Solves one flop of a scenario from the flop, once
//! per set of bet sizes (`postflop::size_set`: current / plan / two), on the same tree otherwise (the same turn and
//! river cards: the same seed), and writes each player's equilibrium value (the share of the pot, % of the pot) with the
//! exploitability it was measured at.  The two values sum to the pot, so the change of the IP value from one set to
//! another is the value the sizes moved (`docs/15` §2-5 measured it on turn trees, whose ranges the flop has not narrowed).
//!
//!   cargo run --release --bin size_ev -- --pre out/pre/cash6max-100bb [--scenario srp-btn-bb] [--flop "As 7d 2c"]
//!       [--sizes current,plan] [--turn-cards 49 --river-cards 8 --flop-runouts 1176] [--seed 11]
//!       [--update alt-dcfr] [--iters 2000 --every 250 --target 0.1] [--threads 4] [--out out/size-ev.jsonl]
//!
//! Every street keeps its average (the river's made on demand, as `measure_exploit --river-average`), so the values are
//! those of the average strategies everywhere.  A look (every `--every` iterations and at the end) measures the values
//! and the exploitability (% of the pot); `--target` stops a set at the first look at or below it.  A set whose line
//! (same scenario, flop, sizes, tree, seed, update and iterations) is already in `--out` is skipped, so the command can
//! be run again after a stop.  Memory: regrets + strategy sums of the whole tree (printed before the solve).
//! `--half` keeps the river's in 16 bits (`SolverOptions::half_from` 2, REFACTOR_PLAN 4-4; `"rows":"16"` in the line).
use std::io::Write;
use std::time::Instant;
use tessera_solver::allcards::{peak_rss_bytes, upstream_of};
use tessera_solver::postflop::*;
use tessera_solver::solution_io;

/// a preflop line of one player: the path and the action kinds of the range
type Line = (&'static str, &'static [u8]);

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

fn num<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    arg(args, name).map(|x| x.parse().unwrap_or_else(|_| panic!("{} {}: not a number", name, x))).unwrap_or(default)
}

fn card(s: &str) -> u8 {
    let b = s.as_bytes();
    let r = b"23456789TJQKA".iter().position(|&x| x == b[0]).expect("rank") as u8;
    let su = b"cdhs".iter().position(|&x| x == b[1]).expect("suit") as u8;
    r * 4 + su
}

fn expand(class_range: &[f32]) -> Vec<f32> {
    ct().cards
        .iter()
        .map(|&(a, b)| {
            let (r1, r2) = ((a >> 2) as usize, (b >> 2) as usize);
            let (hi, lo) = (r1.max(r2), r1.min(r2));
            let cls = if hi == lo { (12 - hi) * 13 + (12 - hi) } else if (a & 3) == (b & 3) { (12 - hi) * 13 + (12 - lo) } else { (12 - lo) * 13 + (12 - hi) };
            class_range[cls]
        })
        .collect()
}

/// the action names of a decision node, `check`, `bet 75%`, `all-in` (% of the pot before the action)
fn labels(tree: &Tree, node: usize, pot: f32) -> Vec<String> {
    let PKind::Decision { acts, .. } = &tree.nodes[node].kind else { return Vec::new() };
    let inv = tree.nodes[node].inv;
    acts.iter()
        .map(|a| match a.kind {
            0 => "fold".to_string(),
            1 => if inv[0] == inv[1] { "check".to_string() } else { "call".to_string() },
            2 => format!("bet {:.0}%", 100.0 * (a.amount - inv[0].max(inv[1])) / (pot + inv[0] + inv[1])),
            _ => "all-in".to_string(),
        })
        .collect()
}

/// how often a range plays each action of a node: the average strategy `avg` (na x NC) weighted by `weight`
fn frequencies(avg: &[f32], weight: &[f32]) -> Vec<f64> {
    let na = avg.len() / NC;
    let total: f64 = weight.iter().map(|&w| w as f64).sum();
    (0..na).map(|a| (0..NC).map(|h| weight[h] as f64 * avg[a * NC + h] as f64).sum::<f64>() / total.max(1e-30)).collect()
}

fn json_freqs(names: &[String], f: &[f64]) -> String {
    let parts: Vec<String> = names.iter().zip(f).map(|(n, x)| format!("[\"{}\",{:.4}]", n, x)).collect();
    format!("[{}]", parts.join(","))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let pre = arg(&args, "--pre").expect("--pre <raw preflop solution dir>");
    let scenario = arg(&args, "--scenario").unwrap_or_else(|| "srp-btn-bb".into());
    let flop = arg(&args, "--flop").unwrap_or_else(|| "As 7d 2c".into());
    let sizes: Vec<String> = arg(&args, "--sizes").unwrap_or_else(|| "current,plan".into()).split(',').map(|s| s.trim().to_string()).collect();
    let turn_cards: usize = num(&args, "--turn-cards", 49);
    let river_cards: usize = num(&args, "--river-cards", 8);
    let flop_runouts: usize = num(&args, "--flop-runouts", 1176);
    // gen_postflop's seed of the first flop of index.json (As 7d 2c): 11 + flop index
    let seed: u64 = num(&args, "--seed", 11);
    let update_name = arg(&args, "--update").unwrap_or_else(|| "alt-dcfr".into());
    let update = Update::parse(&update_name).unwrap_or_else(|| panic!("--update {}: sim-cfr+, alt-cfr+ or alt-dcfr", update_name));
    let iters: u32 = num(&args, "--iters", 2000);
    let every: u32 = num(&args, "--every", 250).max(1);
    let target: f64 = num(&args, "--target", 0.0);
    let threads: usize = num(&args, "--threads", 1usize).max(1);
    let out = arg(&args, "--out").unwrap_or_else(|| "out/size-ev.jsonl".into());
    // the river's regrets and strategy sums in 16 bits (REFACTOR_PLAN 4-4)
    let half = args.iter().any(|a| a == "--half");
    // the scenarios of gen_postflop (SCENARIOS): the preflop paths of the two players and the pot and stack at the flop
    let (oop, ip, pot, stack): (Line, Line, f32, f32) = match scenario.as_str() {
        "srp-btn-bb" => (("FFFRF", &[1]), ("FFF", &[2, 3]), 5.5, 97.5),
        "3bp-btn-bb" => (("FFFRF", &[2, 3]), ("FFFRFR", &[1]), 22.5, 89.0),
        "srp-co-bb" => (("FFRFF", &[1]), ("FF", &[2, 3]), 5.5, 97.5),
        x => panic!("unknown scenario {}", x),
    };
    let sol = solution_io::load(&pre).expect("preflop solution");
    let get = |(path, kinds): Line| -> Vec<f32> {
        let node = sol.find(path).unwrap_or_else(|| panic!("no node {}", path));
        expand(&sol.range(node, kinds).unwrap_or_else(|| panic!("no range {}", path)))
    };
    let ranges = [get(oop), get(ip)];
    let board: Vec<u8> = flop.split_whitespace().map(card).collect();
    let done = std::fs::read_to_string(&out).unwrap_or_default();
    if let Some(dir) = std::path::Path::new(&out).parent() {
        std::fs::create_dir_all(dir).expect("the directory of --out");
    }
    let pct = |chips: f64| 100.0 * chips / pot as f64;
    let mut results: Vec<(String, f64, f64, f64)> = Vec::new();
    for name in &sizes {
        let (bets, raise_sizes) = size_set(name).unwrap_or_else(|| panic!("--sizes {}: current, plan or two", name));
        let key = format!(
            "\"mode\":\"size-ev\",{}\"scenario\":\"{}\",\"flop\":\"{}\",\"sizes\":\"{}\",\"turnCards\":{},\"riverCards\":{},\"flopRunouts\":{},\"seed\":{},\"update\":\"{}\",\"maxIters\":{},\"target\":{}",
            if half { "\"rows\":\"16\"," } else { "" },
            scenario,
            flop,
            name,
            turn_cards,
            river_cards,
            flop_runouts,
            seed,
            update.name(),
            iters,
            target
        );
        if let Some(line) = done.lines().find(|l| l.contains(&key)) {
            eprintln!("{}: already in {} (skipped)", name, out);
            let field = |f: &str| -> f64 {
                let i = line.find(&format!("\"{}\":", f)).map(|i| i + f.len() + 3).expect("a field of the line");
                line[i..].split([',', '}']).next().unwrap().parse().unwrap()
            };
            results.push((name.clone(), field("oopPct"), field("ipPct"), field("exploitPct")));
            continue;
        }
        let cfg = Config { pot, stack, bets: bets.clone(), raise_sizes, turn_cards, river_cards, flop_runouts, seed, ..Config::default() };
        let t0 = Instant::now();
        let tree = build_tree(&cfg, &board);
        let decisions = tree.nodes.iter().filter(|n| matches!(n.kind, PKind::Decision { .. })).count();
        if args.iter().any(|a| a == "--dry-run") {
            // EXPERIMENT: bytes of regrets + strategy sums (every street keeps an average) in each layout
            let prior = starting_prior(&tree, &ranges);
            let (sups, sup_of) = decision_supports(&tree, &prior);
            let (mut f32b, mut f16b, mut i16b, mut river_f32, mut nas) = (0u64, 0u64, 0u64, 0u64, [0u64; 8]);
            for (n, &sid) in tree.nodes.iter().zip(&sup_of) {
                if let PKind::Decision { children, .. } = &n.kind {
                    let (na, k) = (children.len() as u64, sups[sid as usize].len() as u64);
                    let b32 = 2 * na * k * 4;
                    f32b += b32;
                    if n.street == 2 {
                        river_f32 += b32;
                        f16b += 2 * (na * k * 2 + 2);
                        i16b += 2 * (na * k * 2 + k);
                        nas[(na as usize).min(7)] += na * k;
                    } else {
                        f16b += b32;
                        i16b += b32;
                    }
                }
            }
            eprintln!("{} {}: {} nodes, f32 {:.2} GB (river {:.2}), river f16 per node {:.2} GB, river i16 per hand {:.2} GB; river values by actions {:?}", flop, name, tree.nodes.len(), f32b as f64 / 1e9, river_f32 as f64 / 1e9, f16b as f64 / 1e9, i16b as f64 / 1e9, nas);
            continue;
        }
        let opts = SolverOptions { avg_on_demand_from: 2, threads, update, half_from: if half { 2 } else { 3 }, ..Default::default() };
        let mut s = Solver::with_options(&tree, &ranges, opts);
        eprintln!(
            "{} {} {}: {:?}, {} nodes ({} decisions), {} x {} cards, {:.2} GB regrets + strategy sums, built in {:.1} s",
            scenario,
            flop,
            name,
            bets,
            tree.nodes.len(),
            decisions,
            turn_cards,
            river_cards,
            s.strategy_bytes() as f64 / 1e9,
            t0.elapsed().as_secs_f32()
        );
        let (mut looks, mut train_secs) = (Vec::new(), 0f64);
        let mut last = (0f64, 0f64, 0f64, [0f64; 2]);
        while s.iters < iters {
            let t = Instant::now();
            s.iterate();
            train_secs += t.elapsed().as_secs_f64();
            if s.iters.is_multiple_of(every) || s.iters == iters {
                let tl = Instant::now();
                s.finalize_avg();
                let v = s.root_values();
                let g = s.exploitability_by_player();
                let (oop_pct, ip_pct) = (pct(v[0] as f64), pct(v[1] as f64));
                let gp = [pct(g[0] as f64), pct(g[1] as f64)];
                last = (oop_pct, ip_pct, gp[0] + gp[1], gp);
                looks.push(format!("[{},{:.4},{:.4},{:.4}]", s.iters, gp[0] + gp[1], oop_pct, ip_pct));
                eprintln!(
                    "  {} iteration {}: OOP {:.4}% IP {:.4}% of the pot, exploitability {:.4}% (OOP {:.4} IP {:.4}), {:.2} s/iteration, look {:.1} s, peak RSS {:.2} GB",
                    name,
                    s.iters,
                    oop_pct,
                    ip_pct,
                    gp[0] + gp[1],
                    gp[0],
                    gp[1],
                    train_secs / s.iters as f64,
                    tl.elapsed().as_secs_f32(),
                    peak_rss_bytes().map_or(f64::NAN, |b| b as f64 / 1e9)
                );
                if target > 0.0 && gp[0] + gp[1] <= target {
                    break;
                }
            }
        }
        // how the two players open: OOP at the root, IP after a check (the average strategies, weighted by the ranges)
        let prior = starting_prior(&tree, &ranges);
        let up = upstream_of(&s);
        let avg_of = |node: usize| up.iter().find(|(i, _)| *i as usize == node).map(|(_, a)| a.clone()).expect("a flop node");
        let root_f = frequencies(&avg_of(0), &prior[0]);
        let PKind::Decision { acts, children, .. } = &tree.nodes[0].kind else { panic!("the root is a decision") };
        let check = children[acts.iter().position(|a| a.kind == 1).expect("a check")] as usize;
        let ip_f = frequencies(&avg_of(check), &prior[1]);
        let (oop_pct, ip_pct, g, gp) = last;
        let line = format!(
            "{{{},\"bets\":{:?},\"iters\":{},\"nodes\":{},\"decisions\":{},\"strategyGB\":{:.3},\"secsPerIter\":{:.3},\"oopPct\":{:.4},\"ipPct\":{:.4},\"exploitPct\":{:.4},\"exploitOopPct\":{:.4},\"exploitIpPct\":{:.4},\"looks\":[{}],\"oopRoot\":{},\"ipVsCheck\":{},\"peakRssGB\":{:.2}}}",
            key,
            bets,
            s.iters,
            tree.nodes.len(),
            decisions,
            s.strategy_bytes() as f64 / 1e9,
            train_secs / s.iters as f64,
            oop_pct,
            ip_pct,
            g,
            gp[0],
            gp[1],
            looks.join(","),
            json_freqs(&labels(&tree, 0, pot), &root_f),
            json_freqs(&labels(&tree, check, pot), &ip_f),
            peak_rss_bytes().map_or(f64::NAN, |b| b as f64 / 1e9)
        );
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&out).expect("open --out");
        writeln!(f, "{}", line).expect("write --out");
        eprintln!("  OOP root {}  IP vs check {}", json_freqs(&labels(&tree, 0, pot), &root_f), json_freqs(&labels(&tree, check, pot), &ip_f));
        results.push((name.clone(), oop_pct, ip_pct, g));
    }
    println!("{} {} {}x{} cards, run-outs {}, seed {}, {}", scenario, flop, turn_cards, river_cards, flop_runouts, seed, update.name());
    println!("{:<10} {:>10} {:>10} {:>12} {:>14}", "sizes", "OOP % pot", "IP % pot", "exploit %", "IP - first");
    for (name, o, i, g) in &results {
        println!("{:<10} {:>10.4} {:>10.4} {:>12.4} {:>+14.4}", name, o, i, g, i - results[0].2);
    }
}
