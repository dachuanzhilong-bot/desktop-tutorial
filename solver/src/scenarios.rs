//! The postflop scenarios: where each joins the preflop solution, and the pot and stack at the flop.  One list for
//! `gen_postflop` and the tools that rebuild a scenario from the preflop solution (`measure_exploit`, `size_ev`,
//! `tree_size`); before REFACTOR_PLAN 3-4 each kept a copy.
use crate::postflop::ct;
use crate::solution_io::PfSolution;

pub struct Scenario {
    pub id: &'static str,
    pub title: &'static str,
    /// The OOP / IP player's line through their last preflop action, as a position key (docs/03 "局面キー"): the
    /// player's range is the hands that take that action.  Keys name the raise sizes, so the line leads to the pot
    /// the scenario is solved for whatever other sizes the tree has (two 3-bet sizes since REFACTOR_PLAN 3-4).
    pub oop: &'static str,
    pub ip: &'static str,
    pub pot: f32,
    pub stack: f32,
    pub oop_seat: &'static str,
    pub ip_seat: &'static str,
    /// the stack depth (bb) of the preflop solution the lines are cut from: `pre_dir` (REFACTOR_PLAN 3-5)
    pub depth: u32,
}

pub const SCENARIOS: &[Scenario] = &[
    Scenario { id: "srp-btn-bb", title: "BTN open / BB call", oop: "F-F-F-R2.5-F-C", ip: "F-F-F-R2.5", pot: 5.5, stack: 97.5, oop_seat: "BB", ip_seat: "BTN", depth: 100 },
    Scenario {
        id: "3bp-btn-bb",
        title: "BTN open / BB 3-bet / BTN call",
        oop: "F-F-F-R2.5-F-R11",
        ip: "F-F-F-R2.5-F-R11-C",
        pot: 22.5,
        stack: 89.0,
        oop_seat: "BB",
        ip_seat: "BTN",
        depth: 100,
    },
    Scenario { id: "srp-co-bb", title: "CO open / BB call", oop: "F-F-R2.5-F-F-C", ip: "F-F-R2.5", pot: 5.5, stack: 97.5, oop_seat: "BB", ip_seat: "CO", depth: 100 },
    // REFACTOR_PLAN 3-5 (docs/14 §23-5, the owner's choice of 2026-12-05): seven at 100bb and the two single raised
    // pots at 40bb, moved here from `CANDIDATES` with the 3-5 data (2026-12-14), in the order the shipped index.json
    // has them.  Pots: the two players' bets and the blinds of the players who folded.
    // SB opens to 3, BB calls: SB is out of position
    Scenario { id: "srp-sb-bb", title: "SB open / BB call", oop: "F-F-F-F-R3", ip: "F-F-F-F-R3-C", pot: 6.0, stack: 97.0, oop_seat: "SB", ip_seat: "BB", depth: 100 },
    // BTN opens, SB calls, BB folds
    Scenario { id: "srp-btn-sb", title: "BTN open / SB call", oop: "F-F-F-R2.5-C", ip: "F-F-F-R2.5", pot: 6.0, stack: 97.5, oop_seat: "SB", ip_seat: "BTN", depth: 100 },
    Scenario { id: "srp-hj-bb", title: "HJ open / BB call", oop: "F-R2.5-F-F-F-C", ip: "F-R2.5", pot: 5.5, stack: 97.5, oop_seat: "BB", ip_seat: "HJ", depth: 100 },
    Scenario { id: "srp-utg-bb", title: "UTG open / BB call", oop: "R2.5-F-F-F-F-C", ip: "R2.5", pot: 5.5, stack: 97.5, oop_seat: "BB", ip_seat: "UTG", depth: 100 },
    // CO opens, BTN 3-bets to 7.5, the blinds fold, CO calls
    Scenario {
        id: "3bp-co-btn",
        title: "CO open / BTN 3-bet / CO call",
        oop: "F-F-R2.5-R7.5-F-F-C",
        ip: "F-F-R2.5-R7.5",
        pot: 16.5,
        stack: 92.5,
        oop_seat: "CO",
        ip_seat: "BTN",
        depth: 100,
    },
    // BTN opens, SB 3-bets to 11, BB folds, BTN calls
    Scenario {
        id: "3bp-btn-sb",
        title: "BTN open / SB 3-bet / BTN call",
        oop: "F-F-F-R2.5-R11",
        ip: "F-F-F-R2.5-R11-F-C",
        pot: 23.0,
        stack: 89.0,
        oop_seat: "SB",
        ip_seat: "BTN",
        depth: 100,
    },
    // SB opens to 3, BB 3-bets to 9, SB calls
    Scenario { id: "3bp-sb-bb", title: "SB open / BB 3-bet / SB call", oop: "F-F-F-F-R3-R9-C", ip: "F-F-F-F-R3-R9", pot: 18.0, stack: 91.0, oop_seat: "SB", ip_seat: "BB", depth: 100 },
    // the shipped single raised pots at 40bb (the 40bb solution has no 3-bet that is called: docs/14 §23-3). The app
    // names a scenario from its `pre` (web/src/lib/postflop/scenarioGroups.ts), not from this title
    Scenario { id: "srp-btn-bb-40bb", title: "BTN open / BB call (40bb)", oop: "F-F-F-R2.5-F-C", ip: "F-F-F-R2.5", pot: 5.5, stack: 37.5, oop_seat: "BB", ip_seat: "BTN", depth: 40 },
    Scenario { id: "srp-co-bb-40bb", title: "CO open / BB call (40bb)", oop: "F-F-R2.5-F-F-C", ip: "F-F-R2.5", pot: 5.5, stack: 37.5, oop_seat: "BB", ip_seat: "CO", depth: 40 },
];

