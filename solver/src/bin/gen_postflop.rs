//! Solves a set of representative flops for several preflop scenarios and writes `TSP1` files.
//!
//!   cargo run --release --bin gen_postflop -- --pre out/cash6max-100bb --out out/postflop
//!
//! Every turn / river card (REFACTOR_PLAN 3-3; regrets of the river only, no river average, docs/14 §2 (a)):
//!   ... --turn-cards 49 --river-cards 48 --flop-runouts 1176 --no-average-from 2
//!
//! Production of plan B (REFACTOR_PLAN 3-3-5, `TSP1` v3: flop and turn nodes + the reach ranges at every river start,
//! the river is solved on the device):
//!
//!   ... --all-cards [--scenario srp-btn-bb] [--only-flop 0] --threads 1 --solve-threads 4 [--checkpoint DIR]
//!
//! `--all-cards` = `--turn-cards 49 --river-cards 48 --flop-runouts 1176 --no-average-from 2` (each can still be given,
//! e.g. `--river-cards 2` for a quick run) and writes `TSP1` v3.  Every flop's `<n>.bin` and `<n>.stats.json` are
//! written as soon as it is solved, and `index.json` is rewritten from all the `.stats.json` files after every flop, so
//! an interrupted run loses at most the flops being solved; running the same command again skips the flops whose
//! `.bin` and `.stats.json` are there.  `--checkpoint DIR` also saves each flop's solver every `--checkpoint-every`
//! iterations (default 100) to `DIR/<scenario>-<flop>/` and resumes from there (REFACTOR_PLAN 3-3-3; bit for bit the
//! same result), removed once the flop is written.
//!
//! Production with the all-card value looked at (REFACTOR_PLAN 3-3-7): `--g1-target 0.5` replaces the fixed `--iters` with
//! "iterate, look at the all-card exploitability (G1, % of the pot, the whole tree under the average strategy, the
//! river's average made on demand) every `--check-every 500` iterations and, in between, where it is due to reach the
//! target (`allcards::Looks::next`, REFACTOR_PLAN 6-1), stop at the first value at most the target, give
//! up at `--max-iters 5000`".  The strategy average restarts once, before iteration `--avg-restart 500` + 1 (the first look
//! is at 1,000), so the river's `ssum` is kept, half of the solver's memory.  Each flop's
//! `<n>.g1.json` (written before its `.bin`) holds the iterations, the values looked at and whether the target was met; a flop
//! that is not met is written all the same and listed at the end (the exit code is 3), so that the hours are not lost.
//! `index.json` names `--max-iters` as the scenario's `iterations`.  `--checkpoint` saves before a look, if the last save (or
//! the start) is `--checkpoint-minutes 10` ago, and only then unless `--checkpoint-every` is given (its tag does not name
//! the iteration count).  Without `--g1-target` nothing of this exists: the output is what it was.
//!
//! How an iteration updates (REFACTOR_PLAN 4-1, `docs/15` §2): `--update sim-cfr+` (CFR+ updating both players in one
//! walk, the solver as it always was; the default without `--all-cards`), `alt-cfr+` (CFR+ updating one player per walk,
//! two walks per iteration), `alt-dcfr` (discounted CFR, alternating; it restarts no average unless `--avg-restart` is
//! given, and `--check-every` defaults to 125) or `alt-dcfr-b05` (the same with other discounts).  **With `--all-cards` the
//! default is `alt-dcfr-b05`** (REFACTOR_PLAN 6-1, `docs/14` §27-3: about 30% fewer iterations to the same
//! exploitability than `alt-dcfr`, the default since 2026-11-22 and what the first 252 flops are solved with, `docs/14`
//! §18); `--update sim-cfr+` makes the solve of 3-3-7.  The iteration counts
//! (`--iters`, `--check-every`, `--max-iters`, `.g1.json`) are iterations, so an alternating iteration costs about two
//! of the default.  The checkpoints of another update are not continued (their tag names it).
//!
//! 16 bits (REFACTOR_PLAN 4-4): `--half` keeps the river's regrets and strategy sums in 16 bits (`SolverOptions::half_from`
//! 2): 16 bit integers with a power of two scale per hand (`half::Row`), at most 5/8 of the bytes of the river (nearly all
//! of an all-card tree); after every update regrets are rounded to nearest, strategy sums stochastically (`half::Round`,
//! `docs/14` §20).  Its checkpoints are not continued by a run without it, nor the other way round.
//!
//! Suits (REFACTOR_PLAN 6-1, `docs/14` §27): `--all-cards` solves only one of the turn and river cards that are mirror images
//! of each other in the suits (`SolverOptions::fold_suits`): 3/5 of the run-outs of a two-tone flop, 3/10 of a monotone one's,
//! all of a rainbow one's.  Up to rounding it is the same solve; the files hold every turn, as before.  `--no-fold` solves every card.
//! The checkpoints of one are not continued by the other.
//!
//! Bet sizes (REFACTOR_PLAN 3-4): `--sizes current|plan|two` (`postflop::size_set`; default `plan`, what the shipped
//! data is solved with since 2026-12-13; `current` is the data before).  Every scenario of `index.json` names them as `"bets"` (flop, turn, river; fractions of the
//! pot), which the app's river solve uses (web/src/lib/postflop/river.ts; data without it is `current`).  The
//! checkpoints of other sizes are not continued (their fingerprint holds the configuration).
//!
//! Threads: `--threads N` solves N flops at a time; `--solve-threads M` walks one flop's turn card subtrees on M
//! threads (REFACTOR_PLAN 3-3-2; default 1, the results are bit for bit the same for every M).  The two
//! multiply: up to N x M busy threads, so keep N x M at most the number of cores (e.g. one big flop at a time:
//! `--threads 1 --solve-threads 4`).  Memory grows with N (one tree per flop being solved), not with M.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tessera_solver::allcards::{checked_exploitability, run_iterations, run_until, Checkpoints, Looks, Plan};
use tessera_solver::cards::{class_info, RANK_CHARS, NUM_CLASSES};
use tessera_solver::postflop::*;
use tessera_solver::scenarios::{combo_ranges, pre_dir, Scenario, CANDIDATES, SCENARIOS};
use tessera_solver::solution_io;

