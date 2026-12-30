//! Generates a preflop solution (default 6 seats, 100bb) consumed by the web app.
//!
//!   cargo run --release --bin gen_preflop -- --stack 40 --out out/cash6max-40bb
//!   cargo run --release --bin gen_preflop -- --seats 2       (heads-up, 2 to 9 seats; REFACTOR_PLAN 3-6 -> out/cash2max-100bb;
//!                                          heads-up defaults: 2.5bb open, Realization::heads_up)
//!   cargo run --release --bin gen_preflop -- --seats 2 --sb-open 3   (the small blind's open; 6 and 9 seats default 3bb)
//!   cargo run --release --bin gen_preflop -- --seats 9 --checkpoint out/nine.ck   (saves the state every 500 iterations
//!                                          and resumes from it: run the same line again after a restart)
//!   cargo run --release --bin gen_preflop -- --rake-pct 5 --rake-cap 3      (-> out/cash6max-100bb-r5c3)
//!   cargo run --release --bin gen_preflop -- --seats 9 --stack 30 --ante 1   (a tournament hand: 1bb of antes in the pot, chip EV;
//!                                          defaults: Config::tournament; REFACTOR_PLAN 5-13 -> out/mtt9max-30bb)
//!   cargo run --release --bin gen_preflop -- --eqr EQR.tsv --out out/pre-eqr  (the realisation of `gen_eqr`, REFACTOR_PLAN 3-1)
//!   cargo run --release --bin gen_preflop -- --three-bet-small 0 --cold-play   (the tree before REFACTOR_PLAN 3-4: one 3-bet size, cold calls;
//!                                          with --polish 4000, and --iters 6000 off 100bb, the data shipped before it)
//!   cargo run --release --bin gen_preflop -- --lines TABLE --cold-four-bet --four-bet-oop 2.8 --discount 1.5,3   (REFACTOR_PLAN 6-11: a
//!                                          flop is worth what was measured, players behind may 4-bet, a 4-bet out of position is bigger)
use std::time::Instant;
use tessera_solver::{equity, preflop::*, rake};

fn arg<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

