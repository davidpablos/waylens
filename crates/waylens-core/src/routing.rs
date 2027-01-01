//! Five exact shortest-path routing engines on directed road networks:
//! Dijkstra, A*, Bidirectional A* (consistent average potential), ALT, and Contraction Hierarchies.

use std::cmp::Ordering;
use std::collections::BinaryHeap;

use crate::format::WaylensGraph;
use crate::geo::haversine_meters;

const INF: f64 = 1e30;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Algorithm {
    Dijkstra,
    AStar,
    BiAStar,
    Alt,
    Ch,
}

impl Algorithm {
    pub fn from_str(name: &str) -> Result<Self, String> {
        match name {
            "dijkstra" => Ok(Self::Dijkstra),
            "astar" => Ok(Self::AStar),
            "bi_astar" => Ok(Self::BiAStar),
            "alt" => Ok(Self::Alt),
            "ch" => Ok(Self::Ch),
            other => Err(format!("Unknown algorithm: {other}")),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Dijkstra => "dijkstra",
            Self::AStar => "astar",
            Self::BiAStar => "bi_astar",
            Self::Alt => "alt",
            Self::Ch => "ch",
        }
    }

    pub const ALL: [Algorithm; 5] = [
        Algorithm::Dijkstra,
        Algorithm::AStar,
        Algorithm::BiAStar,
        Algorithm::Alt,
        Algorithm::Ch,
    ];
}

#[derive(Copy, Clone)]
struct HeapEntry {
    key: f64,
    node: usize,
}
impl PartialEq for HeapEntry {
    fn eq(&self, other: &Self) -> bool {
        self.key.to_bits() == other.key.to_bits() && self.node == other.node
    }
}
impl Eq for HeapEntry {}
impl PartialOrd for HeapEntry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for HeapEntry {
    fn cmp(&self, other: &Self) -> Ordering {
        other.key.total_cmp(&self.key)
    }
}

/// Reusable scratch buffers with generation timestamps so repeated CH queries avoid O(N) clears.
pub struct RoutingScratch {
    dist_f: Vec<f64>,
    dist_b: Vec<f64>,
    prev_f: Vec<i32>,
    prev_b: Vec<i32>,
    prev_edge_f: Vec<i32>,
    prev_edge_b: Vec<i32>,
    stamp_f: Vec<u32>,
    stamp_b: Vec<u32>,
    cur_stamp: u32,
    heap_f: BinaryHeap<HeapEntry>,
    heap_b: BinaryHeap<HeapEntry>,
}

impl RoutingScratch {
    pub fn new(num_nodes: usize) -> Self {
        Self {
            dist_f: vec![0.0; num_nodes],
            dist_b: vec![0.0; num_nodes],
            prev_f: vec![-1; num_nodes],
            prev_b: vec![-1; num_nodes],
            prev_edge_f: vec![-1; num_nodes],
            prev_edge_b: vec![-1; num_nodes],
            stamp_f: vec![0; num_nodes],
            stamp_b: vec![0; num_nodes],
            cur_stamp: 1,
            heap_f: BinaryHeap::with_capacity(2048),
            heap_b: BinaryHeap::with_capacity(2048),
        }
    }

    #[inline]
    fn next_stamp(&mut self) -> u32 {
        self.cur_stamp = self.cur_stamp.wrapping_add(1);
        if self.cur_stamp == 0 {
            self.stamp_f.fill(0);
            self.stamp_b.fill(0);
            self.cur_stamp = 1;
        }
        self.cur_stamp
    }
}

pub struct RouteResult {
    pub algorithm: Algorithm,
    pub found: bool,
    pub travel_time_sec: f64,
    pub distance_meters: f64,
    pub nodes_settled: u32,
    pub edges_relaxed: u32,
    pub shortcuts_unpacked: u32,
    pub max_step: u32,
    pub path_nodes: Vec<u32>,
    pub path_coords: Vec<f32>,      // Mercator [x, y, ...]
    pub path_lon_lat: Vec<f32>,     // WGS84 [lon, lat, ...]
    pub explored_buffer: Vec<f32>,  // 10 floats per explored edge
    pub explored_edge_count: usize,
    pub shortcut_arcs: Vec<f32>,    // 8 floats per 3D CH arc
    pub shortcut_arc_count: usize,
    pub active_landmarks: Vec<u32>,
    pub meeting_lon_lat: Option<[f32; 2]>,
}

struct TraceBuf {
    data: Vec<f32>,
    count: usize,
}

impl TraceBuf {
    fn new(edge_cap: usize) -> Self {
        Self {
            data: Vec::with_capacity(edge_cap * 10),
            count: 0,
        }
    }

