//! Contraction Hierarchies (CH) exact builder with linked edge pool, bounded witness search,
//! and lazy priority ordering (Geisberger et al. 2008).

use std::cmp::Ordering;
use std::collections::BinaryHeap;

pub struct ChTables {
    pub node_rank: Vec<u32>,
    pub ch_fwd_offsets: Vec<u32>,
    pub ch_fwd_to: Vec<u32>,
    pub ch_fwd_weight: Vec<f32>,
    pub ch_fwd_mid: Vec<i32>,
    pub ch_bwd_offsets: Vec<u32>,
    pub ch_bwd_to: Vec<u32>,
    pub ch_bwd_weight: Vec<f32>,
    pub ch_bwd_mid: Vec<i32>,
    pub shortcuts_added: usize,
}

#[derive(Copy, Clone)]
struct MinItem {
    key: f32,
    node: usize,
}
impl PartialEq for MinItem {
    fn eq(&self, other: &Self) -> bool {
        self.key.to_bits() == other.key.to_bits() && self.node == other.node
    }
}
impl Eq for MinItem {}
impl PartialOrd for MinItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for MinItem {
    fn cmp(&self, other: &Self) -> Ordering {
        other.key.total_cmp(&self.key)
    }
}

struct EdgePool {
    out_head: Vec<i32>,
    out_to: Vec<u32>,
    out_w: Vec<f32>,
    out_mid: Vec<i32>,
    out_next: Vec<i32>,

    in_head: Vec<i32>,
    in_from: Vec<u32>,
    in_w: Vec<f32>,
    in_next: Vec<i32>,
}

impl EdgePool {
    fn from_csr(fwd_offsets: &[u32], fwd_to: &[u32], fwd_weight: &[f32]) -> Self {
        let n = fwd_offsets.len() - 1;
        let e = fwd_to.len();
        let cap = (e * 4).max(256);

        let mut pool = Self {
            out_head: vec![-1; n],
            out_to: Vec::with_capacity(cap),
            out_w: Vec::with_capacity(cap),
            out_mid: Vec::with_capacity(cap),
            out_next: Vec::with_capacity(cap),
            in_head: vec![-1; n],
            in_from: Vec::with_capacity(cap),
            in_w: Vec::with_capacity(cap),
            in_next: Vec::with_capacity(cap),
        };

        for u in 0..n {
            let start = fwd_offsets[u] as usize;
            let end = fwd_offsets[u + 1] as usize;
            for idx in start..end {
                pool.push_edge(u, fwd_to[idx] as usize, fwd_weight[idx], -1);
            }
        }
        pool
    }

    #[inline]
    fn push_edge(&mut self, u: usize, v: usize, w: f32, mid: i32) {
        let id = self.out_to.len() as i32;
        self.out_to.push(v as u32);
        self.out_w.push(w);
        self.out_mid.push(mid);
        self.out_next.push(self.out_head[u]);
        self.out_head[u] = id;

        self.in_from.push(u as u32);
        self.in_w.push(w);
        self.in_next.push(self.in_head[v]);
        self.in_head[v] = id;
    }

    fn add_or_relax_shortcut(&mut self, u: usize, v: usize, w: f32, mid: i32) -> bool {
        let mut eidx = self.out_head[u];
        while eidx != -1 {
            let i = eidx as usize;
            if self.out_to[i] as usize == v {
                if w < self.out_w[i] {
                    self.out_w[i] = w;
                    self.out_mid[i] = mid;
                    self.in_w[i] = w;
                }
                return false;
            }
            eidx = self.out_next[i];
        }
        self.push_edge(u, v, w, mid);
        true
    }

    fn gather_active_in(&self, w: usize, contracted: &[u8], out: &mut Vec<(usize, f32)>) {
        out.clear();
        let mut eidx = self.in_head[w];
        while eidx != -1 {
            let i = eidx as usize;
            let u = self.in_from[i] as usize;
            if contracted[u] == 0 && u != w {
                let wt = self.in_w[i];
                if let Some(slot) = out.iter_mut().find(|(id, _)| *id == u) {
                    if wt < slot.1 {
                        slot.1 = wt;
                    }
                } else {
                    out.push((u, wt));
                }
            }
            eidx = self.in_next[i];
        }
    }

    fn gather_active_out(&self, w: usize, contracted: &[u8], out: &mut Vec<(usize, f32)>) {
        out.clear();
        let mut eidx = self.out_head[w];
        while eidx != -1 {
            let i = eidx as usize;
            let v = self.out_to[i] as usize;
            if contracted[v] == 0 && v != w {
                let wt = self.out_w[i];
                if let Some(slot) = out.iter_mut().find(|(id, _)| *id == v) {
                    if wt < slot.1 {
                        slot.1 = wt;
                    }
                } else {
                    out.push((v, wt));
                }
            }
            eidx = self.out_next[i];
        }
    }
}