fn main() {
    // denormal floats make the CFR loops ~10x slower once reaches get tiny: flush them to zero
    #[cfg(target_arch = "x86_64")]
    #[allow(deprecated)]
    unsafe {
        use std::arch::x86_64::{_mm_getcsr, _mm_setcsr};
        _mm_setcsr(_mm_getcsr() | 0x8040);
    }
    let args: Vec<String> = std::env::args().collect();
    let iters: u32 = arg(&args, "--iters", 2000);
    let samples: u32 = arg(&args, "--eq-samples", 60_000);
    let threads: usize = arg(&args, "--threads", std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4));
    // rake (REFACTOR_PLAN 3-2): `--rake-pct 5 --rake-cap 3` = 5% of the pot of a hand that sees the flop, at most 3bb.
    // It is part of the id (`cash6max-100bb-r5c3`); without it the id and the output are those made before rake existed.
    let (rake_pct, rake_cap) = rake::from_args(&args);
    // the number of seats (REFACTOR_PLAN 3-6): part of the id, `cash<seats>max-...`; 6 = the shipped solutions
    let seats: usize = arg(&args, "--seats", 6);
    let seed: u64 = arg(&args, "--seed", 20260101);
    let log_every: u32 = arg(&args, "--log-every", 250);
    let explore: f32 = arg(&args, "--explore", 0.2);
    let lambda: f32 = arg(&args, "--lambda", 3.0);
    // 32,000 since REFACTOR_PLAN 3-4: the smallest polish that passes the equilibrium test of solution.test.ts at 100bb
    // (docs/07 §3).  The data shipped before 3-4 used 4,000.
    let polish: u32 = arg(&args, "--polish", 32000);
    // REFACTOR_PLAN 6-11: `--discount 1.5,3` forgets what was learned long ago (`Solver::discount`)
    let discount: String = arg(&args, "--discount", String::new());
    let discount = (!discount.is_empty()).then(|| {
        let of = |x: Option<&str>| x.and_then(|x| x.parse().ok()).unwrap_or_else(|| panic!("--discount ALPHA,GAMMA, not {}", discount));
        let mut parts = discount.split(',');
        [of(parts.next()), of(parts.next())]
    });
    let min_reach: f32 = arg(&args, "--min-reach", 2e-7);
    let report_only: bool = args.iter().any(|a| a == "--report");

    // heads-up has its own defaults (2.5bb open, the fitted realisation: Config::for_seats); the flags below override them
    let mut cfg = Config::for_seats(seats);
    cfg.stack = arg(&args, "--stack", cfg.stack);
    // the antes in bb, all seats together (REFACTOR_PLAN 5-13); with them the solution is a tournament's, `mtt<seats>max-...`,
    // with its own opens and realisation (Config::tournament)
    let ante: f32 = arg(&args, "--ante", cfg.ante);
    assert!(ante >= 0.0, "--ante must not be negative");
    if ante > 0.0 {
        cfg = Config::tournament(seats, cfg.stack, ante);
    }
    cfg.open = arg(&args, "--open", cfg.open);
    // the small blind's open (default 3bb, as the shipped 6-seat solutions; heads-up 2.5bb, the button's open, REFACTOR_PLAN 3-6)
    cfg.sb_open = arg(&args, "--sb-open", cfg.sb_open);
    cfg.open_jam_max = arg(&args, "--open-jam-max", cfg.open_jam_max);
    cfg.shove_3bet_max = arg(&args, "--shove-3bet-max", cfg.shove_3bet_max);
    // REFACTOR_PLAN 3-4: the smaller 3-bet, a fraction of the normal one (default 0.8); `--three-bet-small 0` = one size
    cfg.three_bet_small = arg(&args, "--three-bet-small", cfg.three_bet_small);
    cfg.cold_play = args.iter().any(|x| x == "--cold-play");
    // REFACTOR_PLAN 6-11: the size of a 4-bet out of position (times the 3-bet; default 2.3 as in position), and 4-bets by players behind
    cfg.four_bet_oop_mult = arg(&args, "--four-bet-oop", cfg.four_bet_oop_mult);
    cfg.cold_four_bet = args.iter().any(|x| x == "--cold-four-bet");
    cfg.rake_pct = rake_pct;
    cfg.rake_cap = rake_cap;
    let id = cfg.solution_id();
    let out: String = arg(&args, "--out", format!("out/{}", id));
    cfg.real.ip_mean = arg(&args, "--ip-mean", cfg.real.ip_mean);
    cfg.real.ip_slope = arg(&args, "--ip-slope", cfg.real.ip_slope);
    cfg.real.oop_mean = arg(&args, "--oop-mean", cfg.real.oop_mean);
    cfg.real.oop_slope = arg(&args, "--oop-slope", cfg.real.oop_slope);
    cfg.real.spr_scale = arg(&args, "--spr-scale", cfg.real.spr_scale);
    // REFACTOR_PLAN 3-1: the realisation measured on solved flops (`gen_eqr --table-out`) instead of the hand-made one
    let eqr_path: String = arg(&args, "--eqr", String::new());
    if !eqr_path.is_empty() {
        let text = std::fs::read_to_string(&eqr_path).unwrap_or_else(|e| panic!("{}: {}", eqr_path, e));
        let table = tessera_solver::eqr::EqrTable::from_text(&text).unwrap_or_else(|e| panic!("{}: {}", eqr_path, e));
        eprintln!("EQR table: {}", eqr_path);
        cfg.real.table = Some(std::sync::Arc::new(table));
    }
    // REFACTOR_PLAN 6-11: what the flop is worth, line by line (`measure_lines`)
    let lines_path: String = arg(&args, "--lines", String::new());
    if !lines_path.is_empty() {
        let text = std::fs::read_to_string(&lines_path).unwrap_or_else(|e| panic!("{}: {}", lines_path, e));
        let lines = tessera_solver::lines::LineTable::from_text(&text).unwrap_or_else(|e| panic!("{}: {}", lines_path, e));
        eprintln!("{} measured lines: {}", lines.lines.len(), lines_path);
        cfg.real.lines = Some(std::sync::Arc::new(lines));
    }

    std::fs::create_dir_all("cache").ok();
    let cache = format!("cache/equity-{}-{}.bin", samples, seed);
    let t0 = Instant::now();
    let tables = match equity::load(&cache) {
        Some(t) => {
            eprintln!("equity table loaded from {}", cache);
            t
        }
        None => {
            eprintln!("computing 169x169 equity table ({} samples/pair, {} threads)...", samples, threads);
            let t = equity::compute_equity(samples, seed, threads);
            equity::save(&t, &cache).ok();
            eprintln!("  done in {:.1}s", t0.elapsed().as_secs_f32());
            t
        }
    };

    let pf = build_preflop(&cfg, &tables);
    let n_dec = pf.game.nodes.iter().filter(|n| matches!(n.kind, tessera_solver::engine::Kind::Decision { .. })).count();
    eprintln!("tree: {} nodes ({} decision), {} showdown classes", pf.game.nodes.len(), n_dec, pf.game.classes.len());

    let mut solver = tessera_solver::engine::Solver::new(&pf.game);
    solver.explore = explore;
    solver.lambda = lambda;
    solver.discount = discount;
    // REFACTOR_PLAN 3-6: `--checkpoint FILE` saves the training state every `--checkpoint-every` iterations (and at the
    // switch to the polish) and resumes from FILE when it is there, so a long solve (9 seats: about 6 hours) survives a
    // restart. The solve is deterministic: a resumed run ends bit for bit where an uninterrupted one does (test in
    // engine.rs). The state is only taken for the same tree and settings (`note`).
    let checkpoint: String = arg(&args, "--checkpoint", String::new());
    let checkpoint_every: u32 = arg(&args, "--checkpoint-every", 500).max(1);
    let faded = discount.map(|d| format!(" discount {:?}", d)).unwrap_or_default();
    let note = format!("{} iters {} polish {} samples {} seed {} explore {} lambda {}{} {:?}", id, iters, polish, samples, seed, explore, lambda, faded, cfg);
    let (mut phase, mut done) = (0u32, 0u32);
    if !checkpoint.is_empty() && std::path::Path::new(&checkpoint).exists() {
        (phase, done) = solver.load_state(&checkpoint, &note).unwrap_or_else(|e| panic!("{}", e));
        eprintln!("resumed from {}: {} {}", checkpoint, if phase == 0 { "iteration" } else { "polish" }, done);
    }
    let save = |solver: &tessera_solver::engine::Solver, phase: u32, step: u32| {
        if !checkpoint.is_empty() {
            solver.save_state(&checkpoint, &note, phase, step).unwrap_or_else(|e| panic!("{}: {}", checkpoint, e));
        }
    };
    let t1 = Instant::now();
    let mut last_gap = (f32::NAN, f32::NAN);
    if phase == 0 {
        for i in done + 1..=iters {
            solver.iterate();
            if i % log_every == 0 || i == iters {
                solver.finalize_avg();
                let gaps = solver.br_gaps();
                let max = gaps.iter().cloned().fold(0.0, f32::max);
                let mean = gaps.iter().sum::<f32>() / gaps.len() as f32;
                last_gap = (max, mean);
                eprintln!("iter {:5}  {:6.1}s  best-response gain  max {:.4} bb  mean {:.4} bb", i, t1.elapsed().as_secs_f32(), max, mean);
            }
            if i % checkpoint_every == 0 && i < iters {
                save(&solver, 0, i);
            }
        }
        // final phase: no trembles, fresh averaging from the trained regrets
        solver.explore = 0.0;
        solver.reset_average();
        done = 0;
        save(&solver, 1, 0);
    } else {
        solver.explore = 0.0;
    }
    for i in done + 1..=polish {
        solver.iterate();
        if i % 100 == 0 {
            solver.finalize_avg();
            let gaps = solver.br_gaps();
            let max = gaps.iter().cloned().fold(0.0, f32::max);
            let mean = gaps.iter().sum::<f32>() / gaps.len() as f32;
            last_gap = (max, mean);
            eprintln!("polish {:4}  best-response gain  max {:.4} bb  mean {:.4} bb", i, max, mean);
        }
        if i % checkpoint_every == 0 && i < polish {
            save(&solver, 1, i);
        }
    }
    if last_gap.0.is_nan() {
        // resumed after the last line that measured it
        solver.finalize_avg();
        let gaps = solver.br_gaps();
        last_gap = (gaps.iter().cloned().fold(0.0, f32::max), gaps.iter().sum::<f32>() / gaps.len() as f32);
    }
    solver.finalize_avg();
    let values = solver.root_values();
    let ev = solver.evaluate();
    println!("{}", report(&pf, &ev));
    let (gaps, loss) = unsettled(&pf.game.prior, &ev);
    println!("an action played in 30% and more of the cases is worth at most {:.3} / {:.3} / {:.3} bb less than the best one (nodes reached in 2% / 0.1% / 0.01% of the hands); all of it costs {:.5} bb per hand", gaps[0], gaps[1], gaps[2], loss);
    if let Some(i) = args.iter().position(|a| a == "--dump") {
        let path = args[i + 1].clone();
        let hands: Vec<String> = args[i + 2].split(',').map(|s| s.to_string()).collect();
        if let Some(n) = find_key(&pf, &path).or_else(|| find_node(&pf, &path)) {
            let e = ev[n].as_ref().unwrap();
            let k = pf.game.k;
            println!("node {} path {} actions {:?}", n, path, pf.meta[n].actions);
            for h in 0..k {
                let name = tessera_solver::cards::class_name(h);
                if hands.contains(&name) {
                    let na = pf.meta[n].actions.len();
                    let fr: Vec<String> = (0..na).map(|a| format!("{:.2}", e.freq[a * k + h])).collect();
                    let evs: Vec<String> = (0..na).map(|a| format!("{:+.3}", e.ev[a * k + h])).collect();
                    println!("{:4} w={:.2} eq={:.3} freq [{}] ev [{}]", name, e.weight[h], e.eq[h], fr.join(" "), evs.join(" "));
                }
            }
        }
    }
    println!("root values (bb): {:?}", values.iter().map(|v| (v * 1000.0).round() / 1000.0).collect::<Vec<_>>());
    if report_only {
        return;
    }
    let info = format!(
        "{{\"solver\":\"tessera-cfr+\",\"iterations\":{},\"polish\":{},\"eqSamples\":{},\"brGainMax\":{:.5},\"brGainMean\":{:.5},\"model\":\"169-class CFR+, up to 3-way flops, EQR model\",\"real\":{{\"ipMean\":{},\"ipSlope\":{},\"oopMean\":{},\"oopSlope\":{},\"sprScale\":{}}}}}",
        iters, polish, samples, last_gap.0, last_gap.1, cfg.real.ip_mean, cfg.real.ip_slope, cfg.real.oop_mean, cfg.real.oop_slope, cfg.real.spr_scale
    );
    let st = export(&pf, &ev, &out, &id, &info, min_reach).expect("export failed");
    eprintln!("exported {} decision nodes, {:.2} MB raw -> {}", st.nodes, st.bytes as f64 / 1e6, out);
}