    #[inline]
    fn push(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, step: u32, cost: f64, side: f32) {
        let s = step as f32;
        let c = cost as f32;
        self.data
            .extend_from_slice(&[x1, y1, s, c, side, x2, y2, s, c, side]);
        self.count += 1;
    }

    fn finish(mut self, max_cost: f64) -> (Vec<f32>, usize) {
        let inv = if max_cost > 0.0 {
            (1.0 / max_cost) as f32
        } else {
            1.0
        };
        for i in 0..self.count {
            let base = i * 10;
            let c = (self.data[base + 3] * inv).min(1.0);
            self.data[base + 3] = c;
            self.data[base + 8] = c;
        }
        (self.data, self.count)
    }
}

fn compute_path_distance_meters(g: &WaylensGraph, path: &[u32]) -> f64 {
    let mut total = 0.0;
    for win in path.windows(2) {
        let u = win[0] as usize;
        let v = win[1];
        let start = g.fwd_offsets[u] as usize;
        let end = g.fwd_offsets[u + 1] as usize;
        for e in start..end {
            if g.fwd_to[e] == v {
                total += g.fwd_length[e] as f64;
                break;
            }
        }
    }
    total
}

fn build_path_geoms(g: &WaylensGraph, path: &[u32]) -> (Vec<f32>, Vec<f32>) {
    let mut merc = Vec::with_capacity(path.len() * 2);
    let mut lonlat = Vec::with_capacity(path.len() * 2);
    for &u32_id in path {
        let u = u32_id as usize;
        merc.push(g.node_merc_x[u]);
        merc.push(g.node_merc_y[u]);
        lonlat.push(g.node_lon[u]);
        lonlat.push(g.node_lat[u]);
    }
    (merc, lonlat)
}

fn reconstruct_forward(prev_f: &[i32], src: usize, dst: usize) -> Vec<u32> {
    let mut out = Vec::new();
    let mut cur = dst as i32;
    let mut guard = 0usize;
    while cur != -1 && guard <= prev_f.len() {
        out.push(cur as u32);
        if cur as usize == src {
            break;
        }
        cur = prev_f[cur as usize];
        guard += 1;
    }
    out.reverse();
    out
}

fn reconstruct_bidir(prev_f: &[i32], prev_b: &[i32], src: usize, dst: usize, meet: usize) -> Vec<u32> {
    let mut left = Vec::new();
    let mut cur = meet as i32;
    let mut guard = 0usize;
    while cur != -1 && guard <= prev_f.len() {
        left.push(cur as u32);
        if cur as usize == src {
            break;
        }
        cur = prev_f[cur as usize];
        guard += 1;
    }
    left.reverse();

    cur = prev_b[meet];
    guard = 0;
    while cur != -1 && guard <= prev_b.len() {
        left.push(cur as u32);
        if cur as usize == dst {
            break;
        }
        cur = prev_b[cur as usize];
        guard += 1;
    }
    left
}

pub fn run_algorithm(
    algo: Algorithm,
    g: &WaylensGraph,
    s: &mut RoutingScratch,
    src: usize,
    dst: usize,
    record_trace: bool,
) -> RouteResult {
    match algo {
        Algorithm::Dijkstra => run_dijkstra(g, s, src, dst, record_trace),
        Algorithm::AStar => run_astar(g, s, src, dst, record_trace),
        Algorithm::BiAStar => run_bi_astar(g, s, src, dst, record_trace),
        Algorithm::Alt => run_alt(g, s, src, dst, record_trace),
        Algorithm::Ch => run_ch(g, s, src, dst, record_trace),
    }
}

