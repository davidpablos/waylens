use std::path::PathBuf;
use std::time::Instant;

use waylens_core::alt::compute_alt_landmarks;
use waylens_core::ch::build_contraction_hierarchy;
use waylens_core::format::WaylensGraph;
use waylens_core::routing::{run_algorithm, Algorithm, RoutingScratch};

fn make_directed_grid(rows: usize, cols: usize) -> WaylensGraph {
    let n = rows * cols;
    let mut node_lon = vec![0.0f32; n];
    let mut node_lat = vec![0.0f32; n];
    let mut fwd_lists: Vec<Vec<(u32, f32, f32, u8)>> = vec![Vec::new(); n];
    let mut rev_lists: Vec<Vec<(u32, f32)>> = vec![Vec::new(); n];

    let mut seed: u32 = 1234567;
    let mut next_w = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        2.0 + ((seed >> 8) as f32 / ((1u32 << 24) as f32)) * 22.0
    };

    for r in 0..rows {
        for c in 0..cols {
            let u = r * cols + c;
            node_lon[u] = -3.70 + (c as f32) * 0.002;
            node_lat[u] = 40.40 + (r as f32) * 0.002;
            for (dr, dc) in [(0isize, 1isize), (1, 0), (0, -1), (-1, 0)] {
                let nr = r as isize + dr;
                let nc = c as isize + dc;
                if nr >= 0 && nr < rows as isize && nc >= 0 && nc < cols as isize {
                    let v = (nr as usize) * cols + (nc as usize);
                    let w = next_w();
                    fwd_lists[u].push((v as u32, w, w * 10.0, 1));
                    rev_lists[v].push((u as u32, w));
                }
            }
        }
    }

    let mut fwd_offsets = vec![0u32; n + 1];
    let mut fwd_to = Vec::new();
    let mut fwd_weight = Vec::new();
    let mut fwd_length = Vec::new();
    let mut fwd_road_class = Vec::new();
    for u in 0..n {
        fwd_offsets[u] = fwd_to.len() as u32;
        for &(v, w, l, rc) in &fwd_lists[u] {
            fwd_to.push(v);
            fwd_weight.push(w);
            fwd_length.push(l);
            fwd_road_class.push(rc);
        }
    }
    fwd_offsets[n] = fwd_to.len() as u32;

    let mut rev_offsets = vec![0u32; n + 1];
    let mut rev_from = Vec::new();
    let mut rev_weight = Vec::new();
    for v in 0..n {
        rev_offsets[v] = rev_from.len() as u32;
        for &(u, w) in &rev_lists[v] {
            rev_from.push(u);
            rev_weight.push(w);
        }
    }
    rev_offsets[n] = rev_from.len() as u32;

    let alt = compute_alt_landmarks(
        &fwd_offsets,
        &fwd_to,
        &fwd_weight,
        &rev_offsets,
        &rev_from,
        &rev_weight,
        4,
    );
    let ch = build_contraction_hierarchy(&fwd_offsets, &fwd_to, &fwd_weight, 25, 75);

    let max_speed_mps = 150.0f32; // conservative upper bound for grid haversine admissibility
    WaylensGraph {
        num_nodes: n,
        num_edges: fwd_to.len(),
        num_ch_fwd_edges: ch.ch_fwd_to.len(),
        num_ch_bwd_edges: ch.ch_bwd_to.len(),
        num_landmarks: alt.landmark_nodes.len(),
        bbox: [-3.70, 40.40, -3.68, 40.42],
        max_rank: (n - 1) as u32,
        max_speed_mps,
        node_lon,
        node_lat,
        node_merc_x: Vec::new(),
        node_merc_y: Vec::new(),
        fwd_offsets,
        fwd_to,
        fwd_weight,
        fwd_length,
        fwd_road_class,
        rev_offsets,
        rev_from,
        rev_weight,
        landmark_nodes: alt.landmark_nodes,
        dist_from_landmark: alt.dist_from_landmark,
        dist_to_landmark: alt.dist_to_landmark,
        node_rank: ch.node_rank,
        ch_fwd_offsets: ch.ch_fwd_offsets,
        ch_fwd_to: ch.ch_fwd_to,
        ch_fwd_weight: ch.ch_fwd_weight,
        ch_fwd_mid: ch.ch_fwd_mid,
        ch_bwd_offsets: ch.ch_bwd_offsets,
        ch_bwd_to: ch.ch_bwd_to,
        ch_bwd_weight: ch.ch_bwd_weight,
        ch_bwd_mid: ch.ch_bwd_mid,
    }
    .with_precomputed_mercator()
}