fn arg<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// Representative flops (rank/suit text).  A flop's place is its number in the shipped files, so flops are only added at
/// the end.  The first 21 cover the main texture families; the 12 after them (REFACTOR_PLAN 5-14, `docs/14` §26) are
/// all two-tone and bring the shares of the textures and the ranges' equities close to those of all 1,755 flops, in the
/// order in which each brings them closest.
const FLOPS: &[&str] = &[
    "As 7d 2c", "Kd 8s 3c", "Qs Jd 6s", "9s 6d 3c", "8c 7d 5s", "Ah Jh 5c", "Kh Qd Jc", "Ks Kd 5c", "Td 9d 8d", "6s 5d 4c",
    "Qc 7h 2d", "Ks 9h 5h", "8c 8d 3s", "Jc 8d 3h", "Ah 8h 3h", "Td 6h 2c", "9h 8h 4c", "7d 5h 4s", "5c 3d 2h", "5c 5d 2h", "Ac Kd 4h",
    "As Qs 8h", "Ks Qh 4s", "Js 9h 2h", "Ts 3h 2h", "As 9s 4h", "Js Th 6s", "Qs Qh Ts", "Qs Jh 3s", "Ts 2s 2h", "As 7h 4s", "Ks Jh 7h", "Js 7s 6h",
];

/// A preflop amount as the web app's position keys write it (`keyAmount` in web/src/lib/solution/positionKey.ts):
/// rounded to 0.01bb, no trailing zeros ("2.5", "11", "100").
fn key_amount(x: f32) -> String {
    format!("{}", (x as f64 * 100.0).round() / 100.0)
}

/// The preflop line `key` (a position key, docs/03 "局面キー") written as the web app writes it
/// (web/src/lib/solution/positionKey.ts: tokens joined by "-", F fold, C call, X check, R<to> raise, A<to> all-in, amounts
/// at 0.01bb without trailing zeros; e.g. "F-F-F-R2.5-F-C"), so that the app finds it by comparing the text.  `blinds` are
/// posted by the last two seats of `players` seats.  Returns the line and the seat that takes the last action.
fn line_key(sol: &solution_io::PfSolution, players: usize, blinds: (f32, f32), key: &str) -> (String, usize) {
    let mut inv = vec![0f32; players];
    inv[players - 2] = blinds.0;
    inv[players - 1] = blinds.1;
    let mut bet = blinds.1;
    let mut node = 0usize;
    let mut tokens = Vec::new();
    let mut actor = 0usize;
    let steps: Vec<&str> = key.split('-').collect();
    for (i, want) in steps.iter().enumerate() {
        let n = &sol.nodes[node];
        actor = n.actor as usize;
        let a = n.actions.iter().find(|a| solution_io::key_token_matches(a.kind, a.to, want)).unwrap_or_else(|| panic!("no action {} on {}", want, key));
        tokens.push(match a.kind {
            0 => "F".to_string(),
            1 => {
                let t = if inv[actor] >= bet { "X" } else { "C" };
                inv[actor] = bet;
                t.to_string()
            }
            k => {
                inv[actor] = a.to;
                bet = a.to;
                format!("{}{}", if k == 3 { "A" } else { "R" }, key_amount(a.to))
            }
        });
        if i + 1 < steps.len() {
            assert!(a.child >= 0, "line {} leaves the tree", key);
            node = a.child as usize;
        }
    }
    (tokens.join("-"), actor)
}

/// `"pre"` of a scenario in index.json: where it joins the preflop solution (REFACTOR_PLAN 2-4). The web app
/// (lib/postflop/link.ts) continues a preflop hand on this scenario when each player's line through their last
/// preflop action is `oopPath` / `ipPath`.
fn pre_json(sol: &solution_io::PfSolution, seats: &[String], stack: f64, blinds: (f32, f32), sc: &Scenario) -> String {
    let path = |line: &str, seat: &str| {
        let (key, actor) = line_key(sol, seats.len(), blinds, line);
        assert_eq!(seats.get(actor).map(String::as_str), Some(seat), "{}: {} is not played by {}", sc.id, key, seat);
        key
    };
    format!(
        "{{\"stack\":{},\"oopSeat\":\"{}\",\"ipSeat\":\"{}\",\"oopPath\":\"{}\",\"ipPath\":\"{}\"}}",
        stack,
        sc.oop_seat,
        sc.ip_seat,
        path(sc.oop, sc.oop_seat),
        path(sc.ip, sc.ip_seat)
    )
}

/// a raw preflop solution, from its directory, with its manifest's seat names, stack and blinds (`manifest_table`)
struct Pre {
    dir: String,
    sol: solution_io::PfSolution,
    seats: Vec<String>,
    stack: f64,
    blinds: (f32, f32),
}

/// seat names, stack and blinds of the preflop solution's raw manifest.json
fn manifest_table(dir: &str) -> (Vec<String>, f64, (f32, f32)) {
    let m = solution_io::parse_json(&std::fs::read_to_string(format!("{}/manifest.json", dir)).expect("preflop manifest.json"));
    let solution_io::J::Obj(fields) = m else { panic!("manifest") };
    let get = |k: &str| fields.iter().find(|(n, _)| n == k).map(|(_, v)| v).unwrap_or_else(|| panic!("manifest has no {}", k));
    let num = |j: &solution_io::J| match j {
        solution_io::J::Num(x) => *x,
        _ => panic!("manifest: not a number"),
    };
    let seats = match get("players") {
        solution_io::J::Arr(v) => v
            .iter()
            .map(|x| match x {
                solution_io::J::Str(s) => s.clone(),
                _ => panic!("manifest players"),
            })
            .collect::<Vec<_>>(),
        _ => panic!("manifest players"),
    };
    let blinds = match get("blinds") {
        solution_io::J::Arr(v) if v.len() == 2 => (num(&v[0]) as f32, num(&v[1]) as f32),
        _ => panic!("manifest blinds"),
    };
    assert!(seats.len() >= 2, "manifest players");
    (seats, num(get("stack")), blinds)
}