pub fn run_dijkstra(
    g: &WaylensGraph,
    s: &mut RoutingScratch,
    src: usize,
    dst: usize,
    record_trace: bool,
) -> RouteResult {
    let stamp = s.next_stamp();
    s.heap_f.clear();
    s.dist_f[src] = 0.0;
    s.prev_f[src] = -1;
    s.stamp_f[src] = stamp;
    s.heap_f.push(HeapEntry { key: 0.0, node: src });

    let mut trace = record_trace.then(|| TraceBuf::new(16_384));
    let mut nodes_settled = 0u32;
    let mut edges_relaxed = 0u32;
    let mut step = 0u32;
    let mut found = false;

    while let Some(HeapEntry { key: d, node: u }) = s.heap_f.pop() {
        if d > s.dist_f[u] + 1e-6 {
            continue;
        }
        nodes_settled += 1;
        step += 1;
        if u == dst {
            found = true;
            break;
        }

        let x1 = g.node_merc_x[u];
        let y1 = g.node_merc_y[u];
        let start = g.fwd_offsets[u] as usize;
        let end = g.fwd_offsets[u + 1] as usize;
        for e in start..end {
            edges_relaxed += 1;
            let v = g.fwd_to[e] as usize;
            let nd = d + g.fwd_weight[e] as f64;
            if s.stamp_f[v] != stamp || nd < s.dist_f[v] {
                s.dist_f[v] = nd;
                s.prev_f[v] = u as i32;
                s.stamp_f[v] = stamp;
                s.heap_f.push(HeapEntry { key: nd, node: v });
                if let Some(ref mut tr) = trace {
                    tr.push(x1, y1, g.node_merc_x[v], g.node_merc_y[v], step, nd, 0.0);
                }
            }
        }
    }

    let travel_time_sec = if found { s.dist_f[dst] } else { f64::INFINITY };
    let path_nodes = if found {
        reconstruct_forward(&s.prev_f, src, dst)
    } else {
        Vec::new()
    };
    let (path_coords, path_lon_lat) = build_path_geoms(g, &path_nodes);
    let (explored_buffer, explored_edge_count) = match trace {
        Some(tr) => tr.finish(if found { travel_time_sec } else { 1.0 }),
        None => (Vec::new(), 0),
    };

    RouteResult {
        algorithm: Algorithm::Dijkstra,
        found,
        travel_time_sec,
        distance_meters: if found { compute_path_distance_meters(g, &path_nodes) } else { 0.0 },
        nodes_settled,
        edges_relaxed,
        shortcuts_unpacked: 0,
        max_step: step,
        path_nodes,
        path_coords,
        path_lon_lat,
        explored_buffer,
        explored_edge_count,
        shortcut_arcs: Vec::new(),
        shortcut_arc_count: 0,
        active_landmarks: Vec::new(),
        meeting_lon_lat: None,
    }
}

pub fn run_astar(
    g: &WaylensGraph,
    s: &mut RoutingScratch,
    src: usize,
    dst: usize,
    record_trace: bool,
) -> RouteResult {
    let stamp = s.next_stamp();
    let dst_lon = g.node_lon[dst];
    let dst_lat = g.node_lat[dst];
    let inv_speed = 1.0 / (g.max_speed_mps as f64);
    let h = |u: usize| haversine_meters(g.node_lon[u], g.node_lat[u], dst_lon, dst_lat) * inv_speed;

    s.heap_f.clear();
    s.dist_f[src] = 0.0;
    s.prev_f[src] = -1;
    s.stamp_f[src] = stamp;
    s.heap_f.push(HeapEntry { key: h(src), node: src });

    let mut trace = record_trace.then(|| TraceBuf::new(8_192));
    let mut nodes_settled = 0u32;
    let mut edges_relaxed = 0u32;
    let mut step = 0u32;
    let mut found = false;

    while let Some(HeapEntry { key: f, node: u }) = s.heap_f.pop() {
        let g_cost = s.dist_f[u];
        if f > g_cost + h(u) + 1e-4 {
            continue;
        }
        nodes_settled += 1;
        step += 1;
        if u == dst {
            found = true;
            break;
        }

        let x1 = g.node_merc_x[u];
        let y1 = g.node_merc_y[u];
        let start = g.fwd_offsets[u] as usize;
        let end = g.fwd_offsets[u + 1] as usize;
        for e in start..end {
            edges_relaxed += 1;
            let v = g.fwd_to[e] as usize;
            let nd = g_cost + g.fwd_weight[e] as f64;
            if s.stamp_f[v] != stamp || nd < s.dist_f[v] {
                s.dist_f[v] = nd;
                s.prev_f[v] = u as i32;
                s.stamp_f[v] = stamp;
                s.heap_f.push(HeapEntry { key: nd + h(v), node: v });
                if let Some(ref mut tr) = trace {
                    tr.push(x1, y1, g.node_merc_x[v], g.node_merc_y[v], step, nd, 0.0);
                }
            }
        }
    }

    let travel_time_sec = if found { s.dist_f[dst] } else { f64::INFINITY };
    let path_nodes = if found {
        reconstruct_forward(&s.prev_f, src, dst)
    } else {
        Vec::new()
    };
    let (path_coords, path_lon_lat) = build_path_geoms(g, &path_nodes);
    let (explored_buffer, explored_edge_count) = match trace {
        Some(tr) => tr.finish(if found { travel_time_sec } else { 1.0 }),
        None => (Vec::new(), 0),
    };

    RouteResult {
        algorithm: Algorithm::AStar,
        found,
        travel_time_sec,
        distance_meters: if found { compute_path_distance_meters(g, &path_nodes) } else { 0.0 },
        nodes_settled,
        edges_relaxed,
        shortcuts_unpacked: 0,
        max_step: step,
        path_nodes,
        path_coords,
        path_lon_lat,
        explored_buffer,
        explored_edge_count,
        shortcut_arcs: Vec::new(),
        shortcut_arc_count: 0,
        active_landmarks: Vec::new(),
        meeting_lon_lat: None,
    }
}

