//! Suits that are alike (REFACTOR_PLAN 6-1, `docs/14` §27).
//!
//! Two suits that hold the same ranks on the flop can change places without changing the game: on As Qs 8h, clubs and
//! diamonds are alike, so the 5c turn is the 5d turn with the two suits changed, hand by hand.  A tree that deals every
//! card holds both.  This module finds the cards of its chance nodes that are such mirror images of an earlier card;
//! `Solver` (`SolverOptions::fold_suits`) then keeps no regrets for their subtrees and walks only the earlier card's,
//! adding its values once more with the hands' suits changed for every image.
//!
//! * The suit permutations used are those that keep the flop (as a set of cards) and both starting ranges; under a turn
//!   card, those of them that also keep the turn card.  A two-tone flop has 36 turns instead of 49 and 1,429 (turn,
//!   river) pairs instead of 2,352, a monotone one 23 and 675, a rainbow one nothing unless it is paired.
//! * It is the same game, not an approximation: with equal regrets for hands that are alike (all zero at the start), an
//!   iteration gives them equal values, so the images' subtrees would hold the images of the solved ones' regrets.
//!   Rounding would break the ties, so the walk gives hands that are alike on a flop or turn board their mean value
//!   wherever values enter the flop and turn nodes (`Suits::even_out`).
//! * The tree itself stays whole: node numbers, fingerprints and the files written are those of the full tree, and the
//!   averages and evaluations of the images are filled in from the solved nodes (`Suits::each_image`).
use crate::postflop::{ct, mask_of, PKind, Tree, NC};
use std::collections::HashMap;

/// a permutation of the suits (`c d h s`): the suit each becomes
type Perm = [u8; 4];

fn moved(perm: Perm, card: u8) -> u8 {
    card & !3 | perm[(card & 3) as usize]
}

fn moved_set(perm: Perm, cards: &[u8]) -> u64 {
    cards.iter().fold(0, |m, &c| m | 1 << moved(perm, c))
}

/// The permutations of the suits, the identity first.
fn perms() -> Vec<Perm> {
    let mut out = Vec::with_capacity(24);
    for x in 0..256u32 {
        let p = [(x >> 6 & 3) as u8, (x >> 4 & 3) as u8, (x >> 2 & 3) as u8, (x & 3) as u8];
        if p.iter().fold(0, |m, &s| m | 1 << s) == 15 {
            out.push(p);
        }
    }
    out
}

/// A card of a chance node that is a mirror image of another: its child's number, and the map from the hands under the
/// other card to the hands under this one (`Suits::hands`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Image {
    pub(crate) child: u32,
    pub(crate) map: u32,
}

/// The suits of a tree that are alike (see the module documentation).
pub(crate) struct Suits {
    /// the permutations that keep the flop and the ranges, the identity first
    perms: Vec<Perm>,
    /// per permutation: the hand each hand becomes
    maps: Vec<Vec<u16>>,
    /// by the board of a chance node: per child, the images of its card (`None`: its card is an image itself)
    folds: HashMap<u64, Vec<Option<Vec<Image>>>>,
    /// by the board of a flop or turn node: the classes of hands that are alike, those of two hands and more
    alike: HashMap<u64, Vec<Vec<u16>>>,
    /// per node: it is in the subtree of an image, so it is not solved
    image: Vec<bool>,
}

impl Suits {
    /// `None` if nothing can be folded: the suits all differ (on the flop or in the starting ranges `prior`), or the tree
    /// does not deal every card (a sample is not kept by a change of the suits).
    pub(crate) fn new(tree: &Tree, prior: &[Vec<f32>; 2]) -> Option<Suits> {
        let cfg = &tree.cfg;
        let every_card = cfg.river_cards >= 48 && (tree.board.len() == 4 || cfg.turn_cards >= 49 && cfg.flop_runouts >= 1176);
        if tree.board.len() > 4 || !every_card {
            return None;
        }
        let hands = |p: Perm| ct().cards.iter().map(|&(a, b)| ct().index(moved(p, a), moved(p, b)) as u16).collect::<Vec<_>>();
        let keeps = |map: &[u16]| prior.iter().all(|r| map.iter().zip(r).all(|(&to, &x)| r[to as usize].to_bits() == x.to_bits()));
        let (perms, maps): (Vec<Perm>, Vec<Vec<u16>>) =
            perms().into_iter().filter(|&p| moved_set(p, &tree.board) == mask_of(&tree.board)).map(|p| (p, hands(p))).filter(|(_, map)| keeps(map)).unzip();
        if perms.len() < 2 {
            return None;
        }
        let mut s = Suits { perms, maps, folds: HashMap::new(), alike: HashMap::new(), image: vec![true; tree.nodes.len()] };
        s.visit(tree, 0);
        Some(s)
    }