fn card(s: &str) -> u8 {
    let b = s.as_bytes();
    (b"23456789TJQKA".iter().position(|&x| x == b[0]).unwrap() as u8) * 4 + b"cdhs".iter().position(|&x| x == b[1]).unwrap() as u8
}

/// the process's peak resident set in GB (10^9 bytes; VmHWM of /proc/self/status, "?" where there is none)
fn peak_rss() -> String {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with("VmHWM:")).and_then(|l| l.split_whitespace().nth(1)).and_then(|kb| kb.parse::<f64>().ok()))
        .map(|kb| format!("{:.2} GB", kb * 1024.0 / 1e9))
        .unwrap_or_else(|| "?".into())
}

/// write `bytes` to `path` through a temporary file and a rename, so that `path` is never half written
fn write_atomic(path: &str, bytes: &[u8]) {
    let tmp = format!("{}.tmp", path);
    std::fs::write(&tmp, bytes).unwrap_or_else(|e| panic!("{}: {}", tmp, e));
    std::fs::rename(&tmp, path).unwrap_or_else(|e| panic!("{}: {}", path, e));
}

/// `index.json`: the flops, the scenarios that were run (with their ranges and settings) and the stats
/// (`(scenario index, flop index, stats JSON)`, in any order)
#[allow(clippy::too_many_arguments)] // the run's settings, as main has them
fn index_json(n_flops: usize, scs: &[&Scenario], only: &str, ranges: &[[Vec<f32>; 2]], iters: u32, turn_cards: usize, river_cards: usize, bets: &str, rake: &str, pre_of: &[String], stats: &[(usize, usize, String)]) -> String {
    let mut idx = String::from("{\"format\":1,\"flops\":[");
    for (i, f) in FLOPS.iter().take(n_flops.min(FLOPS.len())).enumerate() {
        if i > 0 {
            idx.push(',');
        }
        idx.push_str(&format!("\"{}\"", f));
    }
    idx.push_str("],\"scenarios\":[");
    let mut first = true;
    for (i, sc) in scs.iter().enumerate() {
        if !only.is_empty() && !only.split(',').any(|x| x == sc.id) {
            continue;
        }
        if !first {
            idx.push(',');
        }
        first = false;
        let stat = |r: &Vec<f32>| r.iter().sum::<f32>() / 13.26;
        idx.push_str(&format!(
            "{{\"id\":\"{}\",\"title\":\"{}\",\"pot\":{},\"stack\":{},\"oop\":\"{}\",\"ip\":\"{}\",\"oopPct\":{:.2},\"ipPct\":{:.2},\"iterations\":{},\"turnCards\":{},\"riverCards\":{},\"bets\":{}{},\"pre\":{}}}",
            sc.id, sc.title, sc.pot, sc.stack, sc.oop_seat, sc.ip_seat, stat(&ranges[i][0]), stat(&ranges[i][1]), iters, turn_cards, river_cards, bets, rake, pre_of[i]
        ));
    }
    idx.push_str("],\"stats\":{");
    let mut st = stats.to_vec();
    st.sort_by_key(|x| (x.0, x.1));
    for (i, (si, fi, js)) in st.iter().enumerate() {
        if i > 0 {
            idx.push(',');
        }
        idx.push_str(&format!("\"{}/{}\":{}", scs[*si].id, fi, js));
    }
    idx.push_str("}}");
    idx
}

/// `--all-cards`: the stats of the flops written so far (`<out>/<scenario>/<flop>.stats.json` next to a `.bin`), for the
/// scenarios and flops of the run
fn stats_on_disk(out: &str, scs: &[&Scenario], tasks: &[(usize, usize)]) -> Vec<(usize, usize, String)> {
    tasks
        .iter()
        .filter_map(|&(si, fi)| {
            let base = format!("{}/{}/{}", out, scs[si].id, fi);
            if !std::path::Path::new(&format!("{}.bin", base)).exists() {
                return None;
            }
            std::fs::read_to_string(format!("{}.stats.json", base)).ok().map(|js| (si, fi, js.trim().to_string()))
        })
        .collect()
}

/// Stop the whole run, writing nothing for this flop: the solver's numbers broke (NaN; 2026-12-06 on the PC a memory
/// error made G1 read 0 and the flop was written as reached).  Exit code 1, so `pc.sh` runs the job again, from the
/// checkpoint before the broken one (`run_until` removed that one).
fn broken(scenario: &str, flop: usize, why: &str) -> ! {
    eprintln!("{} flop {:2} {:<9} STOPPED, nothing written for this flop: {}", scenario, flop, FLOPS[flop], why);
    eprintln!("the numbers are broken (most likely a memory error of the machine); running the same command again continues from the last good checkpoint");
    std::process::exit(1);
}