/// Scenarios that tools can solve and measure (`by_id`, and `gen_postflop` when `--scenario` names one) but the shipped
/// index.json does not have.  Empty since the 3-5 data (REFACTOR_PLAN 3-5) moved its nine candidates into `SCENARIOS`.
pub const CANDIDATES: &[Scenario] = &[];

/// the scenario (or candidate) with this id
pub fn by_id(id: &str) -> Option<&'static Scenario> {
    SCENARIOS.iter().chain(CANDIDATES).find(|s| s.id == id)
}

/// The raw preflop solution a scenario is cut from, given `pre`, the 100bb one (the tools' `--pre`): `pre` itself for a
/// 100bb scenario, its sibling `cash6max-<depth>bb` for another depth (`pc.sh` unpacks both into `out/pre/`).
pub fn pre_dir(pre: &str, sc: &Scenario) -> String {
    if sc.depth == 100 {
        return pre.to_string();
    }
    std::path::Path::new(pre).with_file_name(format!("cash6max-{}bb", sc.depth)).to_string_lossy().into_owned()
}

/// class weights (169, `row * 13 + col`) -> combo weights (1,326, in the order of `ct().cards`)
pub fn expand(class_range: &[f32]) -> Vec<f32> {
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

/// the class range (weight x frequency, 169) of the hands that take the last action of the line `key`
pub fn class_range(sol: &PfSolution, key: &str) -> Vec<f32> {
    let (node, ai) = sol.line_end(key).unwrap_or_else(|| panic!("the preflop solution has no line {}", key));
    sol.range_at(node, ai).unwrap_or_else(|| panic!("the preflop solution has no range at {}", key))
}

/// The range that a line's flops are measured with (REFACTOR_PLAN 6-11; None if the solution has no such line): the hands that take its last
/// action, and if that is a raise those that raise to another size there too: hardly anybody may use one of them, and they are one range to the
/// solver (`engine::Added`)
pub fn range_to_measure(sol: &PfSolution, key: &str) -> Option<Vec<f32>> {
    const RAISE: u8 = 2;
    let (node, ai) = sol.line_end(key)?;
    let kinds: Vec<u8> = sol.nodes[node as usize].actions.iter().map(|a| a.kind).collect();
    let mut range = vec![0f32; 169];
    for (i, &kind) in kinds.iter().enumerate() {
        if i == ai || (kind == RAISE && kinds[ai] == RAISE) {
            range.iter_mut().zip(sol.range_at(node, i)?).for_each(|(all, r)| *all += r);
        }
    }
    Some(range)
}

/// the combo ranges [OOP, IP] of a scenario, cut out of the preflop solution
pub fn combo_ranges(sol: &PfSolution, sc: &Scenario) -> [Vec<f32>; 2] {
    [expand(&class_range(sol, sc.oop)), expand(&class_range(sol, sc.ip))]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::solution_io::{key_token_matches, PfAction, PfData, PfNode};
    use std::collections::HashMap;

    /// UTG/HJ/CO fold, BTN opens 2.5 (or goes all-in), SB folds, BB calls or 3-bets to 9 or 11, BTN calls either.
    /// Every node has data: hand h takes action h % na.
    fn tiny() -> PfSolution {
        let a = |kind: u8, to: f32, child: i32| PfAction { kind, to, child };
        let n = |actor: u8, actions: Vec<PfAction>| PfNode { actor, reach: 1.0, chunk: 0, actions };
        let nodes = vec![
            n(0, vec![a(0, 0.0, 1)]),                                                 // 0 UTG
            n(1, vec![a(0, 0.0, 2)]),                                                 // 1 HJ
            n(2, vec![a(0, 0.0, 3)]),                                                 // 2 CO
            n(3, vec![a(0, 0.0, -1), a(2, 2.5, 4), a(3, 100.0, -1)]),                // 3 BTN
            n(4, vec![a(0, 0.0, 5)]),                                                 // 4 SB vs open
            n(5, vec![a(0, 0.0, -1), a(1, 2.5, -1), a(2, 9.0, 6), a(2, 11.0, 7)]),   // 5 BB vs open
            n(3, vec![a(0, 0.0, -1), a(1, 9.0, -1)]),                                // 6 BTN vs the small 3-bet
            n(3, vec![a(0, 0.0, -1), a(1, 11.0, -1)]),                               // 7 BTN vs the 3-bet to 11
        ];
        let mut map = HashMap::new();
        for (id, node) in nodes.iter().enumerate() {
            let na = node.actions.len();
            let mut freq = vec![0f32; na * 169];
            for h in 0..169 {
                freq[(h % na) * 169 + h] = 1.0;
            }
            map.insert(id as u32, PfData { na, weight: vec![1.0; 169], freq, ev: vec![0.0; na * 169] });
        }
        PfSolution { nodes, data: vec![map] }
    }

    #[test]
    fn a_line_names_its_raise_sizes_so_a_second_3_bet_size_does_not_move_the_3_bet_pot() {
        let s = tiny();
        assert_eq!(s.line_end("F-F-F-R2.5-F-C"), Some((5, 1)));
        assert_eq!(s.line_end("F-F-F-R2.5"), Some((3, 1)));
        assert_eq!(s.line_end("F-F-F-A100"), Some((3, 2)));
        // the 3-bet to 11 is the fourth action, after the 3-bet to 9 ("R" alone took the first raise)
        assert_eq!(s.line_end("F-F-F-R2.5-F-R11"), Some((5, 3)));
        assert_eq!(s.line_end("F-F-F-R2.5-F-R9"), Some((5, 2)));
        assert_eq!(s.line_end("F-F-F-R2.5-F-R11-C"), Some((7, 1)));
        assert_eq!(s.line_end("F-F-F-R2.5-F-R9-C"), Some((6, 1)));
        assert_eq!(s.find("FFFRFR"), Some(6));
        // sizes the tree does not have, lines past a terminal action, malformed keys
        assert_eq!(s.line_end("F-F-F-R2.5-F-R10"), None);
        assert_eq!(s.line_end("F-F-F-R2.5-F-C-C"), None);
        assert_eq!(s.line_end("F-F-F-R"), None);
        assert_eq!(s.line_end(""), None);
        // the range of a line is the hands that take its last action
        let r = class_range(&s, "F-F-F-R2.5-F-R11");
        assert_eq!((0..169).filter(|&h| r[h] > 0.0).collect::<Vec<_>>(), (0..169).filter(|h| h % 4 == 3).collect::<Vec<_>>());
    }

    /// REFACTOR_PLAN 6-11: only lines that are played are worth measuring
    #[test]
    fn how_often_a_line_is_played_counts_the_combos_of_its_last_action() {
        let mut s = tiny();
        s.nodes[5].reach = 0.25;
        let combos = |c: usize| if c / 13 == c % 13 { 6.0 } else if c / 13 < c % 13 { 4.0 } else { 12.0 };
        // every fourth class takes the last of the big blind's four actions; half as many of its hands get there
        let of = |takes: &dyn Fn(usize) -> f32| (0..169).map(|c| combos(c) * takes(c)).sum::<f32>();
        let want = 0.25 * of(&|c| (c % 4 == 3) as u8 as f32) / 1326.0;
        assert!((s.played("F-F-F-R2.5-F-R11").unwrap() - want).abs() < 1e-6);
        s.data[0].get_mut(&5).unwrap().weight = (0..169).map(|c| if c % 4 == 3 { 0.5 } else { 1.0 }).collect();
        let want = 0.25 * of(&|c| 0.5 * (c % 4 == 3) as u8 as f32) / of(&|c| if c % 4 == 3 { 0.5 } else { 1.0 });
        assert!((s.played("F-F-F-R2.5-F-R11").unwrap() - want).abs() < 1e-6);
        assert_eq!(s.played("F-F-F-R2.5-F-R10"), None);
    }

    /// REFACTOR_PLAN 6-11: hardly anybody 3-bets to 9, and who does says nothing about the pots of that size
    #[test]
    fn the_flops_of_a_raise_are_measured_with_all_its_sizes() {
        let s = tiny();
        let hands = |key: &str| {
            let r = range_to_measure(&s, key).unwrap();
            assert!(r.iter().all(|&x| x == 0.0 || x == 1.0));
            (0..169).filter(|&h| r[h] > 0.0).collect::<Vec<_>>()
        };
        let every = |n: usize, of: &[usize]| (0..169).filter(|h| of.contains(&(h % n))).collect::<Vec<_>>();
        assert_eq!(hands("F-F-F-R2.5-F-R9"), every(4, &[2, 3]));
        assert_eq!(hands("F-F-F-R2.5-F-R11"), every(4, &[2, 3]));
        assert_eq!(hands("F-F-F-R2.5-F-C"), every(4, &[1]));
        // an all-in is no size of the open: no bet follows it
        assert_eq!(hands("F-F-F-R2.5"), every(3, &[1]));
        assert!(range_to_measure(&s, "F-F-F-R3").is_none());
    }

    #[test]
    fn key_tokens_compare_amounts_at_a_cent() {
        assert!(key_token_matches(2, 13.25, "R13.25"));
        assert!(key_token_matches(2, 2.2, "R2.2"));
        assert!(key_token_matches(2, 11.0, "R11"));
        assert!(key_token_matches(3, 100.0, "A100"));
        assert!(key_token_matches(1, 1.0, "X") && key_token_matches(1, 2.5, "C") && key_token_matches(0, 0.0, "F"));
        assert!(!key_token_matches(2, 11.0, "R11.5") && !key_token_matches(2, 11.0, "A11") && !key_token_matches(3, 11.0, "R11"));
        assert!(!key_token_matches(0, 0.0, "F1") && !key_token_matches(1, 2.5, "C2.5") && !key_token_matches(2, 2.5, "R"));
    }

    #[test]
    fn every_scenario_is_found_by_its_id() {
        for sc in SCENARIOS {
            assert_eq!(by_id(sc.id).map(|s| s.title), Some(sc.title));
            // the IP line of a single raised pot is the open; the OOP line extends it
            assert!(sc.oop.starts_with(sc.ip) || sc.ip.starts_with(sc.oop), "{}", sc.id);
        }
        assert!(by_id("nope").is_none());
    }

    #[test]
    fn the_3_5_scenarios_are_shipped_scenarios() {
        for sc in SCENARIOS {
            assert!(sc.pot > 0.0 && sc.stack > 0.0 && sc.oop_seat != sc.ip_seat, "{}", sc.id);
            // each player has put in (pot - dead blinds) / 2 of the depth: the stack behind is depth less that
            let dead = sc.pot - 2.0 * (sc.depth as f32 - sc.stack);
            assert!((0.0..=1.5).contains(&dead), "{}: pot {} and stack {} at {}bb", sc.id, sc.pot, sc.stack, sc.depth);
        }
        // the 3-5 choice (docs/14 §23-5): the three of before, seven more at 100bb and two at 40bb, all shipped
        assert!(CANDIDATES.is_empty());
        assert_eq!(SCENARIOS.len(), 12);
        assert_eq!(SCENARIOS.iter().filter(|s| s.depth == 100).count(), 10);
        assert_eq!(SCENARIOS.iter().filter(|s| s.depth == 40).map(|s| s.id).collect::<Vec<_>>(), ["srp-btn-bb-40bb", "srp-co-bb-40bb"]);
        // the order of the shipped index.json (gen_postflop writes SCENARIOS in order)
        assert_eq!(
            SCENARIOS.iter().map(|s| s.id).collect::<Vec<_>>(),
            ["srp-btn-bb", "3bp-btn-bb", "srp-co-bb", "srp-sb-bb", "srp-btn-sb", "srp-hj-bb", "srp-utg-bb", "3bp-co-btn", "3bp-btn-sb", "3bp-sb-bb", "srp-btn-bb-40bb", "srp-co-bb-40bb"]
        );
        let mut ids: Vec<&str> = SCENARIOS.iter().map(|s| s.id).collect();
        let n = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), n, "ids are unique");
    }

    #[test]
    fn a_scenario_at_another_depth_is_cut_from_the_sibling_preflop_solution() {
        let pre = "out/pre/cash6max-100bb";
        assert_eq!(pre_dir(pre, &SCENARIOS[0]), pre);
        assert_eq!(pre_dir(pre, by_id("srp-btn-bb-40bb").unwrap()), "out/pre/cash6max-40bb");
        assert_eq!(pre_dir("out/pre/cash6max-100bb/", by_id("srp-co-bb-40bb").unwrap()), "out/pre/cash6max-40bb");
    }
}