struct WitnessState {
    dist: Vec<f32>,
    stamp: Vec<u32>,
    cur_stamp: u32,
    heap: BinaryHeap<MinItem>,
}

impl WitnessState {
    fn new(n: usize) -> Self {
        Self {
            dist: vec![0.0; n],
            stamp: vec![0; n],
            cur_stamp: 0,
            heap: BinaryHeap::with_capacity(256),
        }
    }

    fn run(
        &mut self,
        pool: &EdgePool,
        contracted: &[u8],
        src: usize,
        skip: usize,
        max_dist: f32,
        max_settled: usize,
    ) {
        self.cur_stamp = self.cur_stamp.wrapping_add(1);
        if self.cur_stamp == 0 {
            self.stamp.fill(0);
            self.cur_stamp = 1;
        }
        let st = self.cur_stamp;
        self.heap.clear();
        self.dist[src] = 0.0;
        self.stamp[src] = st;
        self.heap.push(MinItem { key: 0.0, node: src });

        let mut settled = 0usize;
        while let Some(MinItem { key: d, node: u }) = self.heap.pop() {
            if d > max_dist || settled >= max_settled {
                break;
            }
            if self.stamp[u] == st && d > self.dist[u] {
                continue;
            }
            settled += 1;
            let mut eidx = pool.out_head[u];
            while eidx != -1 {
                let i = eidx as usize;
                let v = pool.out_to[i] as usize;
                if v != skip && contracted[v] == 0 {
                    let nd = d + pool.out_w[i];
                    if nd <= max_dist && (self.stamp[v] != st || nd < self.dist[v]) {
                        self.dist[v] = nd;
                        self.stamp[v] = st;
                        self.heap.push(MinItem { key: nd, node: v });
                    }
                }
                eidx = pool.out_next[i];
            }
        }
    }

    #[inline]
    fn has_witness(&self, v: usize, cand: f32) -> bool {
        self.stamp[v] == self.cur_stamp && self.dist[v] <= cand
    }
}

fn compute_priority(
    w: usize,
    pool: &EdgePool,
    contracted: &[u8],
    contracted_neighbors: &[i32],
    node_level: &[i32],
    ws: &mut WitnessState,
    in_buf: &mut Vec<(usize, f32)>,
    out_buf: &mut Vec<(usize, f32)>,
    max_settled: usize,
) -> f32 {
    pool.gather_active_in(w, contracted, in_buf);
    pool.gather_active_out(w, contracted, out_buf);

    let mut shortcuts = 0i32;
    if !in_buf.is_empty() && !out_buf.is_empty() {
        let max_w2 = out_buf.iter().map(|(_, wt)| *wt).fold(0.0f32, f32::max);
        for &(u, w1) in in_buf.iter() {
            ws.run(pool, contracted, u, w, w1 + max_w2, max_settled);
            for &(v, w2) in out_buf.iter() {
                if u != v && !ws.has_witness(v, w1 + w2) {
                    shortcuts += 1;
                }
            }
        }
    }
    let edge_diff = shortcuts - (in_buf.len() + out_buf.len()) as i32;
    (2 * edge_diff + contracted_neighbors[w] + node_level[w]) as f32
}

