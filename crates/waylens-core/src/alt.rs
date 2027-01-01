//! ALT (A* + Landmarks + Triangle Inequality) farthest-point landmark selection & SSSP tables.

use std::cmp::Ordering;
use std::collections::BinaryHeap;

const INF_F32: f32 = 1e30;

#[derive(Copy, Clone)]
struct HeapItem {
    dist: f32,
    node: usize,
}

impl PartialEq for HeapItem {
    fn eq(&self, other: &Self) -> bool {
        self.dist.to_bits() == other.dist.to_bits() && self.node == other.node
    }
}
impl Eq for HeapItem {}
impl PartialOrd for HeapItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for HeapItem {
    fn cmp(&self, other: &Self) -> Ordering {
        other.dist.total_cmp(&self.dist)
    }
}

pub fn dijkstra_all(offsets: &[u32], targets: &[u32], weights: &[f32], source: usize) -> Vec<f32> {
    let n = offsets.len() - 1;
    let mut dist = vec![INF_F32; n];
    dist[source] = 0.0;

    let mut heap = BinaryHeap::with_capacity(n / 4 + 64);
    heap.push(HeapItem {
        dist: 0.0,
        node: source,
    });

    while let Some(HeapItem { dist: d, node: u }) = heap.pop() {
        if d > dist[u] {
            continue;
        }
        let start = offsets[u] as usize;
        let end = offsets[u + 1] as usize;
        for e in start..end {
            let v = targets[e] as usize;
            let nd = d + weights[e];
            if nd < dist[v] {
                dist[v] = nd;
                heap.push(HeapItem { dist: nd, node: v });
            }
        }
    }
    dist
}

pub struct AltTables {
    pub landmark_nodes: Vec<u32>,
    pub dist_from_landmark: Vec<f32>, // flattened [K * N]
    pub dist_to_landmark: Vec<f32>,   // flattened [K * N]
}

/// Select `num_landmarks` perimeter nodes via farthest-point sampling and compute forward + reverse SSSP trees.
pub fn compute_alt_landmarks(
    fwd_offsets: &[u32],
    fwd_to: &[u32],
    fwd_weight: &[f32],
    rev_offsets: &[u32],
    rev_from: &[u32],
    rev_weight: &[f32],
    num_landmarks: usize,
) -> AltTables {
    let n = fwd_offsets.len() - 1;
    let k = num_landmarks.min(n);

    let mut landmark_nodes = Vec::with_capacity(k);
    let mut dist_from_landmark = Vec::with_capacity(k * n);
    let mut dist_to_landmark = Vec::with_capacity(k * n);

    let d0 = dijkstra_all(fwd_offsets, fwd_to, fwd_weight, 0);
    let mut current = d0
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.total_cmp(b.1))
        .map(|(i, _)| i)
        .unwrap_or(0);

    let mut min_dist_to_set = vec![INF_F32; n];

    for _ in 0..k {
        landmark_nodes.push(current as u32);
        let df = dijkstra_all(fwd_offsets, fwd_to, fwd_weight, current);
        let dt = dijkstra_all(rev_offsets, rev_from, rev_weight, current);

        for i in 0..n {
            let sym = 0.5 * (df[i] + dt[i]);
            if sym < min_dist_to_set[i] {
                min_dist_to_set[i] = sym;
            }
        }
        min_dist_to_set[current] = -1.0;

        dist_from_landmark.extend_from_slice(&df);
        dist_to_landmark.extend_from_slice(&dt);

        current = min_dist_to_set
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .map(|(i, _)| i)
            .unwrap_or(0);
    }

    AltTables {
        landmark_nodes,
        dist_from_landmark,
        dist_to_landmark,
    }
}