pub fn run_bi_astar(
    g: &WaylensGraph,
    s: &mut RoutingScratch,
    src: usize,
    dst: usize,
    record_trace: bool,
) -> RouteResult {
    if src == dst {
        let path_nodes = vec![src as u32];
        let (path_coords, path_lon_lat) = build_path_geoms(g, &path_nodes);
        return RouteResult {
            algorithm: Algorithm::BiAStar,
            found: true,
            travel_time_sec: 0.0,
            distance_meters: 0.0,
            nodes_settled: 1,
            edges_relaxed: 0,
            shortcuts_unpacked: 0,
            max_step: 1,
            path_nodes,
            path_coords,
            path_lon_lat,
            explored_buffer: Vec::new(),
            explored_edge_count: 0,
            shortcut_arcs: Vec::new(),
            shortcut_arc_count: 0,
            active_landmarks: Vec::new(),
            meeting_lon_lat: Some([g.node_lon[src], g.node_lat[src]]),
        };
    }

    let stamp = s.next_stamp();
    let src_lon = g.node_lon[src];
    let src_lat = g.node_lat[src];
    let dst_lon = g.node_lon[dst];
    let dst_lat = g.node_lat[dst];
    let inv_speed = 1.0 / (g.max_speed_mps as f64);

    let pf = |u: usize| {
        0.5 * (haversine_meters(g.node_lon[u], g.node_lat[u], dst_lon, dst_lat)
            - haversine_meters(src_lon, src_lat, g.node_lon[u], g.node_lat[u]))
            * inv_speed
    };

    let pf_src = pf(src);
    let pf_dst = pf(dst);
    let potential_delta = pf_dst - pf_src;

    s.heap_f.clear();
    s.heap_b.clear();
    s.dist_f[src] = 0.0;
    s.prev_f[src] = -1;
    s.stamp_f[src] = stamp;
    s.heap_f.push(HeapEntry { key: 0.0, node: src });

    s.dist_b[dst] = 0.0;
    s.prev_b[dst] = -1;
    s.stamp_b[dst] = stamp;
    s.heap_b.push(HeapEntry { key: 0.0, node: dst });

    let mut trace = record_trace.then(|| TraceBuf::new(8_192));
    let mut best_dist = INF;
    let mut meet: Option<usize> = None;
    let mut nodes_settled = 0u32;
    let mut edges_relaxed = 0u32;
    let mut step = 0u32;

    while let (Some(tf), Some(tb)) = (s.heap_f.peek(), s.heap_b.peek()) {
        if tf.key + tb.key >= best_dist + potential_delta - 1e-4 {
            break;
        }
        if tf.key <= tb.key {
            let HeapEntry { key: fk, node: u } = s.heap_f.pop().unwrap();
            let g_cost = s.dist_f[u];
            if fk > g_cost + pf(u) - pf_src + 1e-4 {
                continue;
            }
            nodes_settled += 1;
            step += 1;
            let x1 = g.node_merc_x[u];
            let y1 = g.node_merc_y[u];
            let start = g.fwd_offsets[u] as usize;
            let end = g.fwd_offsets[u + 1] as usize;
            for e in start..end {
                edges_relaxed += 1;
                let v = g.fwd_to[e] as usize;
                let nd = g_cost + g.fwd_weight[e] as f64;
                if s.stamp_f[v] != stamp || nd < s.dist_f[v] {
                    s.dist_f[v] = nd;
                    s.prev_f[v] = u as i32;
                    s.stamp_f[v] = stamp;
                    s.heap_f.push(HeapEntry {
                        key: nd + pf(v) - pf_src,
                        node: v,
                    });
                    if let Some(ref mut tr) = trace {
                        tr.push(x1, y1, g.node_merc_x[v], g.node_merc_y[v], step, nd, 0.0);
                    }
                    if s.stamp_b[v] == stamp {
                        let total = nd + s.dist_b[v];
                        if total < best_dist {
                            best_dist = total;
                            meet = Some(v);
                        }
                    }
                }
            }
        } else {
            let HeapEntry { key: bk, node: u } = s.heap_b.pop().unwrap();
            let g_cost = s.dist_b[u];
            if bk > g_cost - pf(u) + pf_dst + 1e-4 {
                continue;
            }
            nodes_settled += 1;
            step += 1;
            let x1 = g.node_merc_x[u];
            let y1 = g.node_merc_y[u];
            let start = g.rev_offsets[u] as usize;
            let end = g.rev_offsets[u + 1] as usize;
            for e in start..end {
                edges_relaxed += 1;
                let v = g.rev_from[e] as usize;
                let nd = g_cost + g.rev_weight[e] as f64;
                if s.stamp_b[v] != stamp || nd < s.dist_b[v] {
                    s.dist_b[v] = nd;
                    s.prev_b[v] = u as i32;
                    s.stamp_b[v] = stamp;
                    s.heap_b.push(HeapEntry {
                        key: nd - pf(v) + pf_dst,
                        node: v,
                    });
                    if let Some(ref mut tr) = trace {
                        tr.push(x1, y1, g.node_merc_x[v], g.node_merc_y[v], step, nd, 1.0);
                    }
                    if s.stamp_f[v] == stamp {
                        let total = s.dist_f[v] + nd;
                        if total < best_dist {
                            best_dist = total;
                            meet = Some(v);
                        }
                    }
                }
            }
        }
    }

    let found = meet.is_some();
    let path_nodes = match meet {
        Some(m) => reconstruct_bidir(&s.prev_f, &s.prev_b, src, dst, m),
        None => Vec::new(),
    };
    let (path_coords, path_lon_lat) = build_path_geoms(g, &path_nodes);
    let (explored_buffer, explored_edge_count) = match trace {
        Some(tr) => tr.finish(if found { best_dist } else { 1.0 }),
        None => (Vec::new(), 0),
    };

    RouteResult {
        algorithm: Algorithm::BiAStar,
        found,
        travel_time_sec: if found { best_dist } else { f64::INFINITY },
        distance_meters: if found { compute_path_distance_meters(g, &path_nodes) } else { 0.0 },
        nodes_settled,
        edges_relaxed,
        shortcuts_unpacked: 0,
        max_step: step,
        path_nodes,
        path_coords,
        path_lon_lat,
        explored_buffer,
        explored_edge_count,
        shortcut_arcs: Vec::new(),
        shortcut_arc_count: 0,
        active_landmarks: Vec::new(),
        meeting_lon_lat: meet.map(|m| [g.node_lon[m], g.node_lat[m]]),
    }
}