pub fn build_contraction_hierarchy(
    fwd_offsets: &[u32],
    fwd_to: &[u32],
    fwd_weight: &[f32],
    max_settled_sim: usize,
    max_settled_real: usize,
) -> ChTables {
    let n = fwd_offsets.len() - 1;
    let mut pool = EdgePool::from_csr(fwd_offsets, fwd_to, fwd_weight);
    let mut contracted = vec![0u8; n];
    let mut node_rank = vec![0u32; n];
    let mut contracted_neighbors = vec![0i32; n];
    let mut node_level = vec![0i32; n];

    let mut ws = WitnessState::new(n);
    let mut in_buf = Vec::with_capacity(64);
    let mut out_buf = Vec::with_capacity(64);
    let mut pq = BinaryHeap::with_capacity(n * 2);

    for w in 0..n {
        let prio = compute_priority(
            w,
            &pool,
            &contracted,
            &contracted_neighbors,
            &node_level,
            &mut ws,
            &mut in_buf,
            &mut out_buf,
            max_settled_sim,
        );
        pq.push(MinItem { key: prio, node: w });
    }

    let mut rank_counter = 0u32;
    let mut shortcuts_added = 0usize;
    let mut lazy_repush = 0usize;

    while let Some(MinItem { node: w, .. }) = pq.pop() {
        if contracted[w] != 0 {
            continue;
        }
        if let Some(top) = pq.peek() {
            let new_prio = compute_priority(
                w,
                &pool,
                &contracted,
                &contracted_neighbors,
                &node_level,
                &mut ws,
                &mut in_buf,
                &mut out_buf,
                max_settled_sim,
            );
            if new_prio > top.key && lazy_repush < 64 {
                pq.push(MinItem { key: new_prio, node: w });
                lazy_repush += 1;
                continue;
            }
        }
        lazy_repush = 0;

        pool.gather_active_in(w, &contracted, &mut in_buf);
        pool.gather_active_out(w, &contracted, &mut out_buf);

        if !in_buf.is_empty() && !out_buf.is_empty() {
            let max_w2 = out_buf.iter().map(|(_, wt)| *wt).fold(0.0f32, f32::max);
            for &(u, w1) in &in_buf {
                ws.run(&pool, &contracted, u, w, w1 + max_w2, max_settled_real);
                for &(v, w2) in &out_buf {
                    if u != v {
                        let cand = w1 + w2;
                        if !ws.has_witness(v, cand)
                            && pool.add_or_relax_shortcut(u, v, cand, w as i32)
                        {
                            shortcuts_added += 1;
                        }
                    }
                }
            }
        }

        contracted[w] = 1;
        node_rank[w] = rank_counter;
        rank_counter += 1;

        let next_lvl = node_level[w] + 1;
        for &(u, _) in &in_buf {
            contracted_neighbors[u] += 1;
            if next_lvl > node_level[u] {
                node_level[u] = next_lvl;
            }
        }
        for &(v, _) in &out_buf {
            contracted_neighbors[v] += 1;
            if next_lvl > node_level[v] {
                node_level[v] = next_lvl;
            }
        }
    }

    // Split into upward forward CSR (rank[v] > rank[u]) and upward backward CSR (rank[u] > rank[v])
    let mut fwd_deg = vec![0u32; n];
    let mut bwd_deg = vec![0u32; n];
    for u in 0..n {
        let ru = node_rank[u];
        let mut eidx = pool.out_head[u];
        while eidx != -1 {
            let i = eidx as usize;
            let v = pool.out_to[i] as usize;
            let rv = node_rank[v];
            if rv > ru {
                fwd_deg[u] += 1;
            } else if ru > rv {
                bwd_deg[v] += 1;
            }
            eidx = pool.out_next[i];
        }
    }

    let mut ch_fwd_offsets = vec![0u32; n + 1];
    let mut ch_bwd_offsets = vec![0u32; n + 1];
    for i in 0..n {
        ch_fwd_offsets[i + 1] = ch_fwd_offsets[i] + fwd_deg[i];
        ch_bwd_offsets[i + 1] = ch_bwd_offsets[i] + bwd_deg[i];
    }

    let ef = ch_fwd_offsets[n] as usize;
    let eb = ch_bwd_offsets[n] as usize;
    let mut ch_fwd_to = vec![0u32; ef];
    let mut ch_fwd_weight = vec![0.0f32; ef];
    let mut ch_fwd_mid = vec![-1i32; ef];
    let mut ch_bwd_to = vec![0u32; eb];
    let mut ch_bwd_weight = vec![0.0f32; eb];
    let mut ch_bwd_mid = vec![-1i32; eb];

    let mut fwd_cur = ch_fwd_offsets[..n].to_vec();
    let mut bwd_cur = ch_bwd_offsets[..n].to_vec();

    for u in 0..n {
        let ru = node_rank[u];
        let mut eidx = pool.out_head[u];
        while eidx != -1 {
            let i = eidx as usize;
            let v = pool.out_to[i] as usize;
            let rv = node_rank[v];
            let wt = pool.out_w[i];
            let mid = pool.out_mid[i];
            if rv > ru {
                let pos = fwd_cur[u] as usize;
                ch_fwd_to[pos] = v as u32;
                ch_fwd_weight[pos] = wt;
                ch_fwd_mid[pos] = mid;
                fwd_cur[u] += 1;
            } else if ru > rv {
                let pos = bwd_cur[v] as usize;
                ch_bwd_to[pos] = u as u32;
                ch_bwd_weight[pos] = wt;
                ch_bwd_mid[pos] = mid;
                bwd_cur[v] += 1;
            }
            eidx = pool.out_next[i];
        }
    }

    ChTables {
        node_rank,
        ch_fwd_offsets,
        ch_fwd_to,
        ch_fwd_weight,
        ch_fwd_mid,
        ch_bwd_offsets,
        ch_bwd_to,
        ch_bwd_weight,
        ch_bwd_mid,
        shortcuts_added,
    }
}