fn main() {
    #[cfg(target_arch = "x86_64")]
    #[allow(deprecated)]
    unsafe {
        use std::arch::x86_64::{_mm_getcsr, _mm_setcsr};
        _mm_setcsr(_mm_getcsr() | 0x8040);
    }
    let args: Vec<String> = std::env::args().collect();
    // plan B's production (see the top of the file): every card, no river average, TSP1 v3, one flop at a time on disk
    let all_cards = args.iter().any(|a| a == "--all-cards");
    let pre: String = arg(&args, "--pre", "out/cash6max-100bb".to_string());
    let out: String = arg(&args, "--out", "out/postflop".to_string());
    let iters: u32 = arg(&args, "--iters", 700);
    let threads: usize = arg(&args, "--threads", std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4));
    let only: String = arg(&args, "--scenario", String::new());
    let n_flops: usize = arg(&args, "--flops", FLOPS.len());
    let min_reach: f32 = arg(&args, "--min-reach", 0.004);
    let turn_cards: usize = arg(&args, "--turn-cards", if all_cards { 49 } else { 6 });
    let river_cards: usize = arg(&args, "--river-cards", if all_cards { 48 } else { 2 });
    let avg_from: f32 = arg(&args, "--avg-from", 0.5);
    let only_flop: i32 = arg(&args, "--only-flop", -1);
    let from_flop: usize = arg(&args, "--from-flop", 0);
    // run-outs that value a flop all-in (1176 = every turn / river pair) and the first street without a
    // strategy average (3 = none; 2 = no river average, plan B of REFACTOR_PLAN 3-3)
    let flop_runouts: usize = arg(&args, "--flop-runouts", if all_cards { 1176 } else { Config::default().flop_runouts });
    let no_average_from: u8 = arg(&args, "--no-average-from", if all_cards { 2 } else { SolverOptions::default().no_average_from });
    // --all-cards: save each flop's solver every K iterations to DIR/<scenario>-<flop>/ and resume from there
    let checkpoint: String = arg(&args, "--checkpoint", String::new());
    assert!(all_cards || checkpoint.is_empty(), "--checkpoint needs --all-cards");
    // --g1-target (see the top of the file): 0 = off
    let g1_target: f32 = arg(&args, "--g1-target", 0.0);
    let checkpoint_every: u32 = arg(&args, "--checkpoint-every", if g1_target > 0.0 { 0 } else { 100 });
    let checkpoint_minutes: f32 = arg(&args, "--checkpoint-minutes", 10.0);
    // the river subtrees with the general walk instead of the walk over the supports (REFACTOR_PLAN 4-2; the same bits, slower):
    // the reference of a speed measurement
    let general_walk = args.iter().any(|a| a == "--general-walk");
    // the river's regrets and strategy sums in 16 bits (REFACTOR_PLAN 4-4, see the top of the file)
    let half_from: u8 = if args.iter().any(|a| a == "--half") { 2 } else { SolverOptions::default().half_from };
    // one of the cards that are images of each other in the suits (REFACTOR_PLAN 6-1, see the top of the file)
    let fold_suits = all_cards && !args.iter().any(|a| a == "--no-fold");
    // how an iteration updates (REFACTOR_PLAN 4-1, 6-1): alt-dcfr-b05 for the all-card production (docs/14 §27-3), sim-cfr+
    // otherwise (as before)
    let default_update = if all_cards { Update::AltDcfrB05 } else { Update::SimCfrPlus };
    let update_name: String = arg(&args, "--update", default_update.name().to_string());
    let update = Update::parse(&update_name).unwrap_or_else(|| panic!("--update {}: one of {}", update_name, Update::names()));
    // DCFR gets there in a few hundred iterations (375 for As7d2c at 0.3%, docs/14 §15-3): look more often
    let check_every: u32 = arg(&args, "--check-every", if update.is_dcfr() { 125 } else { 500 });
    let max_iters: u32 = arg(&args, "--max-iters", 5000);
    // DCFR discounts the early iterations itself: no restart of the average unless asked for
    let avg_restart: u32 = arg(&args, "--avg-restart", if update.is_dcfr() { 0 } else { 500 });
    // in a checkpoint's tag only when not the default, so that the checkpoints of a run made before keep their tag
    let update_tag = if update == Update::SimCfrPlus { String::new() } else { format!(" update={}", update.name()) };
    assert!(g1_target == 0.0 || all_cards, "--g1-target needs --all-cards");
    assert!(g1_target == 0.0 || (check_every > 0 && max_iters > avg_restart), "--max-iters must be more than --avg-restart (and --check-every more than 0)");
    let g1_mode = g1_target > 0.0;
    if g1_mode {
        eprintln!("--g1-target {}%: looking every {} iterations from {} (the average restarts before iteration {}) and where the target is due, at most {}; the river's average is kept", g1_target, check_every, avg_restart + 1, avg_restart + 1, max_iters);
    }
    if update != Update::SimCfrPlus {
        eprintln!("--update {}: {} walks of the tree per iteration", update.name(), update.walks());
    }
    let g1_missed = Mutex::new(Vec::<String>::new());
    assert!(!all_cards || no_average_from >= 2, "--all-cards writes the flop and turn averages: --no-average-from must be at least 2");
    // threads inside one flop (see the top of the file: N x M threads with --threads N, keep it <= the cores)
    let solve_threads: usize = arg(&args, "--solve-threads", SolverOptions::default().threads).max(1);
    // rake (REFACTOR_PLAN 3-2): `--rake-pct 5 --rake-cap 3` = 5% of every pot (all terminals have seen the flop), at
    // most 3bb; written to every scenario of index.json as "rake" (left out without rake: the index made before)
    let (rake_pct, rake_cap) = tessera_solver::rake::from_args(&args);
    // bet sizes (REFACTOR_PLAN 3-4, see the top of the file): `postflop::size_set`; written to every scenario of
    // index.json as "bets", which the app's river solve uses
    let (sizes_name, bets, raise_sizes) = sizes_from_args(&args);
    if sizes_name != "plan" {
        eprintln!("--sizes {}: {:?}", sizes_name, bets);
    }
    let rake_field = tessera_solver::rake::json(rake_pct, rake_cap).map(|r| format!(",\"rake\":{}", r)).unwrap_or_default();

    // the scenarios of the run: the shipped ones, and the 3-5 candidates that `--scenario` names (REFACTOR_PLAN 3-5;
    // `scenarios::CANDIDATES`). Without them the run is what it was: the same scenarios at the same places.
    let scs: Vec<&'static Scenario> = SCENARIOS.iter().chain(CANDIDATES.iter().filter(|c| only.split(',').any(|x| x == c.id))).collect();
    for x in only.split(',').filter(|x| !x.is_empty()) {
        assert!(scs.iter().any(|sc| sc.id == x), "--scenario {}: no such scenario (scenarios::SCENARIOS, CANDIDATES)", x);
    }
    // the raw preflop solution of each depth: `--pre` for 100bb, its sibling `cash6max-<depth>bb` for another (`pre_dir`)
    let mut pres: Vec<Pre> = Vec::new();
    for sc in &scs {
        let dir = pre_dir(&pre, sc);
        if !pres.iter().any(|p| p.dir == dir) {
            let sol = solution_io::load(&dir).unwrap_or_else(|_| panic!("preflop solution {} (of {})", dir, sc.id));
            let (seats, stack, blinds) = manifest_table(&dir);
            pres.push(Pre { dir: dir.clone(), sol, seats, stack, blinds });
        }
        let stack = pres.iter().find(|p| p.dir == dir).map(|p| p.stack).unwrap();
        // the 100bb scenarios take `--pre` as they always did; another depth must find a solution of its depth
        assert!(sc.depth == 100 || stack == sc.depth as f64, "{}: {} is a {}bb solution, not {}bb", sc.id, dir, stack, sc.depth);
    }
    let pre_of_sc = |sc: &Scenario| pres.iter().find(|p| p.dir == pre_dir(&pre, sc)).unwrap();
    // made before solving: a scenario whose line the preflop solution does not have stops here, not after hours
    let pre_of: Vec<String> = scs
        .iter()
        .map(|sc| {
            let p = pre_of_sc(sc);
            pre_json(&p.sol, &p.seats, p.stack, p.blinds, sc)
        })
        .collect();
    let mut tasks: Vec<(usize, usize)> = Vec::new();
    for (si, sc) in scs.iter().enumerate() {
        if !only.is_empty() && !only.split(',').any(|x| x == sc.id) {
            continue;
        }
        for fi in from_flop..n_flops.min(FLOPS.len()) {
            if only_flop >= 0 && fi as i32 != only_flop {
                continue;
            }
            tasks.push((si, fi));
        }
    }
    let busy = threads.min(tasks.len()) * solve_threads;
    if busy > std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) {
        eprintln!("warning: {} flops at a time x --solve-threads {} = {} threads, more than the cores of this machine", threads.min(tasks.len()), solve_threads, busy);
    }
    // ranges per scenario
    let ranges: Vec<[Vec<f32>; 2]> = scs.iter().map(|sc| combo_ranges(&pre_of_sc(sc).sol, sc)).collect();
    for (i, sc) in scs.iter().enumerate() {
        let combos = |r: &Vec<f32>| r.iter().sum::<f32>();
        eprintln!("{:<12} {} range {:.0} combos ({:.1}%)  {} range {:.0} combos ({:.1}%)", sc.id, sc.oop_seat, combos(&ranges[i][0]), combos(&ranges[i][0]) / 13.26, sc.ip_seat, combos(&ranges[i][1]), combos(&ranges[i][1]) / 13.26);
    }

    std::fs::create_dir_all(&out).unwrap();
    let index_lock = Mutex::new(());
    // --all-cards: index.json from the stats written so far, of every flop of the scenarios run (also those of earlier
    // runs, e.g. with another --only-flop)
    let indexed: Vec<(usize, usize)> = (0..scs.len())
        .filter(|&si| only.is_empty() || only.split(',').any(|x| x == scs[si].id))
        .flat_map(|si| (0..n_flops.min(FLOPS.len())).map(move |fi| (si, fi)))
        .collect();
    let write_index = || {
        let _guard = index_lock.lock().unwrap();
        let idx = index_json(n_flops, &scs, &only, &ranges, if g1_mode { max_iters } else { iters }, turn_cards, river_cards, &bets_json(&bets), &rake_field, &pre_of, &stats_on_disk(&out, &scs, &indexed));
        write_atomic(&format!("{}/index.json", out), idx.as_bytes());
    };
    if all_cards {
        write_index();
    }
    let next = AtomicUsize::new(0);
    let stats_log = Mutex::new(Vec::<(usize, usize, String)>::new());
    let t0 = Instant::now();
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= tasks.len() {
                    break;
                }
                let (si, fi) = tasks[i];
                let sc = scs[si];
                let dir = format!("{}/{}", out, sc.id);
                if all_cards && stats_on_disk(&out, &scs, &[(si, fi)]).len() == 1 {
                    eprintln!("{} flop {:2} {:<9} already written (skipped)", sc.id, fi, FLOPS[fi]);
                    continue;
                }
                let board: Vec<u8> = FLOPS[fi].split_whitespace().map(card).collect();
                let cfg = Config { pot: sc.pot, stack: sc.stack, bets: bets.clone(), raise_sizes, turn_cards, river_cards, flop_runouts, seed: 11 + fi as u64, rake_pct, rake_cap, ..Config::default() };
                let t = Instant::now();
                let tree = build_tree(&cfg, &board);
                let opts = SolverOptions { threads: solve_threads, update, half_from, fold_suits, ..Default::default() };
                let opts = if g1_mode { SolverOptions { no_average_from: 3, avg_on_demand_from: 2, ..opts } } else { SolverOptions { no_average_from, ..opts } };
                let mut solver = Solver::with_options(&tree, &ranges[si], opts);
                if general_walk {
                    solver.set_river_subtree_walk(false);
                }
                let t_build = t.elapsed().as_secs_f32();
                let n_dec = tree.nodes.iter().filter(|n| matches!(n.kind, PKind::Decision { .. })).count();
                let n_solved = (0..tree.nodes.len()).filter(|&ni| solver.is_solved(ni)).count();
                eprintln!("{} flop {:2} {:<9} built: {} nodes ({} decisions, {} solved), {:.2} GB regret+ssum, {:.1}s, peak RSS {}", sc.id, fi, FLOPS[fi], tree.nodes.len(), n_dec, n_solved, solver.strategy_bytes() as f64 / 1e9, t_build, peak_rss());
                let mut ck = None;
                let mut until = None;
                if all_cards && g1_mode {
                    // looking at G1 every `check_every` iterations; the checkpoint's tag does not name the iteration count
                    if !checkpoint.is_empty() {
                        let new = Checkpoints::new(format!("{}/{}-{}", checkpoint, sc.id, fi), format!("gen_postflop g1 reset_at={}{}", avg_restart, update_tag)).expect("checkpoint directory");
                        ck = Some(Checkpoints { apart: Duration::from_secs_f32(60.0 * checkpoint_minutes), ..new });
                    }
                    let mut log = |m: &str| eprintln!("{} flop {:2} {:<9} {}", sc.id, fi, FLOPS[fi], m);
                    let pot = sc.pot;
                    let mut g1 = |s: &mut Solver| -> f32 {
                        s.finalize_avg();
                        100.0 * checked_exploitability(s) / pot
                    };
                    let info = match run_until(&mut solver, &Looks { reset_at: avg_restart, check_every, max_iters, target: g1_target }, ck.as_ref(), if checkpoint.is_empty() { 0 } else { checkpoint_every }, &mut g1, &mut log) {
                        Ok(info) => info,
                        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => broken(sc.id, fi, &e.to_string()),
                        Err(e) => panic!("checkpoint IO: {}", e),
                    };
                    if info.resumed_from > 0 {
                        eprintln!("{} flop {:2} {:<9} resumed from iteration {}", sc.id, fi, FLOPS[fi], info.resumed_from);
                    }
                    until = Some(info);
                } else if all_cards {
                    // the same iterations (and restart of the average) as the loop below, resumable
                    let plan = Plan::new(iters, avg_from, if checkpoint.is_empty() { 0 } else { checkpoint_every });
                    if !checkpoint.is_empty() {
                        ck = Some(Checkpoints::new(format!("{}/{}-{}", checkpoint, sc.id, fi), format!("gen_postflop {}{}", plan.tag(), update_tag)).expect("checkpoint directory"));
                    }
                    let mut log = |m: &str| eprintln!("{} flop {:2} {:<9} {}", sc.id, fi, FLOPS[fi], m);
                    let info = run_iterations(&mut solver, &plan, ck.as_ref(), None, &mut log).expect("checkpoint IO");
                    if info.resumed_from > 0 {
                        eprintln!("{} flop {:2} {:<9} resumed from iteration {}", sc.id, fi, FLOPS[fi], info.resumed_from);
                    }
                } else {
                    for i in 0..iters {
                        if i == (iters as f32 * avg_from) as u32 && avg_from > 0.0 {
                            solver.reset_average();
                        }
                        solver.iterate();
                    }
                }
                let done_iters = if g1_mode { solver.iters } else { iters };
                let t_iter = (t.elapsed().as_secs_f32() - t_build) / done_iters.max(1) as f32;
                eprintln!("{} flop {:2} {:<9} {} iterations: {:.2} s/iteration, peak RSS {}", sc.id, fi, FLOPS[fi], done_iters, t_iter, peak_rss());
                let expl = if let Some(info) = &until {
                    // the last look was at these iterations
                    info.history.last().expect("a look").1 / 100.0 * sc.pot
                } else {
                    solver.finalize_avg();
                    checked_exploitability(&mut solver)
                };
                if !expl.is_finite() {
                    broken(sc.id, fi, &format!("the exploitability is {}", expl));
                }
                // v3 holds the flop and turn nodes only: with the river's average kept (--g1-target) the river nodes' evaluations
                // would not fit in memory (1.7 million nodes; the process was killed, exit code 137, on a 32 GB machine)
                let ev = if all_cards { solver.evaluate_upstream() } else { solver.evaluate() };
                let (eq_oop, eq_ip) = (solver.range_equity(0), solver.range_equity(1));
                let stats = flop_stats(&tree, &ev, eq_oop, eq_ip, 100.0 * expl / sc.pot);
                std::fs::create_dir_all(&dir).unwrap();
                let bytes = if all_cards {
                    let starts = solver.river_starts().expect("the flop and turn averages");
                    let bytes = export_v3(&tree, &ev, &starts, min_reach);
                    if let Some(info) = &until {
                        // G1 of the strategy that is written (`expl` above: the river's average, on demand), and how it was got
                        let g1 = 100.0 * expl / sc.pot;
                        let reached = g1 <= g1_target;
                        let hist: Vec<String> = info.history.iter().map(|(i, v)| format!("[{},{:.4}]", i, v)).collect();
                        let js = format!(
                            "{{\"target\":{},\"iterations\":{},\"g1Pct\":{:.4},\"reached\":{},\"avgRestart\":{},\"checkEvery\":{},\"resumedFrom\":{},\"secsPerIteration\":{:.2},\"update\":\"{}\",\"looks\":[{}]}}",
                            g1_target, solver.iters, g1, reached, avg_restart, check_every, info.resumed_from, info.secs_per_iter, update.name(), hist.join(",")
                        );
                        write_atomic(&format!("{}/{}.g1.json", dir, fi), js.as_bytes());
                        if !reached {
                            let m = format!("{} flop {} ({}): G1 {:.4}% after {} iterations, target {}%", sc.id, fi, FLOPS[fi], g1, solver.iters, g1_target);
                            eprintln!("{} flop {:2} {:<9} G1 TARGET NOT REACHED: {}", sc.id, fi, FLOPS[fi], m);
                            g1_missed.lock().unwrap().push(m);
                        }
                    }
                    // the file first, then its stats: a flop counts as written once both are there
                    write_atomic(&format!("{}/{}.bin", dir, fi), &bytes);
                    write_atomic(&format!("{}/{}.stats.json", dir, fi), stats.as_bytes());
                    write_index();
                    if let Some(ck) = &ck {
                        ck.clear().expect("remove the checkpoints");
                    }
                    bytes
                } else {
                    stats_log.lock().unwrap().push((si, fi, stats));
                    let bytes = export(&tree, &ev, min_reach);
                    std::fs::write(format!("{}/{}.bin", dir, fi), &bytes).unwrap();
                    bytes
                };
                let msg = format!("{} flop {:2} {:<9} nodes {:4}  expl {:.3} chips ({:.2}% pot)  {:>7} B  {:.0}s  peak RSS {}", sc.id, fi, FLOPS[fi], tree.nodes.len(), expl, 100.0 * expl / sc.pot, bytes.len(), t.elapsed().as_secs_f32(), peak_rss());
                eprintln!("{}", msg);
            });
        }
    });
    // index of what was produced
    if all_cards {
        write_index();
    } else {
        let idx = index_json(n_flops, &scs, &only, &ranges, iters, turn_cards, river_cards, &bets_json(&bets), &rake_field, &pre_of, &stats_log.lock().unwrap());
        std::fs::write(format!("{}/index.json", out), idx).unwrap();
    }
    eprintln!("done in {:.0}s", t0.elapsed().as_secs_f32());
    let missed = g1_missed.lock().unwrap();
    if !missed.is_empty() {
        eprintln!("G1 target not reached by {} flop(s) (written all the same; REFACTOR_PLAN 3-3-7: stop and report):", missed.len());
        for m in missed.iter() {
            eprintln!("  {}", m);
        }
        std::process::exit(3);
    }
    let _ = (class_info as fn(usize) -> _, RANK_CHARS, NUM_CLASSES);
}