    /// Finds the images under node `i`, a node that is solved.
    fn visit(&mut self, tree: &Tree, i: usize) {
        self.image[i] = false;
        let node = &tree.nodes[i];
        let board = mask_of(&node.board);
        // the permutations that keep each card dealt so far
        let keep = |s: &Suits| (0..s.perms.len()).filter(|&g| node.board[tree.board.len()..].iter().all(|&c| moved(s.perms[g], c) == c)).collect::<Vec<_>>();
        if node.board.len() < 5 && !self.alike.contains_key(&board) {
            let keep = keep(self);
            let mut classes: Vec<Vec<u16>> = Vec::new();
            for h in 0..NC as u16 {
                let mut class: Vec<u16> = keep.iter().map(|&g| self.maps[g][h as usize]).collect();
                class.sort_unstable();
                class.dedup();
                if class.len() > 1 && class[0] == h {
                    classes.push(class);
                }
            }
            self.alike.insert(board, classes);
        }
        match &node.kind {
            PKind::Decision { children, .. } => children.iter().for_each(|&c| self.visit(tree, c as usize)),
            PKind::Chance { cards, children, .. } => {
                if !self.folds.contains_key(&board) {
                    let keep = keep(self);
                    let mut fold: Vec<Option<Vec<Image>>> = vec![Some(Vec::new()); cards.len()];
                    for (j, &c) in cards.iter().enumerate() {
                        for &g in &keep {
                            let to = cards.iter().position(|&x| x == moved(self.perms[g], c)).expect("every card is dealt");
                            if fold[j].is_some() && to > j && fold[to].take().is_some() {
                                fold[j].as_mut().expect("solved").push(Image { child: to as u32, map: g as u32 });
                            }
                        }
                    }
                    self.folds.insert(board, fold);
                }
                for (j, &c) in children.iter().enumerate() {
                    if self.folds[&board][j].is_some() {
                        self.visit(tree, c as usize);
                    }
                }
            }
            _ => {}
        }
    }

    /// Per child of a chance node on `board` (a node that is solved): the images of its card, or `None` if it is an image
    /// itself.
    pub(crate) fn fold(&self, board: &[u8]) -> &[Option<Vec<Image>>] {
        &self.folds[&mask_of(board)]
    }

    /// `v` (blocks of 1,326: a range, or a strategy action by action) with every hand's values moved to the hand it becomes
    pub(crate) fn moved(map: &[u16], v: &[f32]) -> Vec<f32> {
        let mut out = vec![0f32; v.len()];
        for (dst, src) in out.as_chunks_mut::<NC>().0.iter_mut().zip(v.as_chunks::<NC>().0) {
            map.iter().zip(src).for_each(|(&to, &x)| dst[to as usize] = x);
        }
        out
    }

    /// the hand each hand becomes in the map of an `Image`
    pub(crate) fn hands(&self, map: u32) -> &[u16] {
        &self.maps[map as usize]
    }

    /// the card a card becomes in the map of an `Image`
    pub(crate) fn card(&self, map: u32, card: u8) -> u8 {
        moved(self.perms[map as usize], card)
    }

    /// The share of the cards dealt on `board` that are solved (1 on a river board, where none is).
    pub(crate) fn solved_share(&self, board: &[u8]) -> f32 {
        self.folds.get(&mask_of(board)).map_or(1.0, |f| f.iter().flatten().count() as f32 / f.len() as f32)
    }

    /// is the node in the subtree of an image, i.e. not solved
    pub(crate) fn is_image(&self, node: usize) -> bool {
        self.image[node]
    }

    /// Gives the hands that are alike on `board` (of a flop or turn node that is solved) their mean value.
    pub(crate) fn even_out(&self, board: &[u8], v: &mut [f32]) {
        for class in &self.alike[&mask_of(board)] {
            let mean = class.iter().map(|&h| v[h as usize]).sum::<f32>() / class.len() as f32;
            class.iter().for_each(|&h| v[h as usize] = mean);
        }
    }