pub fn run_alt(
    g: &WaylensGraph,
    s: &mut RoutingScratch,
    src: usize,
    dst: usize,
    record_trace: bool,
) -> RouteResult {
    let stamp = s.next_stamp();
    let n = g.num_nodes;
    let k = g.num_landmarks;

    let mut d_from_dst = vec![0.0f64; k];
    let mut d_to_dst = vec![0.0f64; k];
    let mut lm_wins = vec![0u32; k];
    for i in 0..k {
        d_from_dst[i] = g.dist_from_landmark[i * n + dst] as f64;
        d_to_dst[i] = g.dist_to_landmark[i * n + dst] as f64;
    }

    let h_alt = |u: usize, wins: Option<&mut [u32]>| -> f64 {
        let mut best = 0.0f64;
        let mut best_k: Option<usize> = None;
        for i in 0..k {
            let idx = i * n + u;
            let lb1 = d_from_dst[i] - (g.dist_from_landmark[idx] as f64);
            if lb1 > best {
                best = lb1;
                best_k = Some(i);
            }
            let lb2 = (g.dist_to_landmark[idx] as f64) - d_to_dst[i];
            if lb2 > best {
                best = lb2;
                best_k = Some(i);
            }
        }
        if let (Some(w), Some(bk)) = (wins, best_k) {
            w[bk] += 1;
        }
        best
    };

    s.heap_f.clear();
    s.dist_f[src] = 0.0;
    s.prev_f[src] = -1;
    s.stamp_f[src] = stamp;
    let h0 = h_alt(src, Some(&mut lm_wins));
    s.heap_f.push(HeapEntry { key: h0, node: src });

    let mut trace = record_trace.then(|| TraceBuf::new(4_096));
    let mut nodes_settled = 0u32;
    let mut edges_relaxed = 0u32;
    let mut step = 0u32;
    let mut found = false;

    while let Some(HeapEntry { key: f, node: u }) = s.heap_f.pop() {
        let g_cost = s.dist_f[u];
        if f > g_cost + h_alt(u, None) + 1e-3 {
            continue;
        }
        nodes_settled += 1;
        step += 1;
        if u == dst {
            found = true;
            break;
        }

        let x1 = g.node_merc_x[u];
        let y1 = g.node_merc_y[u];
        let start = g.fwd_offsets[u] as usize;
        let end = g.fwd_offsets[u + 1] as usize;
        for e in start..end {
            edges_relaxed += 1;
            let v = g.fwd_to[e] as usize;
            let nd = g_cost + g.fwd_weight[e] as f64;
            if s.stamp_f[v] != stamp || nd < s.dist_f[v] {
                s.dist_f[v] = nd;
                s.prev_f[v] = u as i32;
                s.stamp_f[v] = stamp;
                let hv = h_alt(v, if record_trace { Some(&mut lm_wins) } else { None });
                s.heap_f.push(HeapEntry { key: nd + hv, node: v });
                if let Some(ref mut tr) = trace {
                    tr.push(x1, y1, g.node_merc_x[v], g.node_merc_y[v], step, nd, 0.0);
                }
            }
        }
    }

    let travel_time_sec = if found { s.dist_f[dst] } else { f64::INFINITY };
    let path_nodes = if found {
        reconstruct_forward(&s.prev_f, src, dst)
    } else {
        Vec::new()
    };
    let (path_coords, path_lon_lat) = build_path_geoms(g, &path_nodes);
    let (explored_buffer, explored_edge_count) = match trace {
        Some(tr) => tr.finish(if found { travel_time_sec } else { 1.0 }),
        None => (Vec::new(), 0),
    };

    let mut ranked: Vec<usize> = (0..k).filter(|&i| lm_wins[i] > 0).collect();
    ranked.sort_by(|&a, &b| lm_wins[b].cmp(&lm_wins[a]));
    let active_landmarks: Vec<u32> = ranked.into_iter().take(3).map(|i| i as u32).collect();

    RouteResult {
        algorithm: Algorithm::Alt,
        found,
        travel_time_sec,
        distance_meters: if found { compute_path_distance_meters(g, &path_nodes) } else { 0.0 },
        nodes_settled,
        edges_relaxed,
        shortcuts_unpacked: 0,
        max_step: step,
        path_nodes,
        path_coords,
        path_lon_lat,
        explored_buffer,
        explored_edge_count,
        shortcut_arcs: Vec::new(),
        shortcut_arc_count: 0,
        active_landmarks,
        meeting_lon_lat: None,
    }
}