#[cfg(test)]
mod tests {
    use super::*;
    use solution_io::{PfAction, PfNode, PfSolution};

    /// a 6-max tree with only the lines the tests follow: UTG/HJ/CO fold, BTN opens 2.5 (or goes all-in),
    /// SB folds, BB calls or 3-bets to 11 and BTN calls; and folds to the SB, who limps, and the BB checks; and a CO
    /// open that BTN and SB fold and BB calls; and the lines of the 3-5 scenarios (REFACTOR_PLAN 3-5): the SB's open to
    /// 3 (BB calls, or 3-bets to 9 and SB calls), the SB's call or 3-bet to 11 of a BTN open (BB folds, BTN calls), HJ
    /// and UTG opens that BB calls, and BTN's 3-bet to 7.5 of a CO open (the blinds fold, CO calls)
    fn tiny() -> PfSolution {
        let a = |kind: u8, to: f32, child: i32| PfAction { kind, to, child };
        let n = |actor: u8, actions: Vec<PfAction>| PfNode { actor, reach: 1.0, chunk: 0, actions };
        PfSolution {
            nodes: vec![
                n(0, vec![a(0, 0.0, 1), a(2, 2.5, 20)]),                   // 0 UTG
                n(1, vec![a(0, 0.0, 2), a(2, 2.5, 16)]),                   // 1 HJ
                n(2, vec![a(0, 0.0, 3), a(2, 2.5, 9)]),                   // 2 CO
                n(3, vec![a(0, 0.0, 7), a(2, 2.5, 4), a(3, 100.0, -1)]), // 3 BTN
                n(4, vec![a(0, 0.0, 5), a(1, 2.5, -1), a(2, 11.0, 14)]), // 4 SB vs open
                n(5, vec![a(0, 0.0, -1), a(1, 2.5, -1), a(2, 11.0, 6)]), // 5 BB vs open
                n(3, vec![a(0, 0.0, -1), a(1, 11.0, -1)]),               // 6 BTN vs 3-bet
                n(4, vec![a(1, 1.0, 8), a(2, 3.0, 12)]),                   // 7 SB unopened
                n(5, vec![a(1, 1.0, -1)]),                                // 8 BB after the limp
                n(3, vec![a(0, 0.0, 10), a(2, 7.5, 25)]),                 // 9 BTN vs a CO open
                n(4, vec![a(0, 0.0, 11)]),                                // 10 SB vs a CO open
                n(5, vec![a(0, 0.0, -1), a(1, 2.5, -1)]),                // 11 BB vs a CO open
                n(5, vec![a(0, 0.0, -1), a(1, 3.0, -1), a(2, 9.0, 13)]), // 12 BB vs the SB's open
                n(4, vec![a(0, 0.0, -1), a(1, 9.0, -1)]),                // 13 SB vs the BB's 3-bet
                n(5, vec![a(0, 0.0, 15)]),                                // 14 BB vs the SB's 3-bet of a BTN open
                n(3, vec![a(0, 0.0, -1), a(1, 11.0, -1)]),               // 15 BTN vs the SB's 3-bet
                n(2, vec![a(0, 0.0, 17)]),                                // 16 CO vs a HJ open
                n(3, vec![a(0, 0.0, 18)]),                                // 17 BTN vs a HJ open
                n(4, vec![a(0, 0.0, 19)]),                                // 18 SB vs a HJ open
                n(5, vec![a(0, 0.0, -1), a(1, 2.5, -1)]),                // 19 BB vs a HJ open
                n(1, vec![a(0, 0.0, 21)]),                                // 20 HJ vs a UTG open
                n(2, vec![a(0, 0.0, 22)]),                                // 21 CO vs a UTG open
                n(3, vec![a(0, 0.0, 23)]),                                // 22 BTN vs a UTG open
                n(4, vec![a(0, 0.0, 24)]),                                // 23 SB vs a UTG open
                n(5, vec![a(0, 0.0, -1), a(1, 2.5, -1)]),                // 24 BB vs a UTG open
                n(4, vec![a(0, 0.0, 26)]),                                // 25 SB vs BTN's 3-bet of a CO open
                n(5, vec![a(0, 0.0, 27)]),                                // 26 BB vs BTN's 3-bet of a CO open
                n(2, vec![a(0, 0.0, -1), a(1, 7.5, -1)]),                // 27 CO vs BTN's 3-bet
            ],
            data: vec![],
        }
    }

