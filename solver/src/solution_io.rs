//! Reads the preflop solution written by `preflop::export` (raw `manifest.json` + `chunk-N.bin`)
//! so that postflop ranges can be cut out of it.  A tiny JSON reader keeps the crate dependency free.
use std::collections::HashMap;

#[derive(Debug, Clone)]
pub enum J {
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

pub fn parse_json(s: &str) -> J {
    let b = s.as_bytes();
    let mut i = 0;
    fn ws(b: &[u8], i: &mut usize) {
        while *i < b.len() && (b[*i] as char).is_whitespace() {
            *i += 1;
        }
    }
    fn val(b: &[u8], i: &mut usize) -> J {
        ws(b, i);
        match b[*i] {
            b'[' => {
                *i += 1;
                let mut v = Vec::new();
                loop {
                    ws(b, i);
                    if b[*i] == b']' {
                        *i += 1;
                        break;
                    }
                    v.push(val(b, i));
                    ws(b, i);
                    if b[*i] == b',' {
                        *i += 1;
                    }
                }
                J::Arr(v)
            }
            b'{' => {
                *i += 1;
                let mut v = Vec::new();
                loop {
                    ws(b, i);
                    if b[*i] == b'}' {
                        *i += 1;
                        break;
                    }
                    let k = match val(b, i) {
                        J::Str(s) => s,
                        _ => panic!("object key"),
                    };
                    ws(b, i);
                    *i += 1; // ':'
                    v.push((k, val(b, i)));
                    ws(b, i);
                    if b[*i] == b',' {
                        *i += 1;
                    }
                }
                J::Obj(v)
            }
            b'"' => {
                *i += 1;
                let st = *i;
                while b[*i] != b'"' {
                    *i += 1;
                }
                let s = String::from_utf8_lossy(&b[st..*i]).to_string();
                *i += 1;
                J::Str(s)
            }
            _ => {
                let st = *i;
                while *i < b.len() && !matches!(b[*i], b',' | b']' | b'}' | b' ' | b'\n') {
                    *i += 1;
                }
                J::Num(String::from_utf8_lossy(&b[st..*i]).parse().unwrap_or(0.0))
            }
        }
    }
    val(b, &mut i)
}

pub struct PfAction {
    pub kind: u8,
    pub to: f32,
    pub child: i32,
}

pub struct PfNode {
    pub actor: u8,
    pub reach: f32,
    pub chunk: usize,
    pub actions: Vec<PfAction>,
}

pub struct PfData {
    pub na: usize,
    pub weight: Vec<f32>,
    pub freq: Vec<f32>,
    /// value of every action (bb), like `freq`
    pub ev: Vec<f32>,
}

pub struct PfSolution {
    pub nodes: Vec<PfNode>,
    pub data: Vec<HashMap<u32, PfData>>,
}

const K: usize = 169;

pub fn load(dir: &str) -> std::io::Result<PfSolution> {
    let m = parse_json(&std::fs::read_to_string(format!("{}/manifest.json", dir))?);
    let obj = match m {
        J::Obj(o) => o,
        _ => panic!("manifest"),
    };
    let get = |k: &str| obj.iter().find(|(n, _)| n == k).map(|(_, v)| v).unwrap();
    let num = |j: &J| match j {
        J::Num(x) => *x,
        _ => 0.0,
    };
    let nodes: Vec<PfNode> = match get("nodes") {
        J::Arr(v) => v
            .iter()
            .map(|n| match n {
                J::Arr(f) => PfNode {
                    actor: num(&f[0]) as u8,
                    reach: num(&f[1]) as f32,
                    chunk: num(&f[2]) as usize,
                    actions: match &f[3] {
                        J::Arr(a) => a
                            .iter()
                            .map(|x| match x {
                                J::Arr(t) => PfAction { kind: num(&t[0]) as u8, to: num(&t[1]) as f32, child: num(&t[2]) as i32 },
                                _ => panic!(),
                            })
                            .collect(),
                        _ => panic!(),
                    },
                },
                _ => panic!(),
            })
            .collect(),
        _ => panic!(),
    };
    let n_chunks = match get("chunks") {
        J::Arr(v) => v.len(),
        _ => 0,
    };
    let mut data = Vec::new();
    for c in 0..n_chunks {
        let b = std::fs::read(format!("{}/chunk-{}.bin", dir, c))?;
        assert_eq!(&b[0..4], b"TSR1");
        let count = u32::from_le_bytes([b[4], b[5], b[6], b[7]]) as usize;
        let mut o = 8;
        let mut map = HashMap::new();
        for _ in 0..count {
            let id = u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
            let na = b[o + 4] as usize;
            let flags = b[o + 5];
            o += 6;
            let weight: Vec<f32> = (0..K).map(|h| b[o + h] as f32 / 255.0).collect();
            o += K; // weight
            o += K; // equity
            let mut freq = vec![0f32; na * K];
            for h in 0..K {
                let s: f32 = (0..na).map(|a| b[o + a * K + h] as f32).sum();
                for a in 0..na {
                    freq[a * K + h] = if s > 0.0 { b[o + a * K + h] as f32 / s } else { 1.0 / na as f32 };
                }
            }
            o += na * K;
            let ev = (0..na * K).map(|i| i16::from_le_bytes([b[o + 2 * i], b[o + 2 * i + 1]]) as f32 / 256.0).collect();
            o += na * K * 2;
            if flags & 1 == 1 {
                o += K;
            }
            map.insert(id, PfData { na, weight, freq, ev });
        }
        data.push(map);
    }
    Ok(PfSolution { nodes, data })
}

/// The table that the solution in `dir` is for
pub fn table(dir: &str) -> std::io::Result<crate::lines::Table> {
    let J::Obj(m) = parse_json(&std::fs::read_to_string(format!("{}/manifest.json", dir))?) else { panic!("{}: not a manifest", dir) };
    let of = |key: &str| m.iter().find(|(k, _)| k == key).map(|(_, v)| v);
    let number = |key: &str| if let Some(J::Num(x)) = of(key) { *x as f32 } else { 0.0 };
    let seats = if let Some(J::Arr(players)) = of("players") { players.len() } else { 0 };
    Ok(crate::lines::Table { seats, stack: number("stack"), ante: number("ante") })
}

impl PfSolution {
    /// follow "F"/"C"/"R" from the root
    pub fn find(&self, path: &str) -> Option<u32> {
        let mut cur = 0usize;
        for ch in path.chars() {
            let want: &[u8] = match ch {
                'F' => &[0],
                'C' => &[1],
                'R' => &[2, 3],
                _ => return None,
            };
            let a = self.nodes[cur].actions.iter().find(|a| want.contains(&a.kind))?;
            if a.child < 0 {
                return None;
            }
            cur = a.child as usize;
        }
        Some(cur as u32)
    }