#[inline]
fn find_ch_mid(offsets: &[u32], targets: &[u32], mids: &[i32], from: usize, to: u32) -> i32 {
    let start = offsets[from] as usize;
    let end = offsets[from + 1] as usize;
    for e in start..end {
        if targets[e] == to {
            return mids[e];
        }
    }
    -1
}

fn unpack_ch_edge(
    g: &WaylensGraph,
    u: usize,
    v: usize,
    mid: i32,
    out_path: &mut Vec<u32>,
    shortcuts: &mut u32,
) {
    if mid == -1 {
        out_path.push(v as u32);
        return;
    }
    *shortcuts += 1;
    let m = mid as usize;
    let mid_left = find_ch_mid(&g.ch_bwd_offsets, &g.ch_bwd_to, &g.ch_bwd_mid, m, u as u32);
    let mid_right = find_ch_mid(&g.ch_fwd_offsets, &g.ch_fwd_to, &g.ch_fwd_mid, m, v as u32);
    unpack_ch_edge(g, u, m, mid_left, out_path, shortcuts);
    unpack_ch_edge(g, m, v, mid_right, out_path, shortcuts);
}

pub fn run_ch(
    g: &WaylensGraph,
    s: &mut RoutingScratch,
    src: usize,
    dst: usize,
    record_trace: bool,
) -> RouteResult {
    if src == dst {
        let path_nodes = vec![src as u32];
        let (path_coords, path_lon_lat) = build_path_geoms(g, &path_nodes);
        return RouteResult {
            algorithm: Algorithm::Ch,
            found: true,
            travel_time_sec: 0.0,
            distance_meters: 0.0,
            nodes_settled: 1,
            edges_relaxed: 0,
            shortcuts_unpacked: 0,
            max_step: 1,
            path_nodes,
            path_coords,
            path_lon_lat,
            explored_buffer: Vec::new(),
            explored_edge_count: 0,
            shortcut_arcs: Vec::new(),
            shortcut_arc_count: 0,
            active_landmarks: Vec::new(),
            meeting_lon_lat: Some([g.node_lon[src], g.node_lat[src]]),
        };
    }

    let stamp = s.next_stamp();
    let inv_max_rank = 1.0f32 / (g.max_rank.max(1) as f32);

    s.heap_f.clear();
    s.heap_b.clear();
    s.dist_f[src] = 0.0;
    s.prev_f[src] = -1;
    s.prev_edge_f[src] = -1;
    s.stamp_f[src] = stamp;
    s.heap_f.push(HeapEntry { key: 0.0, node: src });

    s.dist_b[dst] = 0.0;
    s.prev_b[dst] = -1;
    s.prev_edge_b[dst] = -1;
    s.stamp_b[dst] = stamp;
    s.heap_b.push(HeapEntry { key: 0.0, node: dst });

    let mut trace = record_trace.then(|| TraceBuf::new(512));
    let mut arcs: Vec<f32> = if record_trace { Vec::with_capacity(2048) } else { Vec::new() };
    let mut arc_count = 0usize;

    let mut best_dist = INF;
    let mut meet: Option<usize> = None;
    let mut nodes_settled = 0u32;
    let mut edges_relaxed = 0u32;
    let mut step = 0u32;

    while !s.heap_f.is_empty() || !s.heap_b.is_empty() {
        let go_fwd = match (s.heap_f.peek(), s.heap_b.peek()) {
            (Some(f), Some(b)) => f.key <= b.key,
            (Some(_), None) => true,
            _ => false,
        };

        if go_fwd {
            let HeapEntry { key: d, node: u } = s.heap_f.pop().unwrap();
            if d > best_dist {
                s.heap_f.clear();
                continue;
            }
            if d > s.dist_f[u] + 1e-6 {
                continue;
            }
            nodes_settled += 1;
            step += 1;

            if s.stamp_b[u] == stamp && d + s.dist_b[u] < best_dist {
                best_dist = d + s.dist_b[u];
                meet = Some(u);
            }

            let x1 = g.node_merc_x[u];
            let y1 = g.node_merc_y[u];
            let start = g.ch_fwd_offsets[u] as usize;
            let end = g.ch_fwd_offsets[u + 1] as usize;
            for e in start..end {
                edges_relaxed += 1;
                let v = g.ch_fwd_to[e] as usize;
                let nd = d + g.ch_fwd_weight[e] as f64;
                if s.stamp_f[v] != stamp || nd < s.dist_f[v] {
                    s.dist_f[v] = nd;
                    s.prev_f[v] = u as i32;
                    s.prev_edge_f[v] = e as i32;
                    s.stamp_f[v] = stamp;
                    s.heap_f.push(HeapEntry { key: nd, node: v });

                    if let Some(ref mut tr) = trace {
                        let is_shortcut = g.ch_fwd_mid[e] != -1;
                        let x2 = g.node_merc_x[v];
                        let y2 = g.node_merc_y[v];
                        if !is_shortcut {
                            tr.push(x1, y1, x2, y2, step, nd, 0.0);
                        } else {
                            arcs.extend_from_slice(&[
                                x1,
                                y1,
                                x2,
                                y2,
                                step as f32,
                                0.0,
                                (g.node_rank[v] as f32) * inv_max_rank,
                                0.0,
                            ]);
                            arc_count += 1;
                        }
                    }

                    if s.stamp_b[v] == stamp {
                        let total = nd + s.dist_b[v];
                        if total < best_dist {
                            best_dist = total;
                            meet = Some(v);
                        }
                    }
                }
            }
        } else {
            let HeapEntry { key: d, node: u } = s.heap_b.pop().unwrap();
            if d > best_dist {
                s.heap_b.clear();
                continue;
            }
            if d > s.dist_b[u] + 1e-6 {
                continue;
            }
            nodes_settled += 1;
            step += 1;

            if s.stamp_f[u] == stamp && s.dist_f[u] + d < best_dist {
                best_dist = s.dist_f[u] + d;
                meet = Some(u);
            }

            let x1 = g.node_merc_x[u];
            let y1 = g.node_merc_y[u];
            let start = g.ch_bwd_offsets[u] as usize;
            let end = g.ch_bwd_offsets[u + 1] as usize;
            for e in start..end {
                edges_relaxed += 1;
                let v = g.ch_bwd_to[e] as usize;
                let nd = d + g.ch_bwd_weight[e] as f64;
                if s.stamp_b[v] != stamp || nd < s.dist_b[v] {
                    s.dist_b[v] = nd;
                    s.prev_b[v] = u as i32;
                    s.prev_edge_b[v] = e as i32;
                    s.stamp_b[v] = stamp;
                    s.heap_b.push(HeapEntry { key: nd, node: v });

                    if let Some(ref mut tr) = trace {
                        let is_shortcut = g.ch_bwd_mid[e] != -1;
                        let x2 = g.node_merc_x[v];
                        let y2 = g.node_merc_y[v];
                        if !is_shortcut {
                            tr.push(x1, y1, x2, y2, step, nd, 1.0);
                        } else {
                            arcs.extend_from_slice(&[
                                x2,
                                y2,
                                x1,
                                y1,
                                step as f32,
                                0.0,
                                (g.node_rank[v] as f32) * inv_max_rank,
                                1.0,
                            ]);
                            arc_count += 1;
                        }
                    }

                    if s.stamp_f[v] == stamp {
                        let total = s.dist_f[v] + nd;
                        if total < best_dist {
                            best_dist = total;
                            meet = Some(v);
                        }
                    }
                }
            }
        }
    }

    let mut path_nodes = Vec::new();
    let mut shortcuts_unpacked = 0u32;
    let found = meet.is_some();

    if let Some(m) = meet {
        let mut fwd_chain = Vec::new();
        let mut cur = m;
        while cur != src {
            let p = s.prev_f[cur];
            if p == -1 {
                break;
            }
            let e = s.prev_edge_f[cur] as usize;
            fwd_chain.push((p as usize, cur, g.ch_fwd_mid[e]));
            cur = p as usize;
        }
        fwd_chain.reverse();

        let mut bwd_chain = Vec::new();
        cur = m;
        while cur != dst {
            let next = s.prev_b[cur];
            if next == -1 {
                break;
            }
            let e = s.prev_edge_b[cur] as usize;
            bwd_chain.push((cur, next as usize, g.ch_bwd_mid[e]));
            cur = next as usize;
        }

        path_nodes.push(src as u32);
        let win_fwd_total = fwd_chain.iter().filter(|x| x.2 != -1).count().max(1);
        let win_bwd_total = bwd_chain.iter().filter(|x| x.2 != -1).count().max(1);

        let mut f_idx = 0usize;
        for &(u, v, mid) in &fwd_chain {
            if record_trace && mid != -1 {
                f_idx += 1;
                let arc_step = ((step as f32) * (0.25 + 0.72 * (f_idx as f32 / win_fwd_total as f32))).max(1.0);
                arcs.extend_from_slice(&[
                    g.node_merc_x[u],
                    g.node_merc_y[u],
                    g.node_merc_x[v],
                    g.node_merc_y[v],
                    arc_step,
                    1.0,
                    (g.node_rank[v] as f32) * inv_max_rank,
                    0.0,
                ]);
                arc_count += 1;
            }
            unpack_ch_edge(g, u, v, mid, &mut path_nodes, &mut shortcuts_unpacked);
        }

        let mut b_idx = 0usize;
        for &(u, v, mid) in bwd_chain.iter().rev() {
            if record_trace && mid != -1 {
                b_idx += 1;
                let arc_step = ((step as f32) * (0.25 + 0.72 * (b_idx as f32 / win_bwd_total as f32))).max(1.0);
                arcs.extend_from_slice(&[
                    g.node_merc_x[u],
                    g.node_merc_y[u],
                    g.node_merc_x[v],
                    g.node_merc_y[v],
                    arc_step,
                    1.0,
                    (g.node_rank[u] as f32) * inv_max_rank,
                    1.0,
                ]);
                arc_count += 1;
            }
        }
        for &(u, v, mid) in &bwd_chain {
            unpack_ch_edge(g, u, v, mid, &mut path_nodes, &mut shortcuts_unpacked);
        }
    }

    let (path_coords, path_lon_lat) = build_path_geoms(g, &path_nodes);
    let (explored_buffer, explored_edge_count) = match trace {
        Some(tr) => tr.finish(if found { best_dist } else { 1.0 }),
        None => (Vec::new(), 0),
    };

    RouteResult {
        algorithm: Algorithm::Ch,
        found,
        travel_time_sec: if found { best_dist } else { f64::INFINITY },
        distance_meters: if found { compute_path_distance_meters(g, &path_nodes) } else { 0.0 },
        nodes_settled,
        edges_relaxed,
        shortcuts_unpacked,
        max_step: step,
        path_nodes,
        path_coords,
        path_lon_lat,
        explored_buffer,
        explored_edge_count,
        shortcut_arcs: arcs,
        shortcut_arc_count: arc_count,
        active_landmarks: Vec::new(),
        meeting_lon_lat: meet.map(|m| [g.node_lon[m], g.node_lat[m]]),
    }
}