    #[test]
    fn lines_use_the_web_position_key_format() {
        let s = tiny();
        let b = (0.5, 1.0);
        assert_eq!(line_key(&s, 6, b, "F-F-F-R2.5-F-C"), ("F-F-F-R2.5-F-C".to_string(), 5));
        assert_eq!(line_key(&s, 6, b, "F-F-F-R2.5"), ("F-F-F-R2.5".to_string(), 3));
        assert_eq!(line_key(&s, 6, b, "F-F-F-R2.5-F-R11"), ("F-F-F-R2.5-F-R11".to_string(), 5));
        assert_eq!(line_key(&s, 6, b, "F-F-F-R2.5-F-R11-C"), ("F-F-F-R2.5-F-R11-C".to_string(), 3));
        assert_eq!(line_key(&s, 6, b, "F-F-F-A100"), ("F-F-F-A100".to_string(), 3));
        // the big blind's call of a limp is a check, whichever of the two the line says
        assert_eq!(line_key(&s, 6, b, "F-F-F-F-C-X"), ("F-F-F-F-C-X".to_string(), 5));
        assert_eq!(line_key(&s, 6, b, "F-F-F-F-C-C"), ("F-F-F-F-C-X".to_string(), 5));
        // amounts are written as the app writes them
        assert_eq!(line_key(&s, 6, b, "F-F-F-R2.50-F-R11.0"), ("F-F-F-R2.5-F-R11".to_string(), 5));
        assert_eq!(key_amount(13.25), "13.25");
        assert_eq!(key_amount(2.2), "2.2");
        // every scenario's lines are written in that form already (`pre` is the line as the scenario names it)
        for sc in SCENARIOS {
            assert_eq!(line_key(&s, 6, b, sc.oop).0, sc.oop, "{}", sc.id);
            assert_eq!(line_key(&s, 6, b, sc.ip).0, sc.ip, "{}", sc.id);
        }
    }