    /// range (weight x frequency) of the hands that take the first action of `kinds` at `node`
    pub fn range(&self, node: u32, kinds: &[u8]) -> Option<Vec<f32>> {
        let ai = self.nodes[node as usize].actions.iter().position(|a| kinds.contains(&a.kind))?;
        self.range_at(node, ai)
    }

    /// range (weight x frequency) of the hands that take action `ai` at `node`
    pub fn range_at(&self, node: u32, ai: usize) -> Option<Vec<f32>> {
        let n = &self.nodes[node as usize];
        let d = self.data[n.chunk].get(&node)?;
        if ai >= d.na {
            return None;
        }
        Some((0..K).map(|h| d.weight[h] * d.freq[ai * K + h]).collect())
    }

    /// How often a line is played to its end (`line_end`), out of all hands dealt; None if the solution has no such line
    pub fn played(&self, key: &str) -> Option<f32> {
        let (node, ai) = self.line_end(key)?;
        let n = &self.nodes[node as usize];
        let d = self.data[n.chunk].get(&node)?;
        let combos = |range: &[f32]| (0..K).map(|c| crate::cards::class_combos(c).len() as f32 * range[c]).sum::<f32>();
        Some(n.reach * combos(&self.range_at(node, ai)?) / combos(&d.weight).max(1e-9))
    }

    /// How much the value of a class matters at the end of a line (`line_end`): 1 for a hand that always gets there and takes the last action, less
    /// the more it would lose by that action (in units of `unit` bb), and little for a hand that seldom gets to the decision
    pub fn near(&self, key: &str, unit: f32) -> Option<Vec<f32>> {
        let (node, ai) = self.line_end(key)?;
        let d = self.data[self.nodes[node as usize].chunk].get(&node)?;
        Some(
            (0..K)
                .map(|h| {
                    let best = (0..d.na).map(|a| d.ev[a * K + h]).fold(f32::MIN, f32::max);
                    let w = d.weight[h];
                    (w * d.freq[ai * K + h]).max((-(best - d.ev[ai * K + h]) / unit).exp() * w.max(0.1))
                })
                .collect(),
        )
    }

    /// The node and the action a line ends with: `key` is a position key (docs/03 "局面キー") whose last token is the
    /// action taken at the node the tokens before it lead to ("F-F-F-R2.5-F-C": the big blind's call of a BTN open).
    /// Raises are named by their size, so the line is the same whatever other sizes the tree has. None if the
    /// solution has no such line.
    pub fn line_end(&self, key: &str) -> Option<(u32, usize)> {
        let mut node = 0usize;
        let tokens: Vec<&str> = key.split('-').collect();
        for (i, token) in tokens.iter().enumerate() {
            let ai = self.nodes[node].actions.iter().position(|a| key_token_matches(a.kind, a.to, token))?;
            if i + 1 == tokens.len() {
                return Some((node as u32, ai));
            }
            let child = self.nodes[node].actions[ai].child;
            if child < 0 {
                return None;
            }
            node = child as usize;
        }
        None
    }
}

/// Is the action (`kind`, total `to` in bb) the one a token of a position key names? The format of docs/03
/// "局面キー" (web/src/lib/solution/positionKey.ts): F fold, C call and X check (both the call action), R<to> raise,
/// A<to> all-in, amounts compared at 0.01bb.
pub fn key_token_matches(kind: u8, to: f32, token: &str) -> bool {
    let Some(first) = token.chars().next() else { return false };
    let rest = &token[first.len_utf8()..];
    let amount = || rest.parse::<f64>().map(|x| (x * 100.0).round() == (to as f64 * 100.0).round()).unwrap_or(false);
    match (kind, first) {
        (0, 'F') | (1, 'C') | (1, 'X') => rest.is_empty(),
        (2, 'R') | (3, 'A') => amount(),
        _ => false,
    }
}