#[test]
fn synthetic_grid_alt_ch_exactness_and_roundtrip() {
    let g = make_directed_grid(8, 8);
    let (_, gz) = g.serialize_gzip().expect("gzip serialize");
    let g2 = WaylensGraph::from_bytes(&gz).expect("parse roundtrip");
    assert_eq!(g2.num_nodes, g.num_nodes);
    assert_eq!(g2.num_edges, g.num_edges);
    assert_eq!(g2.ch_fwd_mid, g.ch_fwd_mid);

    let mut scratch = RoutingScratch::new(g2.num_nodes);
    for s in (0..g2.num_nodes).step_by(3) {
        for t in (0..g2.num_nodes).step_by(3) {
            let ref_res = run_algorithm(Algorithm::Dijkstra, &g2, &mut scratch, s, t, false);
            assert!(ref_res.found);
            for algo in Algorithm::ALL {
                let res = run_algorithm(algo, &g2, &mut scratch, s, t, true);
                assert!(res.found);
                let err = (res.travel_time_sec - ref_res.travel_time_sec).abs();
                assert!(
                    err < 1e-2,
                    "{algo:?} mismatch on ({s}->{t}): got {} vs {}",
                    res.travel_time_sec,
                    ref_res.travel_time_sec
                );
            }
        }
    }
}

#[test]
fn madrid_real_graph_all_five_engines_agree() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let madrid_path = manifest_dir.join("../../data/madrid.wlgraph.gz");
    assert!(
        madrid_path.exists(),
        "Expected real Madrid pack at {}",
        madrid_path.display()
    );

    let bytes = std::fs::read(&madrid_path).expect("read madrid.wlgraph.gz");
    let g = WaylensGraph::from_bytes(&bytes).expect("parse madrid.wlgraph.gz");
    assert!(g.num_nodes > 30_000);

    let mut scratch = RoutingScratch::new(g.num_nodes);
    let mut seed: u32 = 1337;
    let mut next_u = |max: usize| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed as usize) % max
    };

    for _ in 0..25 {
        let src = next_u(g.num_nodes);
        let dst = next_u(g.num_nodes);
        let ref_res = run_algorithm(Algorithm::Dijkstra, &g, &mut scratch, src, dst, false);
        assert!(ref_res.found);

        for algo in [Algorithm::AStar, Algorithm::BiAStar, Algorithm::Alt, Algorithm::Ch] {
            let t0 = Instant::now();
            let res = run_algorithm(algo, &g, &mut scratch, src, dst, true);
            let _elapsed = t0.elapsed();
            assert!(res.found);
            let err = (res.travel_time_sec - ref_res.travel_time_sec).abs();
            assert!(
                err < 0.05,
                "{algo:?} mismatch on ({src}->{dst}): {} vs {}",
                res.travel_time_sec,
                ref_res.travel_time_sec
            );
            assert_eq!(res.path_nodes[0] as usize, src);
            assert_eq!(*res.path_nodes.last().unwrap() as usize, dst);

            // Validate every unpacked edge exists in the original Madrid road graph
            let mut sum = 0.0f64;
            for w in res.path_nodes.windows(2) {
                let u = w[0] as usize;
                let v = w[1];
                let start = g.fwd_offsets[u] as usize;
                let end = g.fwd_offsets[u + 1] as usize;
                let mut found_edge = false;
                for e in start..end {
                    if g.fwd_to[e] == v {
                        sum += g.fwd_weight[e] as f64;
                        found_edge = true;
                        break;
                    }
                }
                assert!(found_edge, "{algo:?} emitted invalid edge ({u} -> {v})");
            }
            assert!(
                (sum - res.travel_time_sec).abs() < 0.05,
                "{algo:?} unpacked weight sum {sum} != reported {}",
                res.travel_time_sec
            );
        }
    }
}