    /// The numbers of the shipped files are places in `FLOPS` (REFACTOR_PLAN 5-14): flops are only added at its end.
    #[test]
    fn the_shipped_flops_keep_their_numbers() {
        let idx = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../web/public/postflop/index.json")).unwrap();
        let list = idx.split("\"flops\":[").nth(1).unwrap().split(']').next().unwrap();
        let shipped: Vec<&str> = list.split(',').map(|f| f.trim().trim_matches('"')).collect();
        assert!(shipped.len() >= 21 && shipped.len() <= FLOPS.len(), "{} shipped, {} in the list", shipped.len(), FLOPS.len());
        assert_eq!(shipped, FLOPS[..shipped.len()]);
    }

    /// No flop twice (also not with other suits: it would be the same solution), and the suits near those of all
    /// flops, 55% two-tone, 40% rainbow, 5% monotone (docs/14 §26; the first 21 had 19 / 71 / 10%).
    #[test]
    fn the_flops_differ_and_have_the_suits_of_real_ones() {
        let boards: Vec<Vec<u8>> = FLOPS.iter().map(|f| f.split_whitespace().map(card).collect()).collect();
        let mut seen = std::collections::HashSet::new();
        let mut suits = [0usize; 4];
        for (f, b) in FLOPS.iter().zip(&boards) {
            assert_eq!(b.len(), 3, "{}", f);
            assert!(b.windows(2).all(|w| w[0] >> 2 >= w[1] >> 2 && w[0] != w[1]), "{}: high card first", f);
            // the smallest of the 24 renamings of the suits
            let mut same = Vec::new();
            for p in 0..256u32 {
                let q = [p & 3, (p >> 2) & 3, (p >> 4) & 3, p >> 6].map(|x| x as u8);
                if (0..4).any(|i| (0..i).any(|j| q[i] == q[j])) {
                    continue;
                }
                let mut x: Vec<u8> = b.iter().map(|&c| (c & !3) | q[(c & 3) as usize]).collect();
                x.sort_unstable();
                same.push(x);
            }
            assert_eq!(same.len(), 24);
            assert!(seen.insert(same.into_iter().min().unwrap()), "{} is in the list twice", f);
            suits[b.iter().map(|c| c & 3).collect::<std::collections::HashSet<_>>().len()] += 1;
        }
        let pct = |n: usize| 100.0 * n as f32 / FLOPS.len() as f32;
        assert!((pct(suits[2]) - 55.0).abs() < 10.0, "two-tone {:.0}%", pct(suits[2]));
        assert!((pct(suits[3]) - 40.0).abs() < 10.0, "rainbow {:.0}%", pct(suits[3]));
        assert!((pct(suits[1]) - 5.0).abs() < 5.0, "monotone {:.0}%", pct(suits[1]));
    }

    #[test]
    fn pre_names_the_seats_and_the_stack() {
        let seats: Vec<String> = ["UTG", "HJ", "CO", "BTN", "SB", "BB"].iter().map(|x| x.to_string()).collect();
        assert_eq!(
            pre_json(&tiny(), &seats, 100.0, (0.5, 1.0), &SCENARIOS[1]),
            r#"{"stack":100,"oopSeat":"BB","ipSeat":"BTN","oopPath":"F-F-F-R2.5-F-R11","ipPath":"F-F-F-R2.5-F-R11-C"}"#
        );
    }
}