    /// Calls `copy(from, to, hands)` for every node `to` that is an image, on the streets before `below`: node `to` is
    /// node `from` with every hand `h` become `hands[h]`.  `from` is solved, or has been a `to` before.
    pub(crate) fn each_image(&self, tree: &Tree, below: u8, copy: &mut dyn FnMut(usize, usize, &[u16])) {
        self.images_under(tree, 0, below, copy);
    }

    fn images_under(&self, tree: &Tree, i: usize, below: u8, copy: &mut dyn FnMut(usize, usize, &[u16])) {
        let node = &tree.nodes[i];
        match &node.kind {
            PKind::Decision { children, .. } if node.street < below => children.iter().for_each(|&c| self.images_under(tree, c as usize, below, copy)),
            PKind::Chance { children, .. } if node.street + 1 < below => {
                for (images, &c) in self.fold(&node.board).iter().zip(children) {
                    let Some(images) = images else { continue };
                    self.images_under(tree, c as usize, below, copy);
                    for im in images {
                        self.copy_subtree(tree, c as usize, children[im.child as usize] as usize, im.map, below, copy);
                    }
                }
            }
            _ => {}
        }
    }

    /// `copy` for the subtree of `b`, the image of `a`'s under `map`
    fn copy_subtree(&self, tree: &Tree, a: usize, b: usize, map: u32, below: u8, copy: &mut dyn FnMut(usize, usize, &[u16])) {
        copy(a, b, self.hands(map));
        match (&tree.nodes[a].kind, &tree.nodes[b].kind) {
            (PKind::Decision { children: x, .. }, PKind::Decision { children: y, .. }) => {
                assert_eq!(x.len(), y.len(), "the subtrees have the same lines");
                x.iter().zip(y).for_each(|(&c, &d)| self.copy_subtree(tree, c as usize, d as usize, map, below, copy));
            }
            (PKind::Chance { cards: ca, children: x, .. }, PKind::Chance { cards: cb, children: y, .. }) if tree.nodes[a].street + 1 < below => {
                for (&c, &from) in ca.iter().zip(x) {
                    let to = cb.iter().position(|&d| d == self.card(map, c)).expect("every card is dealt");
                    self.copy_subtree(tree, from as usize, y[to] as usize, map, below, copy);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::postflop::{build_tree, Config};
    use crate::scenarios::expand;

    fn card(s: &str) -> u8 {
        let b = s.as_bytes();
        let r = b"23456789TJQKA".iter().position(|&x| x == b[0]).unwrap() as u8;
        let su = b"cdhs".iter().position(|&x| x == b[1]).unwrap() as u8;
        r * 4 + su
    }
    fn cards(s: &str) -> Vec<u8> {
        s.split_whitespace().map(card).collect()
    }
    fn hand(a: &str, b: &str) -> u16 {
        ct().index(card(a), card(b)) as u16
    }

    /// a tree that deals every card, with as few lines as there can be (check / check on the flop and turn)
    fn every_card(board: &str) -> Tree {
        let cfg = Config { pot: 6.0, stack: 9.0, bets: [vec![], vec![], vec![]], raise_sizes: [false; 3], turn_cards: 49, river_cards: 48, flop_runouts: 1176, ..Config::default() };
        build_tree(&cfg, &cards(board))
    }

    /// ranges of hand classes with weights of their own
    fn class_ranges() -> [Vec<f32>; 2] {
        let one = |seed: usize| expand(&(0..169).map(|c| ((c * 37 + seed) % 11) as f32 / 10.0).collect::<Vec<_>>());
        [one(3), one(8)]
    }

    /// (turn cards solved, (turn, river) pairs solved) of the first chance node's subtree
    fn solved(tree: &Tree, suits: &Suits) -> (usize, usize) {
        let ni = tree.nodes.iter().position(|n| matches!(n.kind, PKind::Chance { .. })).unwrap();
        let PKind::Chance { children, .. } = &tree.nodes[ni].kind else { unreachable!() };
        let mut pairs = 0;
        let turns: Vec<usize> = (0..children.len()).filter(|&i| suits.fold(&tree.nodes[ni].board)[i].is_some()).collect();
        for &i in &turns {
            let (from, to) = (children[i] as usize, children.get(i + 1).map_or(tree.nodes.len(), |&c| c as usize));
            let river = (from..to).find(|&j| matches!(tree.nodes[j].kind, PKind::Chance { .. })).unwrap();
            pairs += suits.fold(&tree.nodes[river].board).iter().flatten().count();
        }
        (turns.len(), pairs)
    }

    #[test]
    fn a_flop_has_as_many_turns_and_rivers_as_its_suits_leave() {
        for (flop, want) in [
            ("As Qs 8h", (36, 1429)), // two-tone: clubs and diamonds are alike
            ("Ts 8s 5s", (23, 675)),  // monotone: the three others are alike
            ("8c 8d 3s", (37, 1476)), // paired rainbow: the pair's suits are alike
            ("9h 9s 4h", (36, 1429)), // paired two-tone: as two-tone
        ] {
            let tree = every_card(flop);
            let suits = Suits::new(&tree, &class_ranges()).expect("suits that are alike");
            assert_eq!(solved(&tree, &suits), want, "{}", flop);
        }
        assert!(Suits::new(&every_card("As 7d 2c"), &class_ranges()).is_none(), "the suits of a rainbow flop all differ");
    }

    #[test]
    fn every_card_is_solved_or_the_image_of_one_that_is() {
        let tree = every_card("Ts 8s 5s");
        let suits = Suits::new(&tree, &class_ranges()).unwrap();
        let mut seen = 0;
        for (i, n) in tree.nodes.iter().enumerate() {
            let PKind::Chance { cards, children, .. } = &n.kind else { continue };
            if suits.is_image(i) {
                continue; // below an image: never walked
            }
            seen += 1;
            let mut times = vec![0; cards.len()];
            for (j, &c) in cards.iter().enumerate() {
                let Some(images) = &suits.fold(&n.board)[j] else { continue };
                assert!(!suits.is_image(children[j] as usize));
                times[j] += 1;
                for im in images {
                    let c2 = suits.card(im.map, c);
                    assert_eq!(c2, cards[im.child as usize], "the image is the other card's child");
                    assert!((im.child as usize) > j, "the first of the cards that are alike is the one solved");
                    assert!(suits.is_image(children[im.child as usize] as usize));
                    times[im.child as usize] += 1;
                    // the map keeps the board and moves a hand's cards as it moves the card
                    let mut b: Vec<u8> = n.board.iter().map(|&x| suits.card(im.map, x)).collect();
                    b.sort();
                    let mut want = n.board.clone();
                    want.sort();
                    assert_eq!(b, want);
                }
            }
            assert!(times.iter().all(|&t| t == 1), "node {}: {:?}", i, times);
        }
        assert_eq!(seen, 1 + 23, "the flop's chance node and one under each turn card solved");
    }

    #[test]
    fn a_map_of_the_hands_changes_their_suits() {
        let tree = every_card("As Qs 8h");
        let suits = Suits::new(&tree, &class_ranges()).unwrap();
        let ni = tree.nodes.iter().position(|n| matches!(n.kind, PKind::Chance { .. })).unwrap();
        let PKind::Chance { cards, .. } = &tree.nodes[ni].kind else { unreachable!() };
        let five = cards.iter().position(|&c| c == card("5d")).unwrap();
        let images = suits.fold(&tree.nodes[ni].board)[five].as_ref().expect("the diamond comes first");
        assert_eq!(images.len(), 1);
        assert_eq!(cards[images[0].child as usize], card("5c"));
        let map = suits.hands(images[0].map);
        for (a, b) in [(hand("Kd", "Qd"), hand("Kc", "Qc")), (hand("Kd", "Qh"), hand("Kc", "Qh")), (hand("Ah", "Js"), hand("Ah", "Js")), (hand("7c", "7d"), hand("7c", "7d"))] {
            assert_eq!((map[a as usize], map[b as usize]), (b, a));
        }
        let mut all = map.to_vec();
        all.sort();
        assert!(all.iter().enumerate().all(|(i, &h)| i == h as usize), "a permutation of the hands");
    }

    #[test]
    fn hands_that_are_alike_get_their_mean() {
        let tree = every_card("As Qs 8h");
        let suits = Suits::new(&tree, &class_ranges()).unwrap();
        let v: Vec<f32> = (0..NC).map(|h| ((h * 7919) % 1000) as f32 / 8.0).collect();
        // the flop, and a turn that keeps clubs and diamonds alike
        for board in ["As Qs 8h", "As Qs 8h 5s"] {
            let mut w = v.clone();
            suits.even_out(&cards(board), &mut w);
            let (kd, kc) = (hand("Kd", "Qd") as usize, hand("Kc", "Qc") as usize);
            assert_eq!((w[kd], w[kc]), ((v[kd] + v[kc]) / 2.0, (v[kd] + v[kc]) / 2.0));
            for same in [hand("Ah", "Js"), hand("7c", "7d")] {
                assert_eq!(w[same as usize], v[same as usize]);
            }
            let sum = |x: &[f32]| x.iter().map(|&y| y as f64).sum::<f64>();
            assert_eq!(sum(&w), sum(&v));
        }
        // a club or a diamond on the turn tells them apart
        let mut w = v.clone();
        suits.even_out(&cards("As Qs 8h 5d"), &mut w);
        assert_eq!(w, v);
    }

    #[test]
    fn ranges_or_cards_that_tell_the_suits_apart_leave_the_tree_as_it_is() {
        let tree = every_card("As Qs 8h");
        // one hand with a weight of its own
        let mut ranges = class_ranges();
        ranges[1][hand("Kd", "Qd") as usize] += 0.25;
        assert!(Suits::new(&tree, &ranges).is_none());
        // on the other side of the ranges the same change keeps them alike
        ranges[1][hand("Kc", "Qc") as usize] += 0.25;
        assert!(Suits::new(&tree, &ranges).is_some());
        // a sample of the cards is not kept by a change of the suits
        for (turn_cards, river_cards, flop_runouts) in [(48, 48, 1176), (49, 47, 1176), (49, 48, 1175)] {
            let cfg = Config { turn_cards, river_cards, flop_runouts, ..tree.cfg.clone() };
            assert!(Suits::new(&build_tree(&cfg, &tree.board), &class_ranges()).is_none());
        }
        // a river tree deals nothing
        assert!(Suits::new(&build_tree(&tree.cfg, &cards("As Qs 8h 5d 2s")), &class_ranges()).is_none());
    }

    #[test]
    fn a_turn_tree_folds_its_rivers() {
        let suits = |b: &str| Suits::new(&every_card(b), &class_ranges()).map(|s| s.fold(&cards(b)).iter().flatten().count());
        assert_eq!(suits("As Qs 8h 5h"), Some(35));
        assert_eq!(suits("As Qs 8h 5d"), None);
        assert_eq!(suits("As Qs 8s 5s"), Some(9 + 13));
    }

    #[test]
    fn each_image_comes_after_what_it_is_an_image_of() {
        let cfg = Config { bets: [vec![0.5], vec![0.75], vec![0.5]], ..every_card("Ts 8s 5s").cfg };
        let tree = build_tree(&cfg, &cards("Ts 8s 5s"));
        let suits = Suits::new(&tree, &class_ranges()).unwrap();
        let mut ready: Vec<bool> = (0..tree.nodes.len()).map(|i| !suits.is_image(i)).collect();
        suits.each_image(&tree, 3, &mut |from, to, map| {
            let (a, b) = (&tree.nodes[from], &tree.nodes[to]);
            assert!(ready[from] && !ready[to], "{} -> {}", from, to);
            ready[to] = true;
            assert_eq!((a.street, a.inv, a.chance_p), (b.street, b.inv, b.chance_p));
            // the map takes the hands off `from`'s board to those off `to`'s
            for h in 0..NC {
                assert_eq!(crate::postflop::blocked(mask_of(&a.board), h), crate::postflop::blocked(mask_of(&b.board), map[h] as usize));
            }
            assert_eq!(std::mem::discriminant(&a.kind), std::mem::discriminant(&b.kind));
        });
        assert!(ready.iter().all(|&r| r), "every node is solved or an image");
        // without the river: the flop and turn nodes only
        let mut n = 0;
        suits.each_image(&tree, 2, &mut |_, to, _| {
            assert!(tree.nodes[to].street < 2);
            n += 1;
        });
        assert_eq!(n, (0..tree.nodes.len()).filter(|&i| tree.nodes[i].street < 2 && suits.is_image(i)).count());
    }
}
